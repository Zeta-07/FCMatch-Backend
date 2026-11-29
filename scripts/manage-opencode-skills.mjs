import { readFile, writeFile, mkdir, lstat, readdir } from 'node:fs/promises';
import { resolve, dirname, relative, isAbsolute, parse } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import process from 'node:process';
import console from 'node:console';
import { Buffer } from 'node:buffer';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const installed = resolve(root, '.opencode/skills');
const lockPath = resolve(root, '.opencode/skills-lock.json');
const catalogPath = resolve(installed, 'index.json');
const [mode, stagingPath] = process.argv.slice(2);
const digest = (data, algorithm = 'sha256') =>
  createHash(algorithm).update(data).digest('hex');
const blobDigest = (data) =>
  digest(Buffer.concat([Buffer.from(`blob ${data.length}\0`), data]), 'sha1');
const json = (data) => JSON.stringify(data, null, 2) + '\n';

function safePath(base, path) {
  if (
    typeof path !== 'string' ||
    !path ||
    path.includes('\\') ||
    path
      .split('/')
      .some(
        (part) =>
          !part ||
          part === '.' ||
          part === '..' ||
          /[. ]$/.test(part) ||
          /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part),
      ) ||
    /[<>:"|?*]/.test(path) ||
    [...path].some((character) => character.charCodeAt(0) < 32)
  )
    throw new Error(`Ruta no segura: ${path}`);
  const target = resolve(base, path);
  const rel = relative(base, target);
  if (!rel || rel.startsWith('..') || isAbsolute(rel))
    throw new Error(`Ruta no segura: ${path}`);
  return target;
}

// lstat every ancestor: checking only the leaf would follow directory symlinks.
async function noLinks(path) {
  const absolute = resolve(path);
  const parts = relative(parse(absolute).root, absolute).split(/[\\/]/);
  let current = parse(absolute).root;
  for (const part of parts) {
    current = resolve(current, part);
    try {
      if ((await lstat(current)).isSymbolicLink())
        throw new Error(`No se permiten enlaces simbólicos: ${current}`);
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
  }
}

async function exists(path) {
  await noLinks(path);
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

async function readJson(path) {
  await noLinks(path);
  return JSON.parse(await readFile(path, 'utf8'));
}

function sourceIdentity(source) {
  return JSON.stringify(
    ['id', 'repository', 'commit', 'directory'].map((key) => source[key]),
  );
}

function validateSources(list) {
  if (!Array.isArray(list)) throw new Error('Fuentes inválidas');
  const ids = new Set();
  for (const source of list) {
    if (
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(source.id) ||
      !/^[\w.-]+\/[\w.-]+$/.test(source.repository) ||
      !/^[a-f0-9]{40}$/.test(source.commit)
    )
      throw new Error('Fuente inválida');
    safePath(root, source.directory);
    if (ids.has(source.id)) throw new Error(`ID duplicado: ${source.id}`);
    ids.add(source.id);
  }
}

function validateLock(lock, sources) {
  if (lock.version !== 1) throw new Error('Versión de lock inválida');
  validateSources(lock.sources);
  for (const source of lock.sources) {
    if (
      !sources.some(
        (selected) => sourceIdentity(selected) === sourceIdentity(source),
      )
    )
      throw new Error(`Fuentes distintas: ${source.id}`);
    if (!Array.isArray(source.files) || !source.files.length)
      throw new Error('Inventario vacío');
    const paths = new Set();
    for (const file of source.files) {
      safePath(root, file.path);
      const key = file.path.toLowerCase();
      if (paths.has(key)) throw new Error(`Ruta duplicada: ${file.path}`);
      paths.add(key);
      if (
        !/^[a-f0-9]{64}$/.test(file.sha256) ||
        !/^[a-f0-9]{40}$/.test(file.gitBlob) ||
        !/\.(md|json)$|(^|\/)(LICENSE|NOTICE)(\.(txt|md))?$/.test(file.path)
      )
        throw new Error(`Archivo no permitido: ${file.path}`);
    }
    if (!source.files.some((file) => file.path === 'SKILL.md'))
      throw new Error('Falta SKILL.md');
  }
}

async function inventory(base) {
  await noLinks(base);
  const paths = [];
  async function walk(directory, prefix = '') {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = prefix + entry.name;
      if (entry.isSymbolicLink())
        throw new Error('No se permiten enlaces simbólicos');
      if (entry.isDirectory()) {
        const before = paths.length;
        await walk(resolve(directory, entry.name), `${path}/`);
        if (paths.length === before)
          throw new Error(`Archivos inesperados: directorio vacío ${path}`);
      } else if (entry.isFile()) paths.push(path);
      else throw new Error(`Archivo no regular: ${path}`);
    }
  }
  await walk(base);
  return paths.sort();
}

async function verifyFiles(base, lock, staging = false) {
  const prepared = [];
  for (const source of lock.sources) {
    const directory = safePath(base, source.id);
    const actual = await inventory(directory);
    if (
      JSON.stringify(actual) !==
      JSON.stringify(source.files.map((f) => f.path).sort())
    )
      throw new Error(`Archivos inesperados: ${source.id}`);
    for (const file of source.files) {
      const path = `${source.id}/${file.path}`;
      await noLinks(safePath(base, path));
      const data = await readFile(safePath(base, path));
      if (digest(data) !== file.sha256 || blobDigest(data) !== file.gitBlob)
        throw new Error(`Integridad incorrecta: ${path}`);
      prepared.push({ path, data });
    }
  }
  const top = (await readdir(base)).sort();
  const expected = [
    ...lock.sources.map((s) => s.id),
    staging ? 'skills-lock.json' : 'index.json',
  ].sort();
  if (JSON.stringify(top) !== JSON.stringify(expected))
    throw new Error('Archivos inesperados en raíz de skills');
  return prepared;
}

function catalog(lock) {
  return {
    skills: lock.sources.map((source) => ({
      name: source.id,
      version: digest(JSON.stringify(source.files)),
      files: source.files.map((file) => file.path),
    })),
  };
}

async function verifyCatalog(lock) {
  if (
    JSON.stringify(await readJson(catalogPath)) !==
    JSON.stringify(catalog(lock))
  )
    throw new Error('Catálogo HTTP desincronizado con skills-lock.json');
}

async function put(base, path, data) {
  const target = safePath(base, path);
  await noLinks(target);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, data, { flag: 'wx' });
}

