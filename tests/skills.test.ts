import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
  symlink,
} from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import process from 'node:process';

const root = fileURLToPath(new URL('../', import.meta.url));

async function fixture(check: (directory: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), 'fcmatch-skills-'));
  try {
    await mkdir(join(directory, '.opencode'));
    await cp(
      join(root, '.opencode/skills'),
      join(directory, '.opencode/skills'),
      { recursive: true },
    );
    await cp(
      join(root, '.opencode/skills-lock.json'),
      join(directory, '.opencode/skills-lock.json'),
    );
    await mkdir(join(directory, 'scripts'));
    await mkdir(join(directory, 'docs'));
    await cp(
      join(root, 'scripts/manage-opencode-skills.mjs'),
      join(directory, 'scripts/manage-opencode-skills.mjs'),
    );
    await cp(
      join(root, 'docs/skills-sources.json'),
      join(directory, 'docs/skills-sources.json'),
    );
    await check(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function verify(directory: string) {
  return spawnSync(
    process.execPath,
    [join(directory, 'scripts/manage-opencode-skills.mjs'), '--check'],
    {
      encoding: 'utf8',
    },
  );
}

test('catálogo de skills: originales y recursos completos son válidos', async () => {
  await fixture(async (directory) => {
    const result = verify(directory);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Catálogo HTTP/);
  });
});

test('catálogo de skills: detecta alteración de un original', async () => {
  await fixture(async (directory) => {
    const path = join(directory, '.opencode/skills/angular-developer/SKILL.md');
    await writeFile(
      path,
      (await readFile(path, 'utf8')) + '\nAlteración de prueba\n',
    );
    const result = verify(directory);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Integridad incorrecta/);
  });
});

test('catálogo de skills: rechaza archivos adicionales sin ejecutarlos', async () => {
  await fixture(async (directory) => {
    await writeFile(
      join(directory, '.opencode/skills/angular-developer/unreviewed.js'),
      'throw new Error("not executed");',
    );
    const result = verify(directory);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Archivos inesperados/);
  });
});

test('catálogo de skills: detecta un índice HTTP desincronizado', async () => {
  await fixture(async (directory) => {
    await writeFile(
      join(directory, '.opencode/skills/index.json'),
      '{"skills":[]}',
    );
    const result = verify(directory);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Catálogo HTTP desincronizado/);
  });
});

function run(directory: string, ...args: string[]) {
  return spawnSync(
    process.execPath,
    [join(directory, 'scripts/manage-opencode-skills.mjs'), ...args],
    { encoding: 'utf8' },
  );
}

async function incremental(directory: string) {
  const lock = JSON.parse(
    await readFile(join(directory, '.opencode/skills-lock.json'), 'utf8'),
  );
  const addition = { version: 1, sources: lock.sources.slice(6) };
  const previous = { version: 1, sources: lock.sources.slice(0, 6) };
  const staging = join(directory, 'reviewed');
  await mkdir(staging);
  for (const source of addition.sources) {
    await cp(
      join(directory, '.opencode/skills', source.id),
      join(staging, source.id),
      { recursive: true },
    );
    await rm(join(directory, '.opencode/skills', source.id), {
      recursive: true,
    });
  }
  const catalog = {
    skills: previous.sources.map(
      (source: { id: string; files: { path: string }[] }) => ({
        name: source.id,
        version: createHash('sha256')
          .update(JSON.stringify(source.files))
          .digest('hex'),
        files: source.files.map((file) => file.path),
      }),
    ),
  };
  await writeFile(
    join(directory, '.opencode/skills-lock.json'),
    JSON.stringify(previous),
  );
  await writeFile(
    join(directory, '.opencode/skills/index.json'),
    JSON.stringify(catalog),
  );
  await writeFile(join(staging, 'skills-lock.json'), JSON.stringify(addition));
  return { staging, addition, previous };
}

test('instalación incremental: seis fuentes y 113 originales permanecen idénticos', async () => {
  await fixture(async (directory) => {
    const { staging, previous } = await incremental(directory);
    const before = await Promise.all(
      previous.sources.flatMap(
        (source: { id: string; files: { path: string }[] }) =>
          source.files.map(async (file) => ({
            path: join(directory, '.opencode/skills', source.id, file.path),
            data: await readFile(
              join(directory, '.opencode/skills', source.id, file.path),
            ),
          })),
      ),
    );
    assert.equal(before.length, 113);
    const result = run(directory, '--install-reviewed', staging);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(verify(directory).status, 0);
    for (const file of before)
      assert.deepEqual(await readFile(file.path), file.data);
    const merged = JSON.parse(
      await readFile(join(directory, '.opencode/skills-lock.json'), 'utf8'),
    );
    assert.deepEqual(merged.sources.slice(0, 6), previous.sources);
    const second = run(directory, '--install-reviewed', staging);
    assert.notEqual(second.status, 0);
    assert.match(second.stderr, /ID duplicado/);
  });
});

