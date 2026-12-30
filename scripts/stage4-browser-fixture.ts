/* global process */
// Arnés de aceptación E2E real de AdminWeb Etapa 4. Solo entorno sintético `_e2e`
// sobre loopback con almacenamiento de pruebas. Nunca usa bases personales/demo.
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { runner } from 'node-pg-migrate';
import sharp from 'sharp';
import {
  DeleteObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/shared/config/env.js';
import { loadIdentityConfig } from '../src/shared/config/identity.js';
import { loadSessionSecret } from '../src/shared/config/sessions.js';
import { loadAdminAuthConfig } from '../src/shared/config/admin-auth.js';
import { loadEvidenceRetentionConfig } from '../src/shared/config/evidence-retention.js';
import { loadSocialLimitsConfig } from '../src/shared/config/social.js';
import { createPool } from '../src/shared/db/pool.js';
import { createMailTransport } from '../src/shared/mail/transport.js';
import { createAvatarStorage } from '../src/shared/storage/avatars.js';
import { S3EvidenceStorage } from '../src/shared/storage/evidence.js';
import { S3RetainedEvidenceStorage } from '../src/shared/storage/retained-evidence.js';
import { IdentityRepository } from '../src/modules/users/repository/identity.js';
import { RegistrationService } from '../src/modules/users/service/registration.js';
import { SessionsRepository } from '../src/modules/users/repository/sessions.js';
import { SessionsService } from '../src/modules/users/service/sessions.js';
import { AccessTokens } from '../src/modules/users/service/access-token.js';
import { createPasswordCrypto } from '../src/modules/users/service/password.js';
import { AccountPolicyRepository } from '../src/modules/users/repository/account-policy.js';
import { AccountPolicyService } from '../src/modules/users/service/account-policy.js';
import { ProfilesRepository } from '../src/modules/users/repository/profiles.js';
import { ProfilesService } from '../src/modules/users/service/profiles.js';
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
import { ContentModerationService } from '../src/modules/safety/service/content-moderation.js';
import { AdminAuditRepository } from '../src/modules/admin/repository/admin-audit.js';
import { AdminAuditService } from '../src/modules/admin/service/admin-audit.js';
import { AdminAuthRepository } from '../src/modules/admin/repository/admin-auth.js';
import { AdminAuthService } from '../src/modules/admin/service/admin-auth.js';
import { AdminAccessTokens } from '../src/modules/admin/service/admin-access-token.js';
import { AdminNotificationsRepository } from '../src/modules/admin/repository/admin-notifications.js';
import { AdminNotificationsService } from '../src/modules/admin/service/admin-notifications.js';
import { AdminCasesRepository } from '../src/modules/admin/repository/admin-cases.js';
import { AdminCasesService } from '../src/modules/admin/service/admin-cases.js';
import { AdminReadRepository } from '../src/modules/admin/repository/admin-read.js';
import { AdminConsoleService } from '../src/modules/admin/service/admin-console.js';
import { AdminMeasuresRepository } from '../src/modules/admin/repository/admin-measures.js';
import { AdminMeasuresService } from '../src/modules/admin/service/admin-measures.js';
import { AdminEvidenceRepository } from '../src/modules/admin/repository/admin-evidence.js';
import { AdminEvidenceService } from '../src/modules/admin/service/admin-evidence.js';
import {
  FilePurgeJournal,
  derivePurgeJournalSecret,
} from '../src/modules/admin/service/evidence-purge-journal.js';
import { generateTotpCodeForTimestamp } from '../src/modules/admin/service/totp-crypto.js';
import { scheduleAdminEvidenceWorker } from '../src/jobs/admin-evidence.js';

assert(
  process.send && process.env['NODE_ENV'] === 'test',
  'El fixture E2E requiere IPC y NODE_ENV=test.',
);

const base = loadConfig();
const databaseUrl = new URL(base.DATABASE_URL);
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(databaseUrl.hostname));
assert.ok(databaseUrl.pathname.endsWith('_e2e'), 'Solo base sintética _e2e.');
assert.ok(!['5550', '5433', '5560'].includes(databaseUrl.port));
assert.equal(base.STORAGE_PROVIDER, 's3-local');
assert.match(base.S3_BUCKET, /-test-/);
const s3Endpoint = new URL(base.S3_ENDPOINT);
assert.equal(s3Endpoint.hostname, '127.0.0.1');
assert.ok(!['33333'].includes(s3Endpoint.port));
const apiPort = Number(process.env['PORT'] ?? '3098');
const apiOrigin = `http://127.0.0.1:${apiPort}`;
const adminOrigin = 'http://localhost:4400';
const webOrigin = 'http://localhost:4200';
assert.ok(base.CORS_ORIGINS.includes(adminOrigin));
assert.ok(base.CORS_ORIGINS.includes(webOrigin));