async function download(url) {
  const response = await globalThis.fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${url}`);
  return Buffer.from(await response.arrayBuffer());
}

const sources = await readJson(resolve(root, 'docs/skills-sources.json'));
validateSources(sources);
const previous = (await exists(lockPath))
  ? await readJson(lockPath)
  : { version: 1, sources: [] };
validateLock(previous, sources);

if (mode === '--stage' && stagingPath) {
  const staging = resolve(stagingPath);
  if (await exists(staging)) throw new Error('El staging debe ser nuevo');
  const lock = { version: 1, sources: [] };
  const prepared = [];
  for (const source of sources.filter(
    (s) => !previous.sources.some((p) => p.id === s.id),
  )) {
    const tree = JSON.parse(
      await download(
        `https://api.github.com/repos/${source.repository}/git/trees/${source.commit}?recursive=1`,
      ),
    );
    if (tree.truncated || tree.sha !== source.commit)
      throw new Error('Árbol incompleto o revisión incorrecta');
    const entries = tree.tree.filter(
      (entry) =>
        entry.path.startsWith(`${source.directory}/`) ||
        /^(LICENSE[^/]*|NOTICE[^/]*)$/.test(entry.path),
    );
    const files = [];
    for (const entry of entries) {
      if (entry.type === 'tree' && entry.mode === '040000') continue;
      if (entry.type !== 'blob' || entry.mode !== '100644')
        throw new Error(`Requiere revisión adicional: ${entry.path}`);
      const path = entry.path.startsWith(`${source.directory}/`)
        ? entry.path.slice(source.directory.length + 1)
        : entry.path;
      safePath(staging, `${source.id}/${path}`);
      const data = await download(
        `https://raw.githubusercontent.com/${source.repository}/${source.commit}/${entry.path}`,
      );
      if (blobDigest(data) !== entry.sha)
        throw new Error(`Blob distinto: ${entry.path}`);
      files.push({ path, sha256: digest(data), gitBlob: entry.sha });
      prepared.push({ path: `${source.id}/${path}`, data });
    }
    lock.sources.push({ ...source, files });
  }
  validateLock(lock, sources);
  // No staging writes until all downloads and inventories have passed validation.
  for (const file of prepared) await put(staging, file.path, file.data);
  await put(staging, 'skills-lock.json', json(lock));
  console.log(`Preparadas para revisión: ${lock.sources.length} skills`);
} else if (mode === '--install-reviewed' && stagingPath) {
  const staging = resolve(stagingPath);
  const addition = await readJson(resolve(staging, 'skills-lock.json'));
  validateLock(addition, sources);
  if (!addition.sources.length) throw new Error('No hay nuevas skills');
  const merged = {
    version: 1,
    sources: [...previous.sources, ...addition.sources],
  };
  validateLock(merged, sources);
  if (
    JSON.stringify(merged.sources.map(sourceIdentity)) !==
    JSON.stringify(sources.map(sourceIdentity))
  )
    throw new Error('Fuentes distintas o selección incompleta');
  await noLinks(installed);
  if (previous.sources.length) {
    await verifyFiles(installed, previous);
    await verifyCatalog(previous);
  } else if (await exists(installed)) {
    throw new Error('Destino existente sin lock');
  }
  for (const source of addition.sources) {
    if (await exists(safePath(installed, source.id)))
      throw new Error(`Ya existe: ${source.id}`);
  }
  const prepared = await verifyFiles(staging, addition, true);
  // Existing skills are never rewritten. All input is validated before the first write.
  // The lock/catalog are the only replaceable metadata; filesystem failures are not atomic.
  await noLinks(lockPath);
  await noLinks(catalogPath);
  for (const file of prepared) await put(installed, file.path, file.data);
  await writeFile(lockPath, json(merged), {
    flag: previous.sources.length ? 'w' : 'wx',
  });
  await writeFile(catalogPath, json(catalog(merged)));
  console.log(
    `Instaladas sin modificar: ${addition.sources.length}; total ${merged.sources.length}`,
  );
} else if (mode === '--check' || mode === '--catalog') {
  if (
    JSON.stringify(previous.sources.map(sourceIdentity)) !==
    JSON.stringify(sources.map(sourceIdentity))
  )
    throw new Error('Fuentes distintas o selección incompleta');
  await verifyFiles(installed, previous);
  if (mode === '--catalog') {
    await noLinks(catalogPath);
    await writeFile(catalogPath, json(catalog(previous)));
  } else await verifyCatalog(previous);
  console.log(
    `Catálogo HTTP: ${previous.sources.length} skills y sus recursos completos verificados.`,
  );
} else {
  throw new Error(
    'Uso: --stage <directorio-nuevo> | --install-reviewed <directorio-revisado> | --catalog | --check',
  );
}
