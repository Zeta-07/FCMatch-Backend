// Acceptance-only harness for Phase 3 (RF-08, RF-09, blocks, reports, Avisos)
// against real Backend, isolated PostgreSQL (_test), isolated fake SMTP and
// isolated SeaweedFS S3 (28333). Never touches personal (5550) or legacy (5433) DBs.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { SMTPServer } from 'smtp-server';
import sharp from 'sharp';
import { runner } from 'node-pg-migrate';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/shared/config/env.js';
import { loadIdentityConfig } from '../src/shared/config/identity.js';
import { loadSocialLimitsConfig } from '../src/shared/config/social.js';
import { createPool } from '../src/shared/db/pool.js';
import { createMailTransport } from '../src/shared/mail/transport.js';
import { createAvatarStorage } from '../src/shared/storage/avatars.js';
import {
  S3EvidenceStorage,
  createEvidenceKey,
} from '../src/shared/storage/evidence.js';
import { IdentityRepository } from '../src/modules/users/repository/identity.js';
import { SessionsRepository } from '../src/modules/users/repository/sessions.js';
import { ProfilesRepository } from '../src/modules/users/repository/profiles.js';
import { RegistrationService } from '../src/modules/users/service/registration.js';
import { SessionsService } from '../src/modules/users/service/sessions.js';
import { ProfilesService } from '../src/modules/users/service/profiles.js';
import { AccessTokens } from '../src/modules/users/service/access-token.js';
import { createPasswordCrypto } from '../src/modules/users/service/password.js';
import { createVerificationDelivery } from '../src/modules/users/service/verification-mail.js';
import { NotificationsRepository } from '../src/modules/notifications/repository/notifications.js';
import { NotificationsService } from '../src/modules/notifications/service/notifications.js';
import { TournamentsRepository } from '../src/modules/tournaments/repository/tournaments.js';
import { TournamentsService } from '../src/modules/tournaments/service/tournaments.js';
import { TournamentInvitationsRepository } from '../src/modules/tournaments/repository/invitations.js';
import { TournamentInvitationsService } from '../src/modules/tournaments/service/invitations.js';
import { MatchesRepository } from '../src/modules/matches/repository/matches.js';
import { MatchesService } from '../src/modules/matches/service/matches.js';
import { FriendsRepository } from '../src/modules/friends/repository/friends.js';
import { FriendsService } from '../src/modules/friends/service/friends.js';
import { SafetyRepository } from '../src/modules/safety/repository/safety.js';
import { SafetyService } from '../src/modules/safety/service/safety.js';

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
assert.notEqual(database.port, '5433', 'Nunca se usa la base legada.');

const port = Number(process.env['FCMATCH_PHASE3_API_PORT'] ?? '3011');
assert([3011, 3012].includes(port));
const origins = ['http://localhost:4300', 'http://localhost:4301'];

let s3AccessKey = base.S3_ACCESS_KEY_ID;
let s3SecretKey = base.S3_SECRET_ACCESS_KEY;
if (
  base.STORAGE_PROVIDER === 's3-local' &&
  (!s3AccessKey || !s3SecretKey) &&
  process.env['TEST_STORAGE_CREDENTIALS_FILE']
) {
  const raw = JSON.parse(
    await readFile(process.env['TEST_STORAGE_CREDENTIALS_FILE'], 'utf8'),
  ) as {
    accessKeyId?: string;
    secretAccessKey?: string;
    identities?: Array<{
      credentials?: Array<{ accessKey?: string; secretKey?: string }>;
    }>;
  };
  s3AccessKey =
    raw.accessKeyId ?? raw.identities?.[0]?.credentials?.[0]?.accessKey ?? '';
  s3SecretKey =
    raw.secretAccessKey ??
    raw.identities?.[0]?.credentials?.[0]?.secretKey ??
    '';
}

const smtp = new SMTPServer({
  authOptional: true,
  disabledCommands: ['AUTH', 'STARTTLS'],
  onData(stream, _session, callback) {
    stream.resume();
    stream.on('end', () => callback());
  },
});
await new Promise<void>((resolve) => smtp.listen(0, '127.0.0.1', resolve));
const smtpPort = (smtp.server.address() as { port: number }).port;

