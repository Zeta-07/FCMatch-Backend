// Acceptance-only process. IPC and an isolated _test database are mandatory.
// No public test endpoints, files containing tokens, or development data writes.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { runner } from 'node-pg-migrate';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/shared/config/env.js';
import { loadIdentityConfig } from '../src/shared/config/identity.js';
import { createPool } from '../src/shared/db/pool.js';
import { IdentityRepository } from '../src/modules/users/repository/identity.js';
import { SessionsRepository } from '../src/modules/users/repository/sessions.js';
import { ProfilesRepository } from '../src/modules/users/repository/profiles.js';
import {
  RegistrationService,
  abuseDigest,
} from '../src/modules/users/service/registration.js';
import { SessionsService } from '../src/modules/users/service/sessions.js';
import { ProfilesService } from '../src/modules/users/service/profiles.js';
import { AccessTokens } from '../src/modules/users/service/access-token.js';
import { createPasswordCrypto } from '../src/modules/users/service/password.js';
import { NotificationsRepository } from '../src/modules/notifications/repository/notifications.js';
import { NotificationsService } from '../src/modules/notifications/service/notifications.js';
import { TournamentsRepository } from '../src/modules/tournaments/repository/tournaments.js';
import { TournamentsService } from '../src/modules/tournaments/service/tournaments.js';
import { MatchesRepository } from '../src/modules/matches/repository/matches.js';
import { MatchesService } from '../src/modules/matches/service/matches.js';