const config = { ...base, HOST: '127.0.0.1', PORT: apiPort };
const identityConfig = loadIdentityConfig(config, process.env);
const jwtSecret = loadSessionSecret(identityConfig);
const adminConfig = loadAdminAuthConfig(config, identityConfig, jwtSecret);
assert.ok(adminConfig);
const retention = loadEvidenceRetentionConfig(config, process.env);
assert.equal(retention.captureEnabled, true);
assert.equal(retention.accessEnabled, true);
assert.ok(retention.purgeJournalPath);
await rm(retention.purgeJournalPath, { force: true });
await rm(
  retention.purgeCheckpointPath ??
    `${retention.purgeJournalPath}.checkpoint.json`,
  { force: true },
);
await rm(`${retention.purgeJournalPath}.lock`, { force: true });

const pool = createPool(databaseUrl.href);
await runner({
  databaseUrl: databaseUrl.href,
  dir: 'migrations',
  direction: 'up',
  migrationsTable: 'schema_migrations',
  advisoryLockMode: 'wait',
  singleTransaction: true,
  checkOrder: true,
  log: () => {},
});
await pool.query(`
  TRUNCATE TABLE
    fcmatch.admin_evidence_purge_marks,
    fcmatch.admin_storage_delete_claims,
    fcmatch.admin_evidence_jobs,
    fcmatch.admin_evidence_storage_attempts,
    fcmatch.admin_retained_evidences,
    fcmatch.admin_idempotency_keys,
    fcmatch.admin_safety_case_measures,
    fcmatch.admin_content_moderations,
    fcmatch.admin_account_measures,
    fcmatch.admin_measures,
    fcmatch.admin_notifications,
    fcmatch.admin_notification_counters,
    fcmatch.admin_safety_case_events,
    fcmatch.admin_safety_cases,
    fcmatch.admin_audit_events,
    fcmatch.admin_auth_attempts,
    fcmatch.admin_sessions,
    fcmatch.admin_auth_challenges,
    fcmatch.admin_recovery_codes,
    fcmatch.admin_totp_factors,
    fcmatch.admin_accounts,
    fcmatch.notifications,
    fcmatch.user_blocks,
    fcmatch.friend_requests,
    fcmatch.friendships,
    fcmatch.safety_reports,
    fcmatch.moderation_delegations,
    fcmatch.disputes,
    fcmatch.evidence_uploads,
    fcmatch.evidence_files,
    fcmatch.match_reports,
    fcmatch.matches,
    fcmatch.ties,
    fcmatch.rounds,
    fcmatch.stages,
    fcmatch.tournament_invitations,
    fcmatch.tournament_members,
    fcmatch.tournaments,
    fcmatch.competition_job_runs,
    fcmatch.avatar_objects,
    fcmatch.sessions,
    fcmatch.action_tokens,
    fcmatch.login_attempts,
    fcmatch.users
  RESTART IDENTITY CASCADE
`);

