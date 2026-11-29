// Acceptance-only harness. No HTTP test routes, token files or external services.
// Start as a child process with IPC, NODE_ENV=test and the exact isolated database.
import assert from 'node:assert/strict';
import process from 'node:process';
import { randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL, URL } from 'node:url';

assert.ok(
  process.send && process.env.NODE_ENV === 'test',
  'Requiere IPC y NODE_ENV=test.',
);
assert.equal(
  Number(process.versions.node.split('.')[0]),
  26,
  'Requiere Node 26.',
);
assert.ok(
  process.env.FCMATCH_NOTIFICATIONS_BACKEND_ROOT,
  'Falta la ruta explícita del Backend.',
);
const root = resolve(process.env.FCMATCH_NOTIFICATIONS_BACKEND_ROOT ?? '');
const require = createRequire(resolve(root, 'package.json'));
const load = (path) => import(pathToFileURL(resolve(root, path)).href);
const url = new URL(process.env.TEST_DATABASE_URL ?? '');
assert.ok(['postgres:', 'postgresql:'].includes(url.protocol));
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname));
assert.equal(url.port, '5544');
assert.ok(url.pathname.endsWith('_test'));
assert.equal(url.pathname, '/fcmatch_phase2_test');
assert.ok(
  !url.search && !url.hash,
  'No se permiten opciones de conexión arbitrarias.',
);
assert.notEqual(url.pathname, new URL(process.env.DATABASE_URL ?? '').pathname);
const port = Number(process.env.FCMATCH_NOTIFICATIONS_API_PORT ?? '3007');
assert.ok([3007, 3008].includes(port));
const origins = ['http://localhost:4300', 'http://localhost:4301'];
const { loadConfig } = await load('src/shared/config/env.ts');
const { loadIdentityConfig } = await load('src/shared/config/identity.ts');
const { createPool } = await load('src/shared/db/pool.ts');
const { createApp } = await load('src/app.ts');
const { IdentityRepository } = await load(
  'src/modules/users/repository/identity.ts',
);
const { SessionsRepository } = await load(
  'src/modules/users/repository/sessions.ts',
);
const { ProfilesRepository } = await load(
  'src/modules/users/repository/profiles.ts',
);
const { RegistrationService, abuseDigest } = await load(
  'src/modules/users/service/registration.ts',
);
const { SessionsService } = await load('src/modules/users/service/sessions.ts');
const { ProfilesService } = await load('src/modules/users/service/profiles.ts');
const { AccessTokens } = await load(
  'src/modules/users/service/access-token.ts',
);
const { createPasswordCrypto } = await load(
  'src/modules/users/service/password.ts',
);
const { NotificationsRepository } = await load(
  'src/modules/notifications/repository/notifications.ts',
);
const { NotificationsService } = await load(
  'src/modules/notifications/service/notifications.ts',
);
const { runner } = require('node-pg-migrate');
const base = loadConfig();
const config = {
  ...base,
  DATABASE_URL: url.href,
  CORS_ORIGINS: origins,
  STORAGE_PROVIDER: 'disabled',
};
const identity = loadIdentityConfig(config, {
  IDENTITY_CSRF_SECRET: randomBytes(32).toString('hex'),
  IDENTITY_ABUSE_SECRET: randomBytes(32).toString('hex'),
  IDENTITY_WEB_ORIGIN: origins[0],
  IDENTITY_MOBILE_ORIGIN: origins[1],
  IDENTITY_API_ORIGIN: `http://localhost:${port}`,
});
const pool = createPool(url.href);
const accounts = [];
const prefix = `e2e_n_${randomBytes(8).toString('hex')}`;
let server;
let closing = false;
const noMail = async () => {
  throw new Error('El escenario no debe enviar correo.');
};
const passwords = await createPasswordCrypto();
const registration = new RegistrationService(
  new IdentityRepository(pool),
  passwords.hash,
  noMail,
  identity.abuseSecret,
);
const sessions = new SessionsService(
  new SessionsRepository(pool),
  passwords,
  new AccessTokens(randomBytes(32).toString('hex'), identity.apiOrigin),
  identity.abuseSecret,
  registration,
  noMail,
);
const profiles = new ProfilesService(
  new ProfilesRepository(pool),
  sessions,
  registration,
  null,
  randomBytes(32).toString('hex'),
  noMail,
);
const notifications = new NotificationsService(
  new NotificationsRepository(),
  sessions,
  randomBytes(32).toString('hex'),
);

