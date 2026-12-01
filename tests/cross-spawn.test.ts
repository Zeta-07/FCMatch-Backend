import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';

const require = createRequire(import.meta.url);
const eslintRequire = createRequire(require.resolve('eslint'));
const officialPath = eslintRequire.resolve('cross-spawn');
const official: typeof spawn & {
  sync: typeof spawnSync;
  spawn: typeof spawn;
} = eslintRequire('cross-spawn');

test('all installed consumers resolve the patched official cross-spawn 7.1.2', () => {
  for (const name of ['eslint', '@modelcontextprotocol/sdk/client/stdio.js']) {
    const consumer = createRequire(require.resolve(name));
    assert.equal(consumer('cross-spawn/package.json').version, '7.1.2');
    assert.equal(typeof consumer('cross-spawn'), 'function');
  }
  const crossEnv = createRequire(import.meta.resolve('cross-env'));
  assert.equal(crossEnv('cross-spawn/package.json').version, '7.1.2');
  const generator = createRequire(import.meta.resolve('@hey-api/openapi-ts'));
  const shared = createRequire(
    generator.resolve('@hey-api/shared/package.json'),
  );
  assert.equal(shared('cross-spawn/package.json').version, '7.1.2');
  assert.equal(eslintRequire('cross-spawn/package.json').version, '7.1.2');
  assert.equal(official.spawn, official);
  assert.equal(typeof official.sync, 'function');
});

test('official CommonJS and ESM default/named sync preserve function identities', async () => {
  const esm = await import(pathToFileURL(officialPath).href);
  assert.equal(esm.default, official);
  assert.equal(esm.sync, official.sync);
  assert.equal(esm.spawn, official.spawn);
  await import('@modelcontextprotocol/sdk/client/stdio.js');
});

test('synchronous invocation preserves literal metacharacters without a shell', () => {
  const literal =
    'space & echo SHOULD_NOT_RUN | <> ^ %PATH% $(whoami); "quoted"';
  const result = official.sync(
    process.execPath,
    ['-e', 'process.stdout.write(JSON.stringify(process.argv[1]))', literal],
    { encoding: 'utf8', shell: false },
  );
  assert.equal(result.status, 0);
  assert.equal(result.stderr, '');
  assert.equal(result.stdout, JSON.stringify(literal));
});

test('asynchronous invocation preserves literals without a shell', async () => {
  const literal = ' & | < > ^ %PATH% $(echo unexpected); ';
  const child = official(
    process.execPath,
    ['-e', 'process.stdout.write(JSON.stringify(process.argv[1]))', literal],
    { shell: false, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let output = '';
  child.stdout!.setEncoding('utf8');
  child.stdout!.on('data', (value: string) => (output += value));
  const [code] = await once(child, 'close');
  assert.equal(code, 0);
  assert.equal(output, JSON.stringify(literal));
});

test('nonexistent executable returns ENOENT synchronously and asynchronously', async () => {
  const missing = resolve('.local/nonexistent-cross-spawn-executable');
  const result = official.sync(missing, [], { shell: false });
  assert.equal(
    (result.error as NodeJS.ErrnoException | undefined)?.code,
    'ENOENT',
  );
  const child = official(missing, [], { shell: false });
  const [error] = await once(child, 'error');
  assert.equal((error as NodeJS.ErrnoException).code, 'ENOENT');
});