const s3 = new S3Client({
  endpoint: base.S3_ENDPOINT,
  region: base.S3_REGION,
  forcePathStyle: true,
  credentials: {
    accessKeyId: base.S3_ACCESS_KEY_ID,
    secretAccessKey: base.S3_SECRET_ACCESS_KEY,
  },
  maxAttempts: 1,
});
for (;;) {
  const listed = await s3.send(
    new ListObjectsV2Command({
      Bucket: base.S3_BUCKET,
      Prefix: 'admin-retained/',
    }),
  );
  const keys = (listed.Contents ?? [])
    .map((item) => item.Key)
    .filter(Boolean) as string[];
  if (keys.length === 0) break;
  for (const key of keys) {
    await s3
      .send(new DeleteObjectCommand({ Bucket: base.S3_BUCKET, Key: key }))
      .catch(() => undefined);
  }
}

const passwords = await createPasswordCrypto();
const mail = createMailTransport(config);
const mailDelivery = async () => undefined;
const registration = new RegistrationService(
  new IdentityRepository(pool),
  passwords.hash,
  mailDelivery,
  identityConfig.abuseSecret,
);
const sessionsRepo = new SessionsRepository(pool);
const sessions = new SessionsService(
  sessionsRepo,
  passwords,
  new AccessTokens(jwtSecret, identityConfig.apiOrigin),
  identityConfig.abuseSecret,
  registration,
  mailDelivery,
);
const accountPolicy = new AccountPolicyService(
  new AccountPolicyRepository(),
  sessionsRepo,
  config.SUPPORT_CONTACT_EMAIL || null,
);
sessions.setAccountPolicy(accountPolicy);
const avatarStorage = createAvatarStorage(config);
assert.ok(avatarStorage);
await avatarStorage.verify();
const evidenceStorage = new S3EvidenceStorage(config);
const retainedStorage = new S3RetainedEvidenceStorage(
  config,
  retention.retentionBucket,
);
const journal = new FilePurgeJournal(retention.purgeJournalPath, {
  checkpointSecret: derivePurgeJournalSecret(adminConfig.recoverySecret),
  checkpointPath: retention.purgeCheckpointPath,
});
const profiles = new ProfilesService(
  new ProfilesRepository(pool),
  sessions,
  registration,
  avatarStorage,
  identityConfig.csrfSecret,
  mailDelivery,
);
const notifications = new NotificationsService(
  new NotificationsRepository(),
  sessions,
  identityConfig.csrfSecret,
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
const friends = new FriendsService(
  new FriendsRepository(pool),
  sessions,
  avatarStorage,
  loadSocialLimitsConfig(),
);
const visibility = friends.visibilityPolicy();
const contentModeration = new ContentModerationService();
profiles.setVisibilityPolicy(visibility);
profiles.setContentModeration(contentModeration);
tournaments.setVisibilityPolicy(visibility);
tournaments.setContentModeration(contentModeration);
friends.setContentModeration(contentModeration);
const invitations = new TournamentInvitationsService(
  new TournamentInvitationsRepository(pool),
  tournamentsRepo,
  sessions,
  friends,
  avatarStorage,
  loadSocialLimitsConfig(),
);
invitations.setContentModeration(contentModeration);
const audit = new AdminAuditService(new AdminAuditRepository(pool));
const authService = new AdminAuthService(
  new AdminAuthRepository(pool),
  audit,
  passwords,
  new AdminAccessTokens(adminConfig.jwtSecret, adminConfig.apiOrigin),
  adminConfig,
);
const notificationsRepo = new AdminNotificationsRepository();
const notificationsService = new AdminNotificationsService(
  notificationsRepo,
  authService,
  adminConfig,
);
const measuresService = new AdminMeasuresService(
  new AdminMeasuresRepository(pool),
  authService,
  audit,
  accountPolicy,
  adminConfig,
);
const casesRepo = new AdminCasesRepository(pool, notificationsRepo);
const casesService = new AdminCasesService(
  casesRepo,
  authService,
  audit,
  adminConfig,
  avatarStorage,
  measuresService,
);
const evidenceService = new AdminEvidenceService(
  new AdminEvidenceRepository(pool),
  authService,
  audit,
  adminConfig,
  retention,
  retainedStorage,
  journal,
);
casesService.setEvidenceService(evidenceService);
profiles.setDeletionCoordinator(evidenceService);
matches.setDeletionCoordinator(evidenceService);
const consoleService = new AdminConsoleService(
  new AdminReadRepository(),
  authService,
  adminConfig,
  config,
  avatarStorage,
);
const safety = new SafetyService(
  new SafetyRepository(),
  sessions,
  friends,
  profiles,
  loadSocialLimitsConfig(),
  tournaments,
  matches,
  casesService,
);
const app = createApp(config, pool, {
  service: registration,
  config: identityConfig,
  sessions,
  profiles,
  notifications,
  tournaments,
  invitations,
  matches,
  friends,
  safety,
  adminAuth: {
    service: authService,
    config: adminConfig,
    cases: casesService,
    notifications: notificationsService,
    console: consoleService,
    measures: measuresService,
    evidence: evidenceService,
  },
});

const ownerEmail = 'owner-e2e@fcmatch.test';
const ownerPassword = 'OwnerStrongPassword!2026';
let manualSecret = '';
const provisioned = await authService.provisionOwner({
  email: ownerEmail,
  displayName: 'Propietario FCMatch E2E',
  password: ownerPassword,
  verifyInitialCode: async (provisioning) => {
    manualSecret = provisioning.manualSecret;
    const { Secret } = await import('otpauth');
    const secret = Secret.fromBase32(provisioning.manualSecret);
    return generateTotpCodeForTimestamp(Buffer.from(secret.buffer), Date.now());
  },
});

const password = 'PlayerStrongPassword!2026';
const playerHash = await passwords.hash(password);
async function insertPlayer(username: string, avatarKey: string | null = null) {
  const id = randomUUID();
  const email = `${username.toLowerCase()}@fcmatch.test`;
  const res = await pool.query<{ public_id: string; public_number: string }>(
    `INSERT INTO fcmatch.users (id, username, email, password_hash, email_verified_at, avatar_key)
     VALUES ($1, $2, $3, $4, now(), $5)
     RETURNING public_id, public_number::text AS public_number`,
    [id, username, email, playerHash, avatarKey],
  );
  return {
    id,
    email,
    publicId: res.rows[0]!.public_id,
    publicNumber: res.rows[0]!.public_number,
    username,
  };
}

const reporter = await insertPlayer('E2EReporter04');
const target = await insertPlayer('E2ETarget04');
const avatarBytes = await sharp({
  create: {
    width: 37,
    height: 19,
    channels: 3,
    background: { r: 24, g: 160, b: 92 },
  },
})
  .webp({ quality: 82 })
  .toBuffer();
const avatarSha256 = createHash('sha256').update(avatarBytes).digest('hex');
const avatarKey = `avatars/${randomBytes(16).toString('hex')}.webp`;
await s3.send(
  new PutObjectCommand({
    Bucket: base.S3_BUCKET,
    Key: avatarKey,
    Body: avatarBytes,
    ContentType: 'image/webp',
    CacheControl: 'no-store',
    IfNoneMatch: '*',
  }),
);
await pool.query(
  `INSERT INTO fcmatch.avatar_objects (object_key, user_id, state) VALUES ($1, $2, 'active')`,
  [avatarKey, target.id],
);
await pool.query('UPDATE fcmatch.users SET avatar_key = $2 WHERE id = $1', [
  target.id,
  avatarKey,
]);

const server = app.listen(apiPort, '127.0.0.1');
await new Promise<void>((resolve, reject) => {
  server.once('listening', () => resolve());
  server.once('error', reject);
});
const address = server.address() as AddressInfo;
assert.equal(address.port, apiPort);
const stopWorker = scheduleAdminEvidenceWorker(evidenceService, 1_000);

async function createRealReport() {
  const cookies = new Map<string, string>();
  const cookieHeader = () =>
    [...cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  const capture = (res: Response) => {
    for (const raw of res.headers.getSetCookie()) {
      const pair = raw.split(';')[0]!;
      const eq = pair.indexOf('=');
      const name = pair.slice(0, eq);
      const value = pair.slice(eq + 1);
      if (value) cookies.set(name, value);
      else cookies.delete(name);
    }
  };
  const csrfRes = await fetch(`${apiOrigin}/api/v1/auth/csrf`, {
    headers: { Origin: webOrigin, Cookie: cookieHeader() },
  });
  assert.equal(csrfRes.status, 200);
  capture(csrfRes);
  const csrf = (await csrfRes.json()) as { csrfToken: string };
  const loginRes = await fetch(`${apiOrigin}/api/v1/auth/login`, {
    method: 'POST',
    headers: {
      Origin: webOrigin,
      Cookie: cookieHeader(),
      'X-CSRF-Token': csrf.csrfToken,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ email: reporter.email, password }),
  });
  assert.equal(loginRes.status, 200);
  capture(loginRes);
  const login = (await loginRes.json()) as { accessToken: string };
  const postLoginCsrfRes = await fetch(`${apiOrigin}/api/v1/auth/csrf`, {
    headers: { Origin: webOrigin, Cookie: cookieHeader() },
  });
  assert.equal(postLoginCsrfRes.status, 200);
  capture(postLoginCsrfRes);
  const postLoginCsrf = (await postLoginCsrfRes.json()) as {
    csrfToken: string;
  };
  const reportRes = await fetch(`${apiOrigin}/api/v1/reports`, {
    method: 'POST',
    headers: {
      Origin: webOrigin,
      Cookie: cookieHeader(),
      'X-CSRF-Token': postLoginCsrf.csrfToken,
      Authorization: `Bearer ${login.accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      targetType: 'avatar',
      targetId: target.publicId,
      category: 'harassment_discrimination_threats',
      detail: 'Denuncia sintética real E2E de AdminWeb Etapa 4.',
    }),
  });
  const reportBody = (await reportRes.json()) as { id?: string };
  assert.equal(reportRes.status, 201, JSON.stringify(reportBody));
  const caseRow = await pool.query<{ id: string; case_number: string }>(
    `SELECT id, case_number::text AS case_number
     FROM fcmatch.admin_safety_cases WHERE safety_report_id = $1::uuid`,
    [reportBody.id],
  );
  assert.ok(caseRow.rows[0]);
  return {
    reportId: reportBody.id,
    caseId: caseRow.rows[0]!.id,
    caseRef: `D-${caseRow.rows[0]!.case_number}`,
  };
}

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  await stopWorker();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  mail.close();
  avatarStorage?.close();
  evidenceStorage.close();
  retainedStorage.close();
  s3.destroy();
  await pool.end();
}

process.on('message', async (message: unknown) => {
  if (!message || typeof message !== 'object') return;
  const msg = message as { type?: string; id?: number; command?: string };
  if (msg.type !== 'command' || typeof msg.id !== 'number') return;
  try {
    if (msg.command === 'create-report') {
      const result = await createRealReport();
      process.send?.({
        type: 'reply',
        id: msg.id,
        ok: true,
        value: {
          ...result,
          avatarSha256,
          avatarWidth: 37,
          avatarHeight: 19,
        },
      });
      return;
    }
    if (msg.command === 'stop') {
      await stop();
      process.send?.({ type: 'reply', id: msg.id, ok: true, value: null });
      process.exit(0);
    }
    throw new Error('Comando no admitido.');
  } catch (error) {
    process.send?.({
      type: 'reply',
      id: msg.id,
      ok: false,
      error: error instanceof Error ? error.message : 'Error en fixture.',
    });
  }
});

process.send?.({
  type: 'ready',
  api: `${apiOrigin}/api/v1`,
  admin: {
    email: ownerEmail,
    password: ownerPassword,
    totpSecret: manualSecret,
    recoveryCodes: provisioned.recoveryCodes,
  },
  casePending: true,
});