const config = {
  ...base,
  DATABASE_URL: database.href,
  CORS_ORIGINS: origins,
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: smtpPort,
  SMTP_SECURE: false,
  SMTP_USER: '',
  SMTP_PASSWORD: '',
  S3_ACCESS_KEY_ID: s3AccessKey,
  S3_SECRET_ACCESS_KEY: s3SecretKey,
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
const mail = createMailTransport(config);
const delivery = (purpose: 'verification' | 'reset' | 'email-change') =>
  createVerificationDelivery(
    (message) => mail.sendMail(message),
    config.SMTP_FROM,
    identity.webOrigin,
    () => {},
    purpose,
  );
const registration = new RegistrationService(
  new IdentityRepository(pool),
  passwords.hash,
  delivery('verification'),
  identity.abuseSecret,
);
const sessions = new SessionsService(
  new SessionsRepository(pool),
  passwords,
  new AccessTokens(randomBytes(32).toString('hex'), identity.apiOrigin),
  identity.abuseSecret,
  registration,
  delivery('reset'),
);
const storage = createAvatarStorage(config);
if (storage) await storage.verify();
const evidenceStorage =
  config.STORAGE_PROVIDER === 'disabled' ? null : new S3EvidenceStorage(config);
const profiles = new ProfilesService(
  new ProfilesRepository(pool),
  sessions,
  registration,
  storage,
  identity.csrfSecret,
  delivery('email-change'),
);
const tournamentsRepo = new TournamentsRepository(pool);
const tournaments = new TournamentsService(tournamentsRepo, sessions);
const matches = new MatchesService(
  new MatchesRepository(pool),
  sessions,
  tournaments,
  evidenceStorage,
);
tournaments.configureCompetition(matches);
const socialLimits = loadSocialLimitsConfig();
const friends = new FriendsService(
  new FriendsRepository(pool),
  sessions,
  storage,
  socialLimits,
);
const visibilityPolicy = friends.visibilityPolicy();
profiles.setVisibilityPolicy(visibilityPolicy);
tournaments.setVisibilityPolicy(visibilityPolicy);
const invitations = new TournamentInvitationsService(
  new TournamentInvitationsRepository(pool),
  tournamentsRepo,
  sessions,
  friends,
  storage,
  socialLimits,
);
const safety = new SafetyService(
  new SafetyRepository(),
  sessions,
  friends,
  profiles,
  socialLimits,
  tournaments,
  matches,
);
const notifications = new NotificationsService(
  new NotificationsRepository(),
  sessions,
  identity.csrfSecret,
);

const accounts: {
  role: 'org' | 'alice' | 'rival';
  id: string;
  publicNumber: string;
  email: string;
  username: string;
  password: string;
}[] = [];
const uploadedKeys: string[] = [];
const seededTournamentIds: string[] = [];
let server: ReturnType<ReturnType<typeof createApp>['listen']> | undefined;
let closing = false;

async function cleanup() {
  if (closing) return;
  closing = true;
  if (server) await new Promise<void>((done) => server!.close(() => done()));
  await new Promise<void>((done) => smtp.close(() => done()));
  mail.close();
  for (const key of uploadedKeys) {
    await evidenceStorage?.delete(key).catch(() => {});
  }
  const ids = accounts.map((a) => a.id);
  if (ids.length) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (const table of [
        'audit_log',
        'league_state',
        'group_state',
        'groups',
        'group_members',
        'member_participation_history',
      ]) {
        await client.query(`ALTER TABLE fcmatch.${table} DISABLE TRIGGER USER`);
      }
      const tids = seededTournamentIds;
      await client.query(
        'DELETE FROM fcmatch.safety_reports WHERE reporter_user_id=ANY($1::uuid[]) OR reported_user_id=ANY($1::uuid[]) OR tournament_id=ANY($2::uuid[])',
        [ids, tids],
      );
      await client.query(
        'DELETE FROM fcmatch.tournament_invitations WHERE inviter_user_id=ANY($1::uuid[]) OR invitee_user_id=ANY($1::uuid[]) OR tournament_id=ANY($2::uuid[])',
        [ids, tids],
      );
      await client.query(
        'DELETE FROM fcmatch.user_blocks WHERE blocker_id=ANY($1::uuid[]) OR blocked_id=ANY($1::uuid[])',
        [ids],
      );
      await client.query(
        'DELETE FROM fcmatch.friendships WHERE user_low_id=ANY($1::uuid[]) OR user_high_id=ANY($1::uuid[])',
        [ids],
      );
      await client.query(
        'DELETE FROM fcmatch.friend_requests WHERE sender_id=ANY($1::uuid[]) OR recipient_id=ANY($1::uuid[])',
        [ids],
      );
      await client.query(
        'DELETE FROM fcmatch.notifications WHERE user_id=ANY($1::uuid[])',
        [ids],
      );
      if (tids.length) {
        await client.query(
          'DELETE FROM fcmatch.evidence_files WHERE report_id IN (SELECT id FROM fcmatch.match_reports WHERE match_id IN (SELECT id FROM fcmatch.matches WHERE tournament_id=ANY($1::uuid[])))',
          [tids],
        );
        await client.query(
          'DELETE FROM fcmatch.match_reports WHERE match_id IN (SELECT id FROM fcmatch.matches WHERE tournament_id=ANY($1::uuid[]))',
          [tids],
        );
        await client.query(
          'DELETE FROM fcmatch.audit_log WHERE tournament_id=ANY($1::uuid[])',
          [tids],
        );
        await client.query(
          'DELETE FROM fcmatch.matches WHERE tournament_id=ANY($1::uuid[])',
          [tids],
        );
        await client.query(
          'DELETE FROM fcmatch.ties WHERE round_id IN (SELECT id FROM fcmatch.rounds WHERE stage_id IN (SELECT id FROM fcmatch.stages WHERE tournament_id=ANY($1::uuid[])))',
          [tids],
        );
        await client.query(
          'DELETE FROM fcmatch.rounds WHERE stage_id IN (SELECT id FROM fcmatch.stages WHERE tournament_id=ANY($1::uuid[]))',
          [tids],
        );
        await client.query(
          'DELETE FROM fcmatch.stages WHERE tournament_id=ANY($1::uuid[])',
          [tids],
        );
        await client.query(
          'DELETE FROM fcmatch.member_participation_history WHERE tournament_id=ANY($1::uuid[])',
          [tids],
        );
        await client.query(
          'DELETE FROM fcmatch.tournament_members WHERE tournament_id=ANY($1::uuid[])',
          [tids],
        );
        await client.query(
          'DELETE FROM fcmatch.tournaments WHERE id=ANY($1::uuid[])',
          [tids],
        );
      }
      await client.query(
        'DELETE FROM fcmatch.sessions WHERE user_id=ANY($1::uuid[])',
        [ids],
      );
      await client.query(
        'DELETE FROM fcmatch.action_tokens WHERE user_id=ANY($1::uuid[])',
        [ids],
      );
      await client.query('DELETE FROM fcmatch.users WHERE id=ANY($1::uuid[])', [
        ids,
      ]);
      for (const table of [
        'audit_log',
        'league_state',
        'group_state',
        'groups',
        'group_members',
        'member_participation_history',
      ]) {
        await client.query(`ALTER TABLE fcmatch.${table} ENABLE TRIGGER USER`);
      }
      await client.query('COMMIT');
    } catch {
      await client.query('ROLLBACK').catch(() => {});
    } finally {
      client.release();
    }
  }
  storage?.close();
  evidenceStorage?.close();
  await pool.end().catch(() => {});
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

  const prefix = `e2e_p3_${randomBytes(4).toString('hex')}`;
  const password = `Fase3Real ${randomBytes(10).toString('hex')}`;
  const hash = await passwords.hash(password);
  for (const role of ['org', 'alice', 'rival'] as const) {
    const id = randomUUID();
    const email = `${prefix}_${role}@fcmatch.test`;
    const username = `${prefix}_${role}`;
    const inserted = await pool.query<{ public_number: string }>(
      'INSERT INTO fcmatch.users(id,email,username,password_hash,league_name,email_verified_at) VALUES($1,$2,$3,$4,$5,CURRENT_TIMESTAMP) RETURNING public_number',
      [id, email, username, hash, `Liga ${role}`],
    );
    accounts.push({
      role,
      id,
      publicNumber: inserted.rows[0]!.public_number,
      email,
      username,
      password,
    });
  }
  const [org, alice, rival] = accounts;

  // 1. Open knockout tournament organized by org (with org and rival as active members)
  const openTournamentId = randomUUID();
  seededTournamentIds.push(openTournamentId);
  const evidenceTournamentId = randomUUID();
  seededTournamentIds.push(evidenceTournamentId);
  const seedClient = await pool.connect();
  try {
    await seedClient.query('BEGIN');
    await seedClient.query('SET CONSTRAINTS ALL DEFERRED');
    await seedClient.query(
      `INSERT INTO fcmatch.tournaments(id,name,description,badge,format,max_participants,advance_mode,status,publication_mode,invite_code,organizer_id)
       VALUES($1,$2,$3,'trophy','knockout',8,NULL,'open','explicit',$4,$5)`,
      [
        openTournamentId,
        'Copa Real Fase 3',
        'Torneo abierto real para aceptación de Fase 3.',
        randomBytes(24).toString('base64url'),
        org!.id,
      ],
    );
    for (const user of [org!, rival!]) {
      await seedClient.query(
        `INSERT INTO fcmatch.tournament_members(tournament_id,user_id,is_collaborator,is_participant,status,participation_status)
         VALUES($1,$2,false,true,'active','active')`,
        [openTournamentId, user.id],
      );
    }

    // 2. In-progress tournament with 1 real reported match + real SeaweedFS S3 WebP evidence
    await seedClient.query(
      `INSERT INTO fcmatch.tournaments(id,name,description,badge,format,max_participants,advance_mode,status,publication_mode,invite_code,organizer_id)
       VALUES($1,$2,$3,'shield','knockout',8,NULL,'in_progress','explicit',$4,$5)`,
      [
        evidenceTournamentId,
        'Copa Evidencia Real',
        'Torneo en curso con evidencia real en SeaweedFS.',
        randomBytes(24).toString('base64url'),
        org!.id,
      ],
    );
    for (const user of [org!, alice!, rival!]) {
      await seedClient.query(
        `INSERT INTO fcmatch.tournament_members(tournament_id,user_id,is_collaborator,is_participant,status,participation_status)
         VALUES($1,$2,false,true,'active','active')`,
        [evidenceTournamentId, user.id],
      );
    }
    await seedClient.query('COMMIT');
  } catch (seedErr) {
    await seedClient.query('ROLLBACK').catch(() => {});
    throw seedErr;
  } finally {
    seedClient.release();
  }
  const stageId = randomUUID();
  const roundId = randomUUID();
  const tieId = randomUUID();
  const matchId = randomUUID();
  const reportId = randomUUID();
  const evidenceId = randomUUID();
  await pool.query(
    `INSERT INTO fcmatch.stages(id,tournament_id,kind) VALUES($1,$2,'knockout')`,
    [stageId, evidenceTournamentId],
  );
  await pool.query(
    `INSERT INTO fcmatch.rounds(id,stage_id,number) VALUES($1,$2,1)`,
    [roundId, stageId],
  );
  await pool.query(
    `INSERT INTO fcmatch.ties(id,round_id,position,home_id,away_id,status) VALUES($1,$2,1,$3,$4,'playing')`,
    [tieId, roundId, alice!.id, rival!.id],
  );
  await pool.query(
    `INSERT INTO fcmatch.matches(id,tournament_id,tie_id,home_id,away_id,status,leg)
     VALUES($1,$2,$3,$4,$5,'reported',1)`,
    [matchId, evidenceTournamentId, tieId, alice!.id, rival!.id],
  );
  await pool.query(
    `INSERT INTO fcmatch.match_reports(id,match_id,reporter_id,home_score,away_score,auto_confirm_at)
     VALUES($1,$2,$3,1,2,clock_timestamp() + interval '24 hours')`,
    [reportId, matchId, rival!.id],
  );
  if (evidenceStorage) {
    const webp = await sharp({
      create: {
        width: 64,
        height: 64,
        channels: 3,
        background: { r: 24, g: 33, b: 45 },
      },
    })
      .webp()
      .toBuffer();
    const key = createEvidenceKey();
    await evidenceStorage.upload(key, webp, 'image/webp');
    uploadedKeys.push(key);
    await pool.query(
      `INSERT INTO fcmatch.evidence_files(id,report_id,object_key,content_type,size)
       VALUES($1,$2,$3,'image/webp',$4)`,
      [evidenceId, reportId, key, webp.length],
    );
  }

  server = createApp(config, pool, {
    service: registration,
    config: identity,
    sessions,
    profiles,
    notifications,
    tournaments,
    invitations,
    matches,
    friends,
    safety,
  }).listen(port, '127.0.0.1');
  await new Promise<void>((done, reject) => {
    server!.once('listening', done);
    server!.once('error', reject);
  });
  server.requestTimeout = 30_000;

  process.send!({
    type: 'ready',
    api: identity.apiOrigin,
    accounts: accounts.map(
      ({ role, publicNumber, email, username, password }) => ({
        role,
        publicNumber,
        email,
        username,
        password,
      }),
    ),
    openTournamentId,
    evidenceTournamentId,
    matchId,
    evidenceId,
  });

  process.on('message', async (message: unknown) => {
    if (
      !message ||
      typeof message !== 'object' ||
      !('id' in message) ||
      !('command' in message)
    ) {
      return;
    }
    try {
      if (message.command === 'stop') {
        await cleanup();
        process.send?.(
          { type: 'reply', id: message.id, ok: true, value: 'cleaned' },
          () => process.disconnect?.(),
        );
      } else {
        throw new Error('Comando no permitido.');
      }
    } catch {
      process.send?.({ type: 'reply', id: message.id, ok: false });
    }
  });

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => void cleanup().finally(() => process.exit()));
  }
  process.once('disconnect', () => void cleanup());
} catch (err) {
  console.error(err);
  process.send?.({ type: 'failed' });
  await cleanup().catch(() => {});
  process.exitCode = 1;
  if (process.connected) process.disconnect?.();
}
