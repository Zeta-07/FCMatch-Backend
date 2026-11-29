import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

test('fixture notificaciones: rechaza ejecución sin IPC antes de cargar módulos o BD', () => {
  const result = spawnSync(
    process.execPath,
    [
      fileURLToPath(
        new URL(
          '../scripts/notifications-browser-fixture.mjs',
          import.meta.url,
        ),
      ),
    ],
    {
      env: { ...process.env, NODE_ENV: 'test' },
      encoding: 'utf8',
      timeout: 10_000,
    },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Requiere IPC y NODE_ENV=test/);
  assert.equal(result.stdout, '');
});
