import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

test(
  'fixture notificaciones real: IPC, emisión transaccional, snapshots y limpieza propia',
  { timeout: 30_000 },
  async () => {
    const root = fileURLToPath(new URL('../../', import.meta.url));
    const child = fork(
      fileURLToPath(
        new URL(
          '../../scripts/notifications-browser-fixture.mjs',
          import.meta.url,
        ),
      ),
      [],
      {
        execArgv: ['--import', 'tsx'],
        env: {
          ...process.env,
          NODE_ENV: 'test',
          FCMATCH_NOTIFICATIONS_BACKEND_ROOT: root,
          FCMATCH_NOTIFICATIONS_API_PORT: '3008',
        },
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      },
    );
    const exited = once(child, 'exit');
    const receive = () =>
      once(child, 'message', { signal: AbortSignal.timeout(15_000) });
    async function command(id: number, name: string) {
      const pending = receive();
      child.send({ id, command: name });
      const [reply] = (await pending) as [
        { type: string; id: number; ok: boolean; value: unknown },
      ];
      assert.equal(reply.type, 'reply');
      assert.equal(reply.id, id);
      assert.equal(reply.ok, true);
      return reply.value;
    }
    let stopped = false;
    try {
      const [message] = (await receive()) as [
        { type: string; accounts?: unknown[] },
      ];
      assert.equal(message.type, 'ready');
      assert.equal(message.accounts?.length, 2);
      assert.deepEqual(await command(1, 'snapshot'), [
        { total: 25, active: 25, read: 0, unread: 25, deleted: 0 },
        { total: 3, active: 3, read: 0, unread: 3, deleted: 0 },
      ]);
      assert.equal(await command(2, 'seed-race'), true);
      assert.deepEqual(await command(3, 'snapshot'), [
        { total: 26, active: 26, read: 0, unread: 26, deleted: 0 },
        { total: 3, active: 3, read: 0, unread: 3, deleted: 0 },
      ]);
      assert.equal(await command(4, 'stop'), 'cleaned');
      stopped = true;
      const [code] = await exited;
      assert.equal(code, 0);
    } finally {
      if (!stopped && child.connected) {
        child.disconnect();
        await exited;
      }
    }
  },
);