async function emitFor(index, count, type) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (let i = 0; i < count; i++) {
      const target =
        type === 'friend_request'
          ? { kind: 'friend_request', id: randomUUID() }
          : { kind: 'match', id: randomUUID() };
      assert.equal(
        await notifications.emit(client, {
          eventKey: `${prefix}:${randomUUID()}`,
          type,
          target,
          recipientIds: [accounts[index].id],
        }),
        1,
      );
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
async function snapshot() {
  const values = [];
  for (const account of accounts) {
    const result = await pool.query(
      `SELECT count(*)::int AS total,
      count(*) FILTER (WHERE deleted_at IS NULL)::int AS active,
      count(*) FILTER (WHERE read_at IS NOT NULL AND deleted_at IS NULL)::int AS read,
      count(*) FILTER (WHERE read_at IS NULL AND deleted_at IS NULL)::int AS unread,
      count(*) FILTER (WHERE deleted_at IS NOT NULL)::int AS deleted
      FROM fcmatch.notifications WHERE user_id=$1`,
      [account.id],
    );
    values.push(result.rows[0]);
  }
  return values;
}
async function cleanup() {
  if (closing) return;
  closing = true;
  if (server) await new Promise((done) => server.close(done));
  const ids = accounts.map((account) => account.id);
  if (ids.length) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        'DELETE FROM fcmatch.notifications WHERE user_id=ANY($1::uuid[])',
        [ids],
      );
      await client.query(
        'DELETE FROM fcmatch.action_tokens WHERE user_id=ANY($1::uuid[])',
        [ids],
      );
      await client.query(
        'DELETE FROM fcmatch.sessions WHERE user_id=ANY($1::uuid[])',
        [ids],
      );
      await client.query('DELETE FROM fcmatch.users WHERE id=ANY($1::uuid[])', [
        ids,
      ]);
      const keys = accounts.flatMap((account) =>
        ['login_identity', 'email_identity'].map((scope) =>
          abuseDigest(identity.abuseSecret, scope, account.email),
        ),
      );
      for (const scope of ['login_ip', 'email_ip'])
        for (const ip of ['127.0.0.1', '::ffff:127.0.0.1'])
          keys.push(abuseDigest(identity.abuseSecret, scope, ip));
      await client.query(
        'DELETE FROM fcmatch.login_attempts WHERE key_hash=ANY($1::bytea[])',
        [keys],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    const remaining = await pool.query(
      'SELECT count(*)::int AS n FROM fcmatch.users WHERE id=ANY($1::uuid[])',
      [ids],
    );
    assert.equal(remaining.rows[0].n, 0);
  }
  await pool.end();
}
try {
  const db = await pool.query('SELECT current_database() AS name');
  assert.equal(db.rows[0].name, 'fcmatch_phase2_test');
  // Existing migrations hard-code fcmatch. No per-run schema rewrite or schema drop.
  await runner({
    databaseUrl: url.href,
    dir: resolve(root, 'migrations'),
    direction: 'up',
    migrationsTable: 'schema_migrations',
    advisoryLockMode: 'wait',
    singleTransaction: true,
    checkOrder: true,
    log: () => {},
  });
  const password = `Prueba notificaciones ${randomBytes(12).toString('hex')}`;
  const hash = await passwords.hash(password);
  for (let index = 0; index < 2; index++) {
    const account = {
      id: randomUUID(),
      email: `${prefix}_${index}@fcmatch.test`,
      username: `${prefix}_${index}`,
      password,
    };
    await pool.query(
      `INSERT INTO fcmatch.users(id,email,username,password_hash,email_verified_at)
      VALUES($1,$2,$3,$4,CURRENT_TIMESTAMP)`,
      [account.id, account.email, account.username, hash],
    );
    accounts.push(account);
  }
  await emitFor(0, 25, 'match_created');
  await emitFor(1, 3, 'friend_request');
  server = createApp(config, pool, {
    service: registration,
    config: identity,
    sessions,
    profiles,
    notifications,
  }).listen(port, '127.0.0.1');
  await new Promise((done, reject) => {
    server.once('listening', done);
    server.once('error', reject);
  });
  server.requestTimeout = 30000;
  process.send({
    type: 'ready',
    api: identity.apiOrigin,
    accounts: accounts.map(({ email, username, password }) => ({
      email,
      username,
      password,
    })),
  });
  process.on('message', async (message) => {
    if (
      !message ||
      typeof message !== 'object' ||
      typeof message.id !== 'number'
    )
      return;
    try {
      let value;
      if (message.command === 'snapshot') value = await snapshot();
      else if (message.command === 'seed-race') {
        await emitFor(0, 1, 'match_disputed');
        value = true;
      } else if (message.command === 'stop') {
        await cleanup();
        process.send?.(
          { type: 'reply', id: message.id, ok: true, value: 'cleaned' },
          () => process.disconnect(),
        );
        return;
      } else throw new Error('Comando no permitido.');
      process.send?.({ type: 'reply', id: message.id, ok: true, value });
    } catch {
      process.send?.({ type: 'reply', id: message.id, ok: false });
    }
  });
  process.on('disconnect', () => {
    void cleanup().catch(() => {
      process.exitCode = 1;
    });
  });
} catch {
  process.send?.({ type: 'failed' });
  await cleanup().catch(() => {});
  process.exitCode = 1;
  process.disconnect?.();
}