assert(
  process.send && process.env['NODE_ENV'] === 'test',
  'Requiere IPC y NODE_ENV=test.',
);
const base = loadConfig();
const database = new URL(base.TEST_DATABASE_URL ?? '');
assert(['postgres:', 'postgresql:'].includes(database.protocol));
assert(['localhost', '127.0.0.1', '[::1]'].includes(database.hostname));
assert(database.pathname.endsWith('_test'));
assert.notEqual(database.pathname, new URL(base.DATABASE_URL).pathname);
assert(!database.search && !database.hash);
assert.notEqual(database.port, '5550', 'Nunca se usa el dataset personal.');
const port = Number(process.env['FCMATCH_TOURNAMENTS_API_PORT'] ?? '3009');
assert([3009, 3010].includes(port));
const origins = ['http://localhost:4300', 'http://localhost:4301'];
const config = {
  ...base,
  DATABASE_URL: database.href,
  CORS_ORIGINS: origins,
  STORAGE_PROVIDER: 'disabled' as const,
};
const identity = loadIdentityConfig(config, {
  IDENTITY_CSRF_SECRET: randomBytes(32).toString('hex'),
  IDENTITY_ABUSE_SECRET: randomBytes(32).toString('hex'),
  IDENTITY_WEB_ORIGIN: origins[0],
  IDENTITY_MOBILE_ORIGIN: origins[1],
  IDENTITY_API_ORIGIN: `http://localhost:${port}`,
});
const pool = createPool(database.href);
const passwords = await createPasswordCrypto();
const noMail = async () => {
  throw new Error('La fixture no envía correo.');
};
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
const tournaments = new TournamentsService(
  new TournamentsRepository(pool),
  sessions,
);
const matches = new MatchesService(
  new MatchesRepository(pool),
  sessions,
  tournaments,
  null,
);
tournaments.configureCompetition(matches);
const notifications = new NotificationsService(
  new NotificationsRepository(),
  sessions,
  randomBytes(32).toString('hex'),
);
const accounts: {
  id: string;
  email: string;
  username: string;
  password: string;
}[] = [];
let server: ReturnType<ReturnType<typeof createApp>['listen']> | undefined;
let closing = false;
async function cleanup() {
  if (closing) return;
  closing = true;
  if (server) await new Promise<void>((done) => server!.close(() => done()));
  const ids = accounts.map((a) => a.id);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const owned = (
      await client.query<{ id: string }>(
        'SELECT id FROM fcmatch.tournaments WHERE organizer_id=ANY($1::uuid[])',
        [ids],
      )
    ).rows.map((t) => t.id);
    // La aceptación puede iniciar torneos reales: la limpieza retira el árbol de
    // competición. Los triggers de inmutabilidad se desactivan solo dentro de
    // esta transacción sobre la base de pruebas aislada y se restauran antes del
    // COMMIT.
    for (const table of [
      'audit_log',
      'league_state',
      'group_state',
      'groups',
      'group_members',
    ])
      await client.query(`ALTER TABLE fcmatch.${table} DISABLE TRIGGER USER`);
    await client.query(
      `DELETE FROM fcmatch.moderation_delegations WHERE dispute_id IN (
         SELECT d.id FROM fcmatch.disputes d JOIN fcmatch.matches m ON m.id=d.match_id
         WHERE m.tournament_id=ANY($1::uuid[]))`,
      [owned],
    );
    await client.query(
      `DELETE FROM fcmatch.disputes WHERE match_id IN (
         SELECT id FROM fcmatch.matches WHERE tournament_id=ANY($1::uuid[]))`,
      [owned],
    );
    await client.query(
      `DELETE FROM fcmatch.evidence_files WHERE report_id IN (
         SELECT r.id FROM fcmatch.match_reports r JOIN fcmatch.matches m ON m.id=r.match_id
         WHERE m.tournament_id=ANY($1::uuid[]))`,
      [owned],
    );
    await client.query(
      `DELETE FROM fcmatch.match_reports WHERE match_id IN (
         SELECT id FROM fcmatch.matches WHERE tournament_id=ANY($1::uuid[]))`,
      [owned],
    );
    await client.query(
      `DELETE FROM fcmatch.audit_log WHERE tournament_id=ANY($1::uuid[]) OR match_id IN (
         SELECT id FROM fcmatch.matches WHERE tournament_id=ANY($1::uuid[]))`,
      [owned],
    );
    await client.query(
      `DELETE FROM fcmatch.league_rests WHERE round_id IN (
         SELECT r.id FROM fcmatch.rounds r JOIN fcmatch.stages s ON s.id=r.stage_id
         WHERE s.tournament_id=ANY($1::uuid[]))`,
      [owned],
    );
    await client.query(
      'DELETE FROM fcmatch.league_state WHERE tournament_id=ANY($1::uuid[])',
      [owned],
    );
    await client.query(
      'DELETE FROM fcmatch.matches WHERE tournament_id=ANY($1::uuid[])',
      [owned],
    );
    await client.query(
      'DELETE FROM fcmatch.group_members WHERE tournament_id=ANY($1::uuid[])',
      [owned],
    );
    await client.query(
      'DELETE FROM fcmatch.groups WHERE tournament_id=ANY($1::uuid[])',
      [owned],
    );
    await client.query(
      'DELETE FROM fcmatch.group_state WHERE tournament_id=ANY($1::uuid[])',
      [owned],
    );
    await client.query(
      `DELETE FROM fcmatch.ties WHERE round_id IN (
         SELECT r.id FROM fcmatch.rounds r JOIN fcmatch.stages s ON s.id=r.stage_id
         WHERE s.tournament_id=ANY($1::uuid[]))`,
      [owned],
    );
    await client.query(
      `DELETE FROM fcmatch.rounds WHERE stage_id IN (
         SELECT id FROM fcmatch.stages WHERE tournament_id=ANY($1::uuid[]))`,
      [owned],
    );
    await client.query(
      'DELETE FROM fcmatch.stages WHERE tournament_id=ANY($1::uuid[])',
      [owned],
    );
    for (const table of [
      'audit_log',
      'league_state',
      'group_state',
      'groups',
      'group_members',
    ])
      await client.query(`ALTER TABLE fcmatch.${table} ENABLE TRIGGER USER`);
    await client.query(
      'DELETE FROM fcmatch.tournament_members WHERE tournament_id=ANY($1::uuid[])',
      [owned],
    );
    await client.query(
      'DELETE FROM fcmatch.tournaments WHERE id=ANY($1::uuid[])',
      [owned],
    );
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
    const keys = accounts.flatMap((a) =>
      ['login_identity', 'email_identity'].map((scope) =>
        abuseDigest(identity.abuseSecret, scope, a.email),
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
    const remaining = await client.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM fcmatch.users WHERE id=ANY($1::uuid[])',
      [ids],
    );
    assert.equal(remaining.rows[0]!.n, 0);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

try {
  await runner({
    databaseUrl: database.href,
    dir: 'migrations',
    direction: 'up',
    migrationsTable: 'schema_migrations',
    advisoryLockMode: 'wait',
    checkOrder: true,
    singleTransaction: true,
    log: () => {},
  });
  const prefix = `e2e_t_${randomBytes(6).toString('hex')}`;
  const password = `Prueba torneos ${randomBytes(14).toString('hex')}`;
  const hash = await passwords.hash(password);
  for (let i = 0; i < 10; i++) {
    const account = {
      id: randomUUID(),
      email: `${prefix}_${i}@fcmatch.test`,
      username: `${prefix}_${i}`,
      password,
    };
    await pool.query(
      'INSERT INTO fcmatch.users(id,email,username,password_hash,email_verified_at) VALUES($1,$2,$3,$4,CURRENT_TIMESTAMP)',
      [account.id, account.email, account.username, hash],
    );
    accounts.push(account);
  }
  server = createApp(config, pool, {
    service: registration,
    config: identity,
    sessions,
    profiles,
    notifications,
    tournaments,
    matches,
  }).listen(port, '127.0.0.1');
  await new Promise<void>((done, reject) => {
    server!.once('listening', done);
    server!.once('error', reject);
  });
  server.requestTimeout = 30000;
  process.send!({
    type: 'ready',
    api: identity.apiOrigin,
    accounts: accounts.map(({ email, username, password }) => ({
      email,
      username,
      password,
    })),
  });
  process.on('message', async (message: unknown) => {
    if (
      !message ||
      typeof message !== 'object' ||
      !('id' in message) ||
      !('command' in message)
    )
      return;
    try {
      if (message.command === 'stop') {
        await cleanup();
        process.send?.(
          { type: 'reply', id: message.id, ok: true, value: 'cleaned' },
          () => process.disconnect?.(),
        );
      } else if (message.command === 'snapshot') {
        const data = await pool.query(
          "SELECT t.id,t.status,(SELECT count(*)::int FROM fcmatch.tournament_members m WHERE m.tournament_id=t.id AND m.is_participant AND m.status='active') AS participants FROM fcmatch.tournaments t WHERE organizer_id=ANY($1::uuid[]) ORDER BY t.created_at",
          [accounts.map((a) => a.id)],
        );
        process.send?.({
          type: 'reply',
          id: message.id,
          ok: true,
          value: data.rows,
        });
      } else throw new Error('Comando no permitido.');
    } catch {
      process.send?.({ type: 'reply', id: message.id, ok: false });
    }
  });
  for (const signal of ['SIGINT', 'SIGTERM'] as const)
    process.once(signal, () => void cleanup().finally(() => process.exit()));
  process.once('disconnect', () => void cleanup());
} catch {
  process.send?.({ type: 'failed' });
  await cleanup().catch(() => {});
  process.exitCode = 1;
  if (process.connected) process.disconnect?.();
}