for (const mutation of [
  'bytes',
  'extra',
  'traversal',
  'duplicate-id',
  'duplicate-path',
  'source',
  'git-blob',
  'existing',
  'previous',
  'symlink',
  'staging-link',
  'extra-root',
  'last-bytes',
  'empty-dir',
  'windows-path',
  'script',
] as const) {
  test(`instalación incremental: rechaza ${mutation} antes de escribir destinos`, async () => {
    await fixture(async (directory) => {
      const { staging, addition } = await incremental(directory);
      const first = addition.sources[0];
      const original = join(staging, first.id, 'SKILL.md');
      if (mutation === 'bytes') await writeFile(original, 'alterado');
      if (mutation === 'extra')
        await writeFile(join(staging, first.id, 'unexpected.md'), 'extra');
      if (mutation === 'extra-root')
        await writeFile(join(staging, 'unexpected.md'), 'extra');
      if (mutation === 'last-bytes')
        await writeFile(
          join(staging, addition.sources.at(-1).id, 'SKILL.md'),
          'alterado',
        );
      if (mutation === 'empty-dir')
        await mkdir(join(staging, first.id, 'unexpected'));
      if (mutation === 'windows-path') first.files[0].path = 'CON.md';
      if (mutation === 'script') first.files[0].path = 'LICENSE.js';
      if (mutation === 'traversal') first.files[0].path = '../escape.md';
      if (mutation === 'duplicate-id') addition.sources.push(first);
      if (mutation === 'duplicate-path') first.files.push(first.files[0]);
      if (mutation === 'source') first.commit = '0'.repeat(40);
      if (mutation === 'git-blob') first.files[0].gitBlob = '0'.repeat(40);
      if (mutation === 'existing')
        await mkdir(join(directory, '.opencode/skills', first.id));
      if (mutation === 'previous')
        await writeFile(
          join(directory, '.opencode/skills/angular-developer/SKILL.md'),
          'alterado',
        );
      if (mutation === 'symlink') {
        const path = join(staging, first.id);
        await cp(path, join(directory, 'linked-source'), { recursive: true });
        await rm(path, { recursive: true });
        await symlink(join(directory, 'linked-source'), path, 'junction');
      }
      await writeFile(
        join(staging, 'skills-lock.json'),
        JSON.stringify(addition),
      );
      let input = staging;
      if (mutation === 'staging-link') {
        input = join(directory, 'linked-staging');
        await symlink(staging, input, 'junction');
      }
      const beforeLock = await readFile(
        join(directory, '.opencode/skills-lock.json'),
      );
      const beforeCatalog = await readFile(
        join(directory, '.opencode/skills/index.json'),
      );
      const result = run(directory, '--install-reviewed', input);
      assert.notEqual(result.status, 0, result.stdout);
      assert.deepEqual(
        await readFile(join(directory, '.opencode/skills-lock.json')),
        beforeLock,
      );
      assert.deepEqual(
        await readFile(join(directory, '.opencode/skills/index.json')),
        beforeCatalog,
      );
      if (mutation !== 'existing')
        await assert.rejects(
          readFile(join(directory, '.opencode/skills', first.id, 'SKILL.md')),
          { code: 'ENOENT' },
        );
      for (const source of addition.sources.slice(1)) {
        await assert.rejects(
          readFile(join(directory, '.opencode/skills', source.id, 'SKILL.md')),
          { code: 'ENOENT' },
        );
      }
    });
  });
}

test('catálogo: rechaza fuentes duplicadas y mismatch con el lock', async () => {
  await fixture(async (directory) => {
    const path = join(directory, 'docs/skills-sources.json');
    const sources = JSON.parse(await readFile(path, 'utf8'));
    await writeFile(path, JSON.stringify([...sources, sources[0]]));
    assert.match(verify(directory).stderr, /ID duplicado/);
    sources[0].commit = '0'.repeat(40);
    await writeFile(path, JSON.stringify(sources));
    assert.match(verify(directory).stderr, /Fuentes distintas/);
  });
});

test('instalación revisada inicial: catálogo completo en destino inexistente', async () => {
  await fixture(async (directory) => {
    const staging = join(directory, 'reviewed');
    await cp(join(directory, '.opencode/skills'), staging, { recursive: true });
    await rm(join(staging, 'index.json'));
    await cp(
      join(directory, '.opencode/skills-lock.json'),
      join(staging, 'skills-lock.json'),
    );
    await rm(join(directory, '.opencode/skills'), { recursive: true });
    await rm(join(directory, '.opencode/skills-lock.json'));
    const result = run(directory, '--install-reviewed', staging);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(verify(directory).status, 0);
  });
});
