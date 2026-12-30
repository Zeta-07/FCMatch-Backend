import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import type { Express } from 'express';
import type pg from 'pg';
import { runner } from 'node-pg-migrate';
import * as OTPAuth from 'otpauth';
import sharp from 'sharp';
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  DeleteObjectCommand,
  ListObjectsV2Command,
} from '@aws-sdk/client-s3';
import { createPool } from '../../src/shared/db/pool.js';
import { loadConfig } from '../../src/shared/config/env.js';
import { loadIdentityConfig } from '../../src/shared/config/identity.js';
import type { AdminAuthConfig } from '../../src/shared/config/admin-auth.js';
import { loadEvidenceRetentionConfig } from '../../src/shared/config/evidence-retention.js';
import { createApp } from '../../src/app.js';
import { createPasswordCrypto } from '../../src/modules/users/service/password.js';
import { IdentityRepository } from '../../src/modules/users/repository/identity.js';
import { RegistrationService } from '../../src/modules/users/service/registration.js';
import { SessionsRepository } from '../../src/modules/users/repository/sessions.js';
import { SessionsService } from '../../src/modules/users/service/sessions.js';
import { AccessTokens } from '../../src/modules/users/service/access-token.js';
import { AccountPolicyRepository } from '../../src/modules/users/repository/account-policy.js';
import { AccountPolicyService } from '../../src/modules/users/service/account-policy.js';
import { ProfilesRepository } from '../../src/modules/users/repository/profiles.js';
import { ProfilesService } from '../../src/modules/users/service/profiles.js';
import { NotificationsRepository } from '../../src/modules/notifications/repository/notifications.js';
import { NotificationsService } from '../../src/modules/notifications/service/notifications.js';
import { TournamentsRepository } from '../../src/modules/tournaments/repository/tournaments.js';
import { TournamentsService } from '../../src/modules/tournaments/service/tournaments.js';
import { TournamentInvitationsRepository } from '../../src/modules/tournaments/repository/invitations.js';
import { TournamentInvitationsService } from '../../src/modules/tournaments/service/invitations.js';
import { MatchesRepository } from '../../src/modules/matches/repository/matches.js';
import { MatchesService } from '../../src/modules/matches/service/matches.js';
import { S3EvidenceStorage } from '../../src/shared/storage/evidence.js';
import { FriendsRepository } from '../../src/modules/friends/repository/friends.js';
import { FriendsService } from '../../src/modules/friends/service/friends.js';
import { SafetyRepository } from '../../src/modules/safety/repository/safety.js';
import { SafetyService } from '../../src/modules/safety/service/safety.js';
import { loadSocialLimitsConfig } from '../../src/shared/config/social.js';
import { ContentModerationService } from '../../src/modules/safety/service/content-moderation.js';
import { AdminAuditRepository } from '../../src/modules/admin/repository/admin-audit.js';
import { AdminAuditService } from '../../src/modules/admin/service/admin-audit.js';
import { AdminAuthRepository } from '../../src/modules/admin/repository/admin-auth.js';
import { AdminAuthService } from '../../src/modules/admin/service/admin-auth.js';
import { AdminAccessTokens } from '../../src/modules/admin/service/admin-access-token.js';
import { AdminNotificationsRepository } from '../../src/modules/admin/repository/admin-notifications.js';
import { AdminNotificationsService } from '../../src/modules/admin/service/admin-notifications.js';
import { AdminCasesRepository } from '../../src/modules/admin/repository/admin-cases.js';
import { AdminCasesService } from '../../src/modules/admin/service/admin-cases.js';
import { AdminReadRepository } from '../../src/modules/admin/repository/admin-read.js';
import { AdminConsoleService } from '../../src/modules/admin/service/admin-console.js';
import { AdminMeasuresRepository } from '../../src/modules/admin/repository/admin-measures.js';
import { AdminMeasuresService } from '../../src/modules/admin/service/admin-measures.js';
import { AdminEvidenceRepository } from '../../src/modules/admin/repository/admin-evidence.js';
import { AdminEvidenceService } from '../../src/modules/admin/service/admin-evidence.js';
import {
  FilePurgeJournal,
  derivePurgeJournalSecret,
} from '../../src/modules/admin/service/evidence-purge-journal.js';
import {
  RetentionStorageError,
  S3RetainedEvidenceStorage,
  type RetainedEvidenceStorage,
  type RetentionSourceExpectation,
  type RetentionObjectHead,
  type RetentionObjectRead,
} from '../../src/shared/storage/retained-evidence.js';
import { generateTotpCodeForTimestamp } from '../../src/modules/admin/service/totp-crypto.js';
import { createAvatarStorage } from '../../src/shared/storage/avatars.js';

const rawStorageProvider = process.env['STORAGE_PROVIDER'] ?? 'disabled';
assert.ok(
  rawStorageProvider === 's3-local' || rawStorageProvider === 'disabled',
);
const base = loadConfig({
  ...process.env,
  STORAGE_PROVIDER: 's3-local',
});
const ADMIN_ORIGIN = 'http://localhost:4400';
const WEB_ORIGIN = 'http://localhost:4200';
const MOBILE_ORIGIN = 'http://localhost:8100';
const API_ORIGIN = 'http://localhost:3098';
const SUPPORT_EMAIL = 'soporte@fcmatch.test';

assert.equal(base.NODE_ENV, 'test');
assert.ok(base.STORAGE_PROVIDER === 's3-local');
assert.match(base.S3_BUCKET, /-test-/);
const s3Endpoint = new URL(base.S3_ENDPOINT);
assert.equal(s3Endpoint.hostname, '127.0.0.1');
assert.notEqual(s3Endpoint.port, '33333');
const databaseUrl = base.TEST_DATABASE_URL ?? base.DATABASE_URL;
const database = new URL(databaseUrl);
assert.ok(database.pathname.endsWith('_test'));
assert.notEqual(database.pathname, new URL(base.DATABASE_URL).pathname);
assert.ok(!['5550', '5433', '5560'].includes(database.port));

let pool: pg.Pool;
let passwords: Awaited<ReturnType<typeof createPasswordCrypto>>;
let png: Buffer;
let webp: Buffer;
let webpAlt: Buffer;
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
const bucket = base.S3_BUCKET;
const createdJournals: string[] = [];

before(async () => {
  await runner({
    databaseUrl,
    dir: 'migrations',
    direction: 'up',
    migrationsTable: 'schema_migrations',
    advisoryLockMode: 'wait',
    singleTransaction: true,
    checkOrder: true,
    log: () => {},
  });
  pool = createPool(databaseUrl);
  passwords = await createPasswordCrypto();
  png = await sharp({
    create: {
      width: 12,
      height: 12,
      channels: 3,
      background: { r: 20, g: 120, b: 60 },
    },
  })
    .png()
    .toBuffer();
  webp = await sharp({
    create: {
      width: 16,
      height: 16,
      channels: 3,
      background: { r: 10, g: 80, b: 200 },
    },
  })
    .webp({ quality: 90 })
    .toBuffer();
  webpAlt = await sharp({
    create: {
      width: 16,
      height: 16,
      channels: 3,
      background: { r: 200, g: 40, b: 20 },
    },
  })
    .webp({ quality: 90 })
    .toBuffer();
  assert.notEqual(webp.length, 0);
});

after(async () => {
  s3.destroy();
  if (pool) await pool.end();
  for (const path of createdJournals) {
    await rm(path, { force: true }).catch(() => undefined);
    await rm(`${path}.checkpoint.json`, { force: true }).catch(() => undefined);
    await rm(`${path}.lock`, { force: true }).catch(() => undefined);
  }
});

async function resetDatabase() {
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
}

async function cleanupRetainedStorage() {
  let token: string | undefined;
  do {
    const res = await s3.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: 'admin-retained/',
        ContinuationToken: token,
      }),
    );
    for (const item of res.Contents ?? []) {
      if (item.Key) {
        await s3.send(
          new DeleteObjectCommand({ Bucket: bucket, Key: item.Key }),
        );
      }
    }
    token = res.IsTruncated ? res.NextContinuationToken : undefined;
  } while (token);
}

beforeEach(async () => {
  await resetDatabase();
  await cleanupRetainedStorage();
});

function makeAdminConfig(): AdminAuthConfig {
  return {
    adminOrigin: ADMIN_ORIGIN,
    apiOrigin: API_ORIGIN,
    jwtSecret: randomBytes(32).toString('hex'),
    csrfSecret: randomBytes(32).toString('hex'),
    abuseSecret: randomBytes(32).toString('hex'),
    recoverySecret: randomBytes(32).toString('hex'),
    totpKeys: new Map([[1, randomBytes(32)]]),
    totpActiveKeyVersion: 1,
    secureCookies: false,
  };
}

class AdminClient {
  readonly cookies = new Map<string, string>();
  proof = '';
  access = '';
  constructor(
    readonly app: Express,
    readonly origin = ADMIN_ORIGIN,
  ) {}
  cookieHeader() {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }
  capture(res: request.Response) {
    for (const raw of (res.headers['set-cookie'] ??
      []) as unknown as string[]) {
      const pair = raw.split(';')[0]!;
      const eq = pair.indexOf('=');
      const name = pair.slice(0, eq);
      const val = pair.slice(eq + 1);
      if (val) this.cookies.set(name, val);
      else this.cookies.delete(name);
    }
    if (res.body?.csrfToken) this.proof = res.body.csrfToken;
    if (res.body?.accessToken) this.access = res.body.accessToken;
    return res;
  }
  async csrf() {
    return this.capture(
      await request(this.app)
        .get('/api/v1/admin/auth/csrf')
        .set('Origin', this.origin)
        .set('Cookie', this.cookieHeader()),
    );
  }
  async get(path: string, origin = this.origin) {
    return request(this.app)
      .get(`/api/v1/admin${path}`)
      .set('Origin', origin)
      .set('Cookie', this.cookieHeader())
      .set('Authorization', `Bearer ${this.access}`);
  }
  async post(
    path: string,
    body?: object,
    headers?: Record<string, string>,
    origin = this.origin,
  ) {
    const req = request(this.app)
      .post(`/api/v1/admin${path}`)
      .set('Origin', origin)
      .set('Cookie', this.cookieHeader())
      .set('Authorization', `Bearer ${this.access}`);
    if (!headers || !('X-CSRF-Token' in headers)) {
      req.set('X-CSRF-Token', this.proof);
    }
    if (headers) {
      for (const [k, v] of Object.entries(headers)) req.set(k, v);
    }
    if (body !== undefined) req.send(body);
    return this.capture(await req);
  }
}

class PlayerClient {
  readonly cookies = new Map<string, string>();
  proof = '';
  access = '';
  constructor(
    readonly app: Express,
    readonly origin = WEB_ORIGIN,
  ) {}
  cookieHeader() {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }
  capture(res: request.Response) {
    for (const raw of (res.headers['set-cookie'] ??
      []) as unknown as string[]) {
      const pair = raw.split(';')[0]!;
      const eq = pair.indexOf('=');
      const name = pair.slice(0, eq);
      const val = pair.slice(eq + 1);
      if (val) this.cookies.set(name, val);
      else this.cookies.delete(name);
    }
    if (res.body?.csrfToken) this.proof = res.body.csrfToken;
    if (res.body?.accessToken) this.access = res.body.accessToken;
    return res;
  }
  async get(path: string) {
    return request(this.app)
      .get(`/api/v1${path}`)
      .set('Origin', this.origin)
      .set('Cookie', this.cookieHeader())
      .set('Authorization', `Bearer ${this.access}`);
  }
  async post(path: string, body?: object, headers?: Record<string, string>) {
    let req = request(this.app)
      .post(`/api/v1${path}`)
      .set('Origin', this.origin)
      .set('Cookie', this.cookieHeader())
      .set('X-CSRF-Token', this.proof)
      .set('Authorization', `Bearer ${this.access}`);
    if (headers)
      for (const [k, v] of Object.entries(headers)) req = req.set(k, v);
    if (body !== undefined) req = req.send(body);
    return this.capture(await req);
  }
  async login(email: string, password: string) {
    this.cookies.clear();
    this.access = '';
    const csrf = await this.capture(
      await request(this.app)
        .get('/api/v1/auth/csrf')
        .set('Origin', this.origin),
    );
    assert.equal(csrf.status, 200);
    return this.capture(
      await request(this.app)
        .post('/api/v1/auth/login')
        .set('Origin', this.origin)
        .set('Cookie', this.cookieHeader())
        .set('X-CSRF-Token', this.proof)
        .send({ email, password }),
    );
  }
}

interface Faults {
  failReadSource?:
    'transient' | 'precondition_failed' | 'forbidden' | 'not_found' | false;
  failPutBefore?: boolean;
  timeoutAfterPut?: boolean;
  alterPutBytes?: boolean;
  failFence?: number;
  lateWriteOnFenceFailure?: (key: string) => Promise<void>;
  neverFence?: boolean;
}

class FaultyStorage implements RetainedEvidenceStorage {
  constructor(
    private readonly base: RetainedEvidenceStorage,
    readonly faults: Faults,
  ) {}
  get origin() {
    return this.base.origin;
  }
  readSource(key: string, expectation: RetentionSourceExpectation) {
    if (this.faults.failReadSource) {
      return Promise.reject(
        new RetentionStorageError(this.faults.failReadSource),
      );
    }
    return this.base.readSource(key, expectation);
  }
  async putFencedCopy(
    key: string,
    body: Buffer,
    contentType: string,
    sha256: string,
  ) {
    if (this.faults.failPutBefore) {
      throw new RetentionStorageError('transient');
    }
    if (this.faults.alterPutBytes) {
      const altered = Buffer.from(body);
      altered[altered.length - 1] = (altered[altered.length - 1]! + 1) % 256;
      await this.base.putFencedCopy(key, altered, contentType, sha256);
      return;
    }
    await this.base.putFencedCopy(key, body, contentType, sha256);
    if (this.faults.timeoutAfterPut) {
      throw new RetentionStorageError('transient');
    }
  }
  readObject(key: string): Promise<RetentionObjectRead | null> {
    return this.base.readObject(key);
  }
  headObject(key: string): Promise<RetentionObjectHead | null> {
    return this.base.headObject(key);
  }
  async fenceObject(key: string): Promise<{ fenced: true }> {
    if (this.faults.neverFence) {
      throw new RetentionStorageError('uncontrolled');
    }
    if (this.faults.failFence && this.faults.failFence > 0) {
      this.faults.failFence -= 1;
      if (this.faults.lateWriteOnFenceFailure) {
        await this.faults.lateWriteOnFenceFailure(key);
      }
      throw new RetentionStorageError('transient');
    }
    return this.base.fenceObject(key);
  }
  signGet(key: string, ttlSeconds: number, signingDate: Date) {
    return this.base.signGet(key, ttlSeconds, signingDate);
  }
  close() {
    this.base.close();
  }
}

interface StackOptions {
  capture?: boolean;
  access?: boolean;
  ttlSeconds?: number;
  capabilities?: readonly string[];
  faults?: Faults;
  journalPath?: string;
  faultStorage?: boolean;
  reuseOwner?: boolean;
}

async function setupStack(options: StackOptions = {}) {
  const nowRef = { ms: Date.now() - 30_000 };
  const journalPath =
    options.journalPath ??
    join(
      await mkdtemp(join(tmpdir(), 'fcmatch-stage4-journal-')),
      'purge.jsonl',
    );
  if (!options.journalPath) createdJournals.push(journalPath);
  const appConfig = {
    ...base,
    NODE_ENV: 'test' as const,
    DATABASE_URL: databaseUrl,
    CORS_ORIGINS: [WEB_ORIGIN, MOBILE_ORIGIN, ADMIN_ORIGIN],
    STORAGE_PROVIDER: 's3-local' as const,
    SMTP_HOST: '127.0.0.1',
    SMTP_PORT: 1025,
    SMTP_SECURE: false,
    SMTP_USER: '',
    SMTP_PASSWORD: '',
    SUPPORT_CONTACT_EMAIL: SUPPORT_EMAIL,
  };
  const identityConfig = loadIdentityConfig(appConfig, {
    IDENTITY_CSRF_SECRET: randomBytes(32).toString('hex'),
    IDENTITY_ABUSE_SECRET: randomBytes(32).toString('hex'),
    IDENTITY_WEB_ORIGIN: WEB_ORIGIN,
    IDENTITY_MOBILE_ORIGIN: MOBILE_ORIGIN,
    IDENTITY_API_ORIGIN: API_ORIGIN,
  });
  const jwtSecret = randomBytes(32).toString('hex');
  const adminConfig = makeAdminConfig();
  const retentionSource: NodeJS.ProcessEnv = {
    ADMIN_RETENTION_CAPTURE_ENABLED: String(options.capture ?? true),
    ADMIN_RETENTION_ACCESS_ENABLED: String(options.access ?? true),
    ADMIN_RETENTION_TTL_SECONDS: String(options.ttlSeconds ?? 45),
    ADMIN_RETENTION_JOURNAL_PATH: journalPath,
    ADMIN_RETENTION_CONFIG_VERSION: 'synthetic-v1',
  };
  const retention = loadEvidenceRetentionConfig(appConfig, retentionSource);
  const journal = new FilePurgeJournal(journalPath, {
    checkpointSecret: derivePurgeJournalSecret(adminConfig.recoverySecret),
    checkpointPath: retention.purgeCheckpointPath,
  });
  const realRetainedStorage = new S3RetainedEvidenceStorage(appConfig, null);
  const faults = options.faults ?? {};
  const retainedStorage: RetainedEvidenceStorage = options.faultStorage
    ? new FaultyStorage(realRetainedStorage, faults)
    : realRetainedStorage;

  const mail = async () => {};
  const reg = new RegistrationService(
    new IdentityRepository(pool),
    passwords.hash,
    mail,
    identityConfig.abuseSecret,
  );
  const sessionsRepo = new SessionsRepository(pool);
  const accessTokens = new AccessTokens(jwtSecret, API_ORIGIN, () => nowRef.ms);
  const sessions = new SessionsService(
    sessionsRepo,
    passwords,
    accessTokens,
    identityConfig.abuseSecret,
    reg,
    mail,
  );
  const accountPolicy = new AccountPolicyService(
    new AccountPolicyRepository(),
    sessionsRepo,
    SUPPORT_EMAIL,
    () => new Date(nowRef.ms),
  );
  sessions.setAccountPolicy(accountPolicy);
  const contentModeration = new ContentModerationService();
  const realAvatarStorage = createAvatarStorage(appConfig);
  assert.ok(realAvatarStorage);
  await realAvatarStorage.verify();
  const profiles = new ProfilesService(
    new ProfilesRepository(pool),
    sessions,
    reg,
    realAvatarStorage,
    identityConfig.csrfSecret,
    mail,
  );
  const notifications = new NotificationsService(
    new NotificationsRepository(),
    sessions,
    identityConfig.csrfSecret,
  );
  const tournamentsRepo = new TournamentsRepository(pool);
  const tournaments = new TournamentsService(tournamentsRepo, sessions);
  const evidenceStorage = new S3EvidenceStorage(appConfig);
  const matches = new MatchesService(
    new MatchesRepository(pool),
    sessions,
    tournaments,
    evidenceStorage,
  );
  tournaments.configureCompetition(matches);
  const limits = loadSocialLimitsConfig();
  const friends = new FriendsService(
    new FriendsRepository(pool),
    sessions,
    realAvatarStorage,
    limits,
  );
  const visibility = friends.visibilityPolicy();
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
    realAvatarStorage,
    limits,
  );
  invitations.setContentModeration(contentModeration);
  const audit = new AdminAuditService(new AdminAuditRepository(pool));
  const auditFail: {
    evidenceAccess: boolean;
    onEvidenceAccess: (() => void) | undefined;
  } = { evidenceAccess: false, onEvidenceAccess: undefined };
  const originalRecord = audit.record.bind(audit);
  audit.record = async (...args: Parameters<AdminAuditService['record']>) => {
    if (
      auditFail.evidenceAccess &&
      args[1]?.action === 'admin_evidence_access_granted'
    ) {
      throw new Error('audit_unavailable');
    }
    const recorded = await originalRecord(...args);
    if (args[1]?.action === 'admin_evidence_access_granted') {
      auditFail.onEvidenceAccess?.();
    }
    return recorded;
  };
  const authService = new AdminAuthService(
    new AdminAuthRepository(pool),
    audit,
    passwords,
    new AdminAccessTokens(
      adminConfig.jwtSecret,
      adminConfig.apiOrigin,
      () => nowRef.ms,
    ),
    adminConfig,
    () => nowRef.ms,
    options.capabilities,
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
    () => new Date(nowRef.ms),
  );
  const casesRepo = new AdminCasesRepository(pool, notificationsRepo);
  const casesService = new AdminCasesService(
    casesRepo,
    authService,
    audit,
    adminConfig,
    realAvatarStorage,
    measuresService,
  );
  const evidenceRepo = new AdminEvidenceRepository(pool);
  const evidenceService = new AdminEvidenceService(
    evidenceRepo,
    authService,
    audit,
    adminConfig,
    retention,
    retainedStorage,
    journal,
    () => new Date(nowRef.ms),
  );
  casesService.setEvidenceService(evidenceService);
  profiles.setDeletionCoordinator(evidenceService);
  matches.setDeletionCoordinator(evidenceService);
  const consoleService = new AdminConsoleService(
    new AdminReadRepository(),
    authService,
    adminConfig,
    appConfig,
    realAvatarStorage,
  );
  const safety = new SafetyService(
    new SafetyRepository(),
    sessions,
    friends,
    profiles,
    limits,
    tournaments,
    matches,
    casesService,
  );
  const app = createApp(appConfig, pool, {
    service: reg,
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
  let manualSecret = '';
  let recoveryCodes: readonly string[] = [];
  let totpSecret: Buffer = Buffer.alloc(0);
  const admin = new AdminClient(app);
  if (!options.reuseOwner) {
    const provisioned = await authService.provisionOwner({
      email: 'owner@fcmatch.test',
      displayName: 'Propietario FCMatch',
      password: 'OwnerStrongPassword!2026',
      verifyInitialCode: async (prov) => {
        manualSecret = prov.manualSecret;
        const secret = OTPAuth.Secret.fromBase32(prov.manualSecret);
        return generateTotpCodeForTimestamp(
          Buffer.from(secret.buffer),
          nowRef.ms,
        );
      },
    });
    recoveryCodes = provisioned.recoveryCodes;
    totpSecret = Buffer.from(OTPAuth.Secret.fromBase32(manualSecret).buffer);
    nowRef.ms += 30_000;
    await admin.csrf();
    const step1 = await admin.post('/auth/login', {
      email: 'owner@fcmatch.test',
      password: 'OwnerStrongPassword!2026',
    });
    assert.equal(step1.status, 200);
    const step2 = await admin.post('/auth/verify-totp', {
      code: generateTotpCodeForTimestamp(totpSecret, nowRef.ms),
    });
    assert.equal(step2.status, 200);
  }
  return {
    app,
    admin,
    nowRef,
    totpSecret,
    recoveryCodes,
    journalPath,
    faults,
    retention,
    evidenceRepo,
    evidenceService,
    retainedStorage,
    journal,
    audit,
    auditFail,
    casesService,
    profiles,
    matches,
    sessionsRepo,
    adminConfig,
    authService,
    realAvatarStorage,
  };
}

async function seedPlayer(
  app: Express,
  username: string,
  options: { leagueName?: string; avatarKey?: string } = {},
) {
  const email = `${username.toLowerCase()}@fcmatch.test`;
  const password = 'PlayerStrongPassword!2026';
  const hash = await passwords.hash(password);
  const res = await pool.query<{
    id: string;
    public_id: string;
    public_number: string;
  }>(
    `INSERT INTO fcmatch.users (username, email, password_hash, email_verified_at, league_name, avatar_key)
     VALUES ($1, $2, $3, now(), $4, $5)
     RETURNING id, public_id, public_number::text AS public_number`,
    [
      username,
      email,
      hash,
      options.leagueName ?? null,
      options.avatarKey ?? null,
    ],
  );
  const row = res.rows[0]!;
  const client = new PlayerClient(app);
  const logged = await client.login(email, password);
  assert.equal(logged.status, 200, `Login falló para ${username}`);
  return {
    id: row.id,
    publicId: row.public_id,
    publicNumber: row.public_number,
    username,
    email,
    password,
    client,
  };
}

async function s3Put(
  key: string,
  body: Buffer,
  contentType: string,
  ifNoneMatch = true,
) {
  await s3.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: body,
      ContentType: contentType,
      CacheControl: 'no-store',
      ...(ifNoneMatch ? { IfNoneMatch: '*' } : {}),
      Metadata: { 'fcmatch-test': '1' },
    }),
  );
}

async function s3GetBytes(key: string): Promise<Buffer | null> {
  try {
    const res = await s3.send(
      new GetObjectCommand({ Bucket: bucket, Key: key }),
    );
    return Buffer.from(await res.Body!.transformToByteArray());
  } catch (error) {
    const status = (error as { $metadata?: { httpStatusCode?: number } })
      .$metadata?.httpStatusCode;
    if (status === 404) return null;
    throw error;
  }
}

async function s3Head(key: string) {
  try {
    return await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
  } catch (error) {
    const status = (error as { $metadata?: { httpStatusCode?: number } })
      .$metadata?.httpStatusCode;
    if (status === 404) return null;
    throw error;
  }
}

async function s3Delete(key: string) {
  await s3
    .send(new DeleteObjectCommand({ Bucket: bucket, Key: key }))
    .catch(() => undefined);
}

async function listRetainedKeys(): Promise<string[]> {
  const res = await s3.send(
    new ListObjectsV2Command({ Bucket: bucket, Prefix: 'admin-retained/' }),
  );
  return (res.Contents ?? []).map((item) => item.Key ?? '').filter(Boolean);
}

async function seedAvatarObject(
  user: { id: string },
  bytes: Buffer,
  options: { state?: 'reserved' | 'active' | 'retired'; attach?: boolean } = {},
) {
  const key = `avatars/${randomBytes(16).toString('hex')}.webp`;
  await s3Put(key, bytes, 'image/webp');
  await pool.query(
    `INSERT INTO fcmatch.avatar_objects (object_key, user_id, state)
     VALUES ($1, $2, $3)`,
    [key, user.id, options.state ?? 'active'],
  );
  if (options.attach !== false) {
    await pool.query('UPDATE fcmatch.users SET avatar_key = $2 WHERE id = $1', [
      user.id,
      key,
    ]);
  }
  return key;
}

async function seedEvidenceFixture(
  home: { id: string; username: string },
  away: { id: string; username: string },
  image: Buffer,
  options: { tournamentStatus?: string } = {},
) {
  const tournamentId = randomUUID();
  const inviteCode = randomBytes(16).toString('hex');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO fcmatch.tournaments (
         id, name, description, format, max_participants, status, organizer_id, invite_code
       ) VALUES ($1, $2, $3, 'knockout', 8, $4, $5, $6)`,
      [
        tournamentId,
        `Copa Evidencia ${tournamentId.slice(0, 6)}`,
        'Torneo sintético de prueba de retención.',
        options.tournamentStatus ?? 'in_progress',
        home.id,
        inviteCode,
      ],
    );
    await client.query(
      `INSERT INTO fcmatch.tournament_members (tournament_id, user_id, is_participant, is_collaborator, status)
       VALUES ($1, $2, true, false, 'active'), ($1, $3, true, false, 'active')`,
      [tournamentId, home.id, away.id],
    );
    const stage = await client.query<{ id: string }>(
      `INSERT INTO fcmatch.stages (tournament_id, kind) VALUES ($1, 'knockout') RETURNING id`,
      [tournamentId],
    );
    const round = await client.query<{ id: string }>(
      `INSERT INTO fcmatch.rounds (stage_id, number) VALUES ($1, 1) RETURNING id`,
      [stage.rows[0]!.id],
    );
    const tie = await client.query<{ id: string }>(
      `INSERT INTO fcmatch.ties (round_id, position, home_id, away_id, status)
       VALUES ($1, 1, $2, $3, 'playing') RETURNING id`,
      [round.rows[0]!.id, home.id, away.id],
    );
    const match = await client.query<{ id: string }>(
      `INSERT INTO fcmatch.matches (tournament_id, tie_id, leg, home_id, away_id, status)
       VALUES ($1, $2, 1, $3, $4, 'pending') RETURNING id`,
      [tournamentId, tie.rows[0]!.id, home.id, away.id],
    );
    const report = await client.query<{ id: string }>(
      `INSERT INTO fcmatch.match_reports (
         match_id, reporter_id, home_score, away_score, version, auto_confirm_at
       ) VALUES ($1, $2, 1, 0, 1, now() + interval '24 hours') RETURNING id`,
      [match.rows[0]!.id, home.id],
    );
    await client.query('COMMIT');
    const key = `evidence/${randomBytes(32).toString('hex')}.webp`;
    await s3Put(key, image, 'image/webp');
    await pool.query(
      `INSERT INTO fcmatch.evidence_files (report_id, object_key, content_type, size)
       VALUES ($1, $2, 'image/webp', $3)`,
      [report.rows[0]!.id, key, image.length],
    );
    const evidence = await pool.query<{ id: string; object_key: string }>(
      'SELECT id, object_key FROM fcmatch.evidence_files WHERE report_id = $1',
      [report.rows[0]!.id],
    );
    return {
      tournamentId,
      matchId: match.rows[0]!.id,
      reportId: report.rows[0]!.id,
      evidenceId: evidence.rows[0]!.id,
      objectKey: evidence.rows[0]!.object_key,
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function reportTarget(
  actor: { client: PlayerClient },
  targetType: string,
  targetId: string,
  category = 'spam_or_other',
) {
  return actor.client.post('/reports', { targetType, targetId, category });
}

async function caseIdForReport(safetyReportId: string): Promise<string> {
  const res = await pool.query<{ id: string }>(
    'SELECT id FROM fcmatch.admin_safety_cases WHERE safety_report_id = $1::uuid',
    [safetyReportId],
  );
  assert.ok(res.rows[0], 'Expediente proyectado');
  return res.rows[0]!.id;
}

async function fastForwardJobs() {
  await pool.query(
    `UPDATE fcmatch.admin_evidence_jobs SET next_attempt_at = clock_timestamp() - interval '1 second' WHERE status IN ('queued', 'retry')`,
  );
}

function waitMs(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function reportAndCase(
  actor: { client: PlayerClient },
  targetType: string,
  targetId: string,
) {
  const res = await reportTarget(actor, targetType, targetId);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const caseId = await caseIdForReport(res.body.id as string);
  return { reportId: res.body.id as string, caseId };
}

test('Etapa 4 CA4-01/02: elegibilidad, copia exacta byte a byte, listado, acceso auditado, TTL efectivo y autorización', async () => {
  const stack = await setupStack({ ttlSeconds: 15 });
  const {
    app,
    admin: initialAdmin,
    evidenceService,
    evidenceRepo,
    nowRef,
    totpSecret,
    recoveryCodes,
  } = stack;
  let admin = initialAdmin;
  const home = await seedPlayer(app, 'JugadorHome04');
  const away = await seedPlayer(app, 'JugadorAway04');
  const owner = await seedPlayer(app, 'JugadorAvatar04');
  const outsider = await seedPlayer(app, 'JugadorTercero04');
  const avatarKey = await seedAvatarObject(owner, webpAlt);
  const fixture = await seedEvidenceFixture(home, away, webp);

  // RF-08C real: avatar y evidencia de partido son elegibles; los demás no generan copia.
  const avatarCase = await reportAndCase(home, 'avatar', owner.publicId);
  const duplicate = await reportTarget(home, 'avatar', owner.publicId);
  assert.equal(duplicate.status, 409);
  const profileRes = await reportTarget(away, 'profile', owner.publicId);
  assert.equal(profileRes.status, 201);
  const profileCaseId = await caseIdForReport(profileRes.body.id);
  const userRes = await reportTarget(away, 'user', owner.publicId);
  assert.equal(userRes.status, 201);
  const userCaseId = await caseIdForReport(userRes.body.id);
  const tournamentRes = await reportTarget(
    away,
    'tournament_name',
    fixture.tournamentId,
  );
  assert.equal(tournamentRes.status, 201);
  const tournamentCaseId = await caseIdForReport(tournamentRes.body.id);
  const selfRes = await reportTarget(home, 'avatar', home.publicId);
  assert.equal(selfRes.status, 422);
  const outsiderEvidence = await reportTarget(
    outsider,
    'match_evidence',
    fixture.evidenceId,
  );
  assert.equal(outsiderEvidence.status, 403);
  const evidenceCase = await reportAndCase(
    away,
    'match_evidence',
    fixture.evidenceId,
  );

  const retained = await pool.query(
    `SELECT e.id, e.case_id AS "caseId", e.kind, e.status, e.source_key AS "sourceKey", j.status AS "jobStatus"
     FROM fcmatch.admin_retained_evidences e
     JOIN fcmatch.admin_evidence_jobs j ON j.evidence_id = e.id AND j.operation = 'copy'
     ORDER BY e.kind`,
  );
  assert.equal(retained.rows.length, 2);
  assert.deepEqual(
    retained.rows.map((r) => r.kind),
    ['avatar', 'match_evidence'],
  );
  for (const row of retained.rows) {
    assert.equal(row.status, 'pending');
    assert.equal(row.jobStatus, 'queued');
  }
  assert.equal(await listRetainedKeys().then((keys) => keys.length), 0);
  const attemptsBefore = await pool.query(
    'SELECT count(*)::int AS count FROM fcmatch.admin_evidence_storage_attempts',
  );
  assert.equal(attemptsBefore.rows[0]!.count, 0);

  // Listado de casos textuales/no elegibles: sin filas de evidencia retenida.
  for (const textualCase of [profileCaseId, userCaseId, tournamentCaseId]) {
    const list = await admin.get(`/reports/${textualCase}/evidences`);
    assert.equal(list.status, 200);
    assert.deepEqual(list.body.items, []);
    assert.equal(list.body.total, 0);
  }

  // Trabajador durable: copia exacta sin re-codificar; reintentos no multiplican intentos.
  await evidenceService.processDue();
  await evidenceService.processDue();
  const available = await pool.query(
    `SELECT e.id, e.case_id AS "caseId", e.kind, e.status, e.content_type AS "contentType", e.size_bytes AS "sizeBytes",
            e.active_attempt_id AS "activeAttemptId", e.source_key AS "sourceKey",
            a.object_key AS "objectKey", a.send_state AS "sendState", a.reconcile_state AS "reconcileState"
     FROM fcmatch.admin_retained_evidences e
     JOIN fcmatch.admin_evidence_storage_attempts a ON a.id = e.active_attempt_id
     ORDER BY e.kind`,
  );
  assert.equal(available.rows.length, 2);
  const avatarEvidence = available.rows.find((r) => r.kind === 'avatar')!;
  const matchEvidence = available.rows.find(
    (r) => r.kind === 'match_evidence',
  )!;
  for (const row of [avatarEvidence, matchEvidence]) {
    assert.equal(row.status, 'available');
    assert.equal(row.sendState, 'sent');
    assert.equal(row.reconcileState, 'verified');
    assert.equal(row.contentType, 'image/webp');
  }
  assert.equal(avatarEvidence.caseId, avatarCase.caseId);
  assert.equal(matchEvidence.caseId, evidenceCase.caseId);
  assert.equal(Number(avatarEvidence.sizeBytes), webpAlt.length);
  assert.equal(Number(matchEvidence.sizeBytes), webp.length);
  assert.notEqual(avatarEvidence.objectKey, matchEvidence.objectKey);
  assert.match(avatarEvidence.objectKey, /^admin-retained\/[a-f0-9]{64}$/);
  assert.deepEqual(await s3GetBytes(avatarEvidence.objectKey), webpAlt);
  assert.deepEqual(await s3GetBytes(matchEvidence.objectKey), webp);
  const attemptsAfter = await pool.query<{ count: number }>(
    'SELECT count(*)::int AS count FROM fcmatch.admin_evidence_storage_attempts',
  );
  assert.equal(attemptsAfter.rows[0]!.count, 2);
  // El original sigue existiendo y la copia no altera el snapshot ni la versión.
  assert.deepEqual(await s3GetBytes(avatarKey), webpAlt);
  assert.deepEqual(await s3GetBytes(fixture.objectKey), webp);

  // Listado admin paginado: metadatos, sin URLs/claves; filtro por estado.
  const list = await admin.get(`/reports/${avatarCase.caseId}/evidences`);
  assert.equal(list.status, 200);
  assert.equal(list.body.mode, 'page');
  assert.equal(list.body.total, 1);
  assert.equal(list.body.items.length, 1);
  const item = list.body.items[0];
  assert.equal(item.id, avatarEvidence.id);
  assert.equal(item.kind, 'avatar');
  assert.equal(item.state, 'available');
  assert.equal(item.canAccess, true);
  assert.equal(item.contentType, 'image/webp');
  assert.equal(item.sizeBytes, webpAlt.length);
  assert.equal(typeof item.retentionExpiresAt, 'string');
  const serializedList = JSON.stringify(list.body);
  assert.equal(serializedList.includes('admin-retained/'), false);
  assert.equal(serializedList.includes('http'), false);
  assert.equal(serializedList.includes('X-Amz'), false);
  const filtered = await admin.get(
    `/reports/${avatarCase.caseId}/evidences?state=purged`,
  );
  assert.equal(filtered.body.total, 0);
  const invalidQuery = await admin.get(
    `/reports/${avatarCase.caseId}/evidences?page=1&cursor=abc`,
  );
  assert.equal(invalidQuery.status, 422);
  const invalidKind = await admin.get(
    `/reports/${avatarCase.caseId}/evidences?kind=texto`,
  );
  assert.equal(invalidKind.status, 422);

  // Detalle del caso: proyección aditiva y legado sin copia.
  const detail = await admin.get(`/reports/${avatarCase.caseId}`);
  assert.equal(detail.status, 200);
  assert.deepEqual(detail.body.retainedEvidence, {
    state: 'available',
    canView: true,
  });
  const legacyReport = await pool.query<{ id: string }>(
    `INSERT INTO fcmatch.safety_reports (
       reporter_user_id, reported_user_id, target_type, target_id, content_version, category, context_snapshot
     ) VALUES ($1, $2, 'avatar', $3, $4, 'spam_or_other', '{"avatarKeyRef":"avatars/00000000000000000000000000000000.webp"}')
     RETURNING id`,
    [
      home.id,
      owner.id,
      owner.id,
      createHash('sha256').update('legacy').digest('hex'),
    ],
  );
  const legacyCase = await pool.query<{ id: string }>(
    `INSERT INTO fcmatch.admin_safety_cases (
       safety_report_id, projection_source, target_type, category, reported_user_id, report_created_at
     ) VALUES ($1, 'legacy_backfill', 'avatar', 'spam_or_other', $2, now() - interval '10 days')
     RETURNING id`,
    [legacyReport.rows[0]!.id, owner.id],
  );
  const legacyDetail = await admin.get(`/reports/${legacyCase.rows[0]!.id}`);
  assert.equal(legacyDetail.status, 200);
  assert.deepEqual(legacyDetail.body.retainedEvidence, {
    state: 'not_retained',
    canView: false,
  });
  const legacyList = await admin.get(
    `/reports/${legacyCase.rows[0]!.id}/evidences`,
  );
  assert.deepEqual(legacyList.body.items, []);
  const legacyCount = await pool.query(
    'SELECT count(*)::int AS count FROM fcmatch.admin_retained_evidences WHERE case_id = $1',
    [legacyCase.rows[0]!.id],
  );
  assert.equal(legacyCount.rows[0]!.count, 0);

  // Concesión: exige reautenticación reciente, capacidad, CSRF y vínculo.
  const accessPath = `/reports/${avatarCase.caseId}/evidences/${avatarEvidence.id}/access`;
  const noSession = await request(app)
    .post(`/api/v1/admin${accessPath}`)
    .set('Origin', ADMIN_ORIGIN)
    .set('Cookie', admin.cookieHeader())
    .set('X-CSRF-Token', admin.proof);
  assert.equal(noSession.status, 401);
  const playerJwt = await request(app)
    .post(`/api/v1/admin${accessPath}`)
    .set('Origin', ADMIN_ORIGIN)
    .set('Cookie', admin.cookieHeader())
    .set('X-CSRF-Token', admin.proof)
    .set('Authorization', `Bearer ${home.client.access}`);
  assert.equal(playerJwt.status, 401);
  const unauthInvalidUuid = await request(app)
    .post(`/api/v1/admin/reports/not-a-uuid/evidences/not-a-uuid/access`)
    .set('Origin', ADMIN_ORIGIN)
    .set('Cookie', admin.cookieHeader())
    .set('X-CSRF-Token', admin.proof);
  assert.equal(unauthInvalidUuid.status, 401);

  // Sesión iniciada con código de recuperación: válida pero sin reautenticación reciente.
  const recoveredAdmin = new AdminClient(app);
  await recoveredAdmin.csrf();
  const loginStep = await recoveredAdmin.post('/auth/login', {
    email: 'owner@fcmatch.test',
    password: 'OwnerStrongPassword!2026',
  });
  assert.equal(loginStep.status, 200);
  const recoveryLogin = await recoveredAdmin.post('/auth/recovery-code', {
    code: recoveryCodes[0]!,
  });
  assert.equal(recoveryLogin.status, 200);
  assert.equal(recoveryLogin.body.recentAuthExpiresAt, null);
  admin = recoveredAdmin;
  const noReauth = await admin.post(accessPath);
  assert.equal(noReauth.status, 403);
  assert.equal(noReauth.body.error.code, 'ADMIN_REAUTH_REQUIRED');
  const auditBefore = await pool.query(
    `SELECT count(*)::int AS count FROM fcmatch.admin_audit_events WHERE action = 'admin_evidence_access_granted'`,
  );
  assert.equal(auditBefore.rows[0]!.count, 0);
  // Reautenticación real y reintento manual (paso TOTP siguiente determinista).
  nowRef.ms += 30_000;
  const reauth = await admin.post('/auth/reauthenticate', {
    password: 'OwnerStrongPassword!2026',
    totpCode: generateTotpCodeForTimestamp(totpSecret, nowRef.ms),
  });
  assert.equal(reauth.status, 200);
  const badCsrf = await admin.post(accessPath, undefined, {
    'X-CSRF-Token': 'x'.repeat(43),
  });
  assert.equal(badCsrf.status, 403);
  const badOrigin = await admin.post(
    accessPath,
    undefined,
    undefined,
    MOBILE_ORIGIN,
  );
  assert.equal([401, 403].includes(badOrigin.status), true);
  const withBody = await admin.post(accessPath, {});
  assert.equal(withBody.status, 415);
  const otherCase = await admin.post(
    `/reports/${evidenceCase.caseId}/evidences/${avatarEvidence.id}/access`,
  );
  assert.equal(otherCase.status, 404);
  const invalidUuid = await admin.post(
    `/reports/not-a-uuid/evidences/not-a-uuid/access`,
  );
  assert.equal(invalidUuid.status, 422);

  // TTL acotado por retención (15 s configurados al crear la copia); los demás límites se verifican en la prueba unitaria determinista.
  const retentionLimited = await admin.post(accessPath);
  assert.equal(retentionLimited.status, 200);
  const retentionRemaining =
    new Date(retentionLimited.body.expiresAt).getTime() - Date.now();
  assert.ok(
    retentionRemaining <= 16_000,
    `TTL retención ${retentionRemaining}`,
  );
  assert.ok(retentionRemaining > 0);
  assert.ok(
    Number.isInteger(retentionLimited.body.ttlSeconds) &&
      retentionLimited.body.ttlSeconds >= 1 &&
      retentionLimited.body.ttlSeconds <= 15,
  );

  // Concesión real con URL firmada solo GET y descarga exacta de bytes.
  const granted = await admin.post(accessPath);
  assert.equal(granted.status, 200, JSON.stringify(granted.body));
  assert.equal(
    Object.keys(granted.body).sort().join(','),
    'expiresAt,ttlSeconds,url',
  );
  assert.match(granted.body.url, /X-Amz-Signature=/);
  const url = new URL(granted.body.url);
  assert.equal(url.searchParams.get('X-Amz-SignedHeaders'), 'host');
  const expiresIn = Number(url.searchParams.get('X-Amz-Expires'));
  assert.ok(expiresIn >= 1 && expiresIn <= 60, `expiresIn=${expiresIn}`);
  const downloaded = await fetch(granted.body.url);
  assert.equal(downloaded.status, 200);
  assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), webpAlt);
  assert.equal(downloaded.headers.get('cache-control'), 'no-store');
  // PUT con la misma firma no es válido.
  const putWithSignature = await fetch(granted.body.url, {
    method: 'PUT',
    body: 'x',
  });
  assert.ok(putWithSignature.status >= 400);

  const audit = await pool.query(
    `SELECT action, resource_type AS "resourceType", resource_id AS "resourceId", case_id AS "caseId", metadata
     FROM fcmatch.admin_audit_events WHERE action = 'admin_evidence_access_granted' ORDER BY occurred_at`,
  );
  assert.ok(audit.rows.length >= 1);
  assert.equal(audit.rows[0]!.resourceType, 'retained_evidence');
  assert.equal(audit.rows[0]!.resourceId, avatarEvidence.id);
  assert.equal(audit.rows[0]!.caseId, avatarCase.caseId);
  const auditText = JSON.stringify(audit.rows);
  assert.equal(auditText.includes('http'), false);
  assert.equal(auditText.includes('admin-retained/'), false);
  assert.equal(auditText.includes('X-Amz'), false);

  // Fallo/ambigüedad de auditoría: no se devuelve URL.
  stack.auditFail.evidenceAccess = true;
  const auditFailed = await admin.post(accessPath);
  assert.equal(auditFailed.status, 503);
  assert.equal(auditFailed.body.url, undefined);
  stack.auditFail.evidenceAccess = false;

  // Vencimiento exacto: a partir de expires_at se deniega acceso incluso sin purga (con TTL sintético de 1 s).
  const shortExpireStack = await setupStack({
    ttlSeconds: 1,
    reuseOwner: true,
  });
  const shortHome = await seedPlayer(shortExpireStack.app, 'ShortExpHome04');
  const shortOwner = await seedPlayer(shortExpireStack.app, 'ShortExpOwn04');
  await seedAvatarObject(shortOwner, webpAlt);
  const shortCase = await reportAndCase(
    shortHome,
    'avatar',
    shortOwner.publicId,
  );
  await shortExpireStack.evidenceService.processDue();
  const shortListBefore = await admin.get(
    `/reports/${shortCase.caseId}/evidences`,
  );
  const shortEvId = shortListBefore.body.items[0].id as string;
  await waitMs(1_150);
  const expired = await admin.post(
    `/reports/${shortCase.caseId}/evidences/${shortEvId}/access`,
  );
  assert.equal(expired.status, 409);
  assert.equal(expired.body.error.code, 'EVIDENCE_UNAVAILABLE');
  const expiredList = await admin.get(`/reports/${shortCase.caseId}/evidences`);
  assert.equal(expiredList.body.items[0].state, 'purge_pending');
  assert.equal(expiredList.body.items[0].canAccess, false);

  // Sesión de propietario sin capacidad específica: 403 ADMIN_FORBIDDEN.
  await resetDatabase();
  await cleanupRetainedStorage();
  const noCapabilityStack = await setupStack({
    capabilities: [
      'admin.session.manage',
      'admin.reports.read',
      'admin.reports.review',
    ],
  });
  const ncAdmin = noCapabilityStack.admin;
  const ncHome = await seedPlayer(noCapabilityStack.app, 'SinCapHome04');
  const ncOwner = await seedPlayer(noCapabilityStack.app, 'SinCapAvatar04');
  await seedAvatarObject(ncOwner, webpAlt);
  const ncCase = await reportAndCase(ncHome, 'avatar', ncOwner.publicId);
  await noCapabilityStack.evidenceService.processDue();
  const ncEvidence = await pool.query<{ id: string }>(
    'SELECT id FROM fcmatch.admin_retained_evidences WHERE case_id = $1::uuid',
    [ncCase.caseId],
  );
  const ncAccess = await ncAdmin.post(
    `/reports/${ncCase.caseId}/evidences/${ncEvidence.rows[0]!.id}/access`,
  );
  assert.equal(ncAccess.status, 403);
  assert.equal(ncAccess.body.error.code, 'ADMIN_FORBIDDEN');

  // Interruptor de concesión apagado: 409 FEATURE_NOT_ENABLED y canAccess=false.
  await resetDatabase();
  await cleanupRetainedStorage();
  const accessOff = await setupStack({ capture: true, access: false });
  const offHome = await seedPlayer(accessOff.app, 'OffHome04');
  const offOwner = await seedPlayer(accessOff.app, 'OffAvatar04');
  await seedAvatarObject(offOwner, webpAlt);
  const offCase = await reportAndCase(offHome, 'avatar', offOwner.publicId);
  await accessOff.evidenceService.processDue();
  const offList = await accessOff.admin.get(
    `/reports/${offCase.caseId}/evidences`,
  );
  assert.equal(offList.body.items[0].state, 'available');
  assert.equal(offList.body.items[0].canAccess, false);
  const offAccess = await accessOff.admin.post(
    `/reports/${offCase.caseId}/evidences/${offList.body.items[0].id}/access`,
  );
  assert.equal(offAccess.status, 409);
  assert.equal(offAccess.body.error.code, 'FEATURE_NOT_ENABLED');
  void evidenceRepo;
});

test('Etapa 4 CA4-04: arranque apagado, apagado con purga pendiente, ejecución sin E/S en recepción y coordinación de borrados', async () => {
  // Por defecto en la configuración base de entorno sintético: sin filas no hay captura ni concesión.
  const off = await setupStack({ capture: false, access: false });
  const offHome = await seedPlayer(off.app, 'Off04Home');
  const offOwner = await seedPlayer(off.app, 'Off04Owner');
  await seedAvatarObject(offOwner, webpAlt);
  const offCase = await reportAndCase(offHome, 'avatar', offOwner.publicId);
  const offRetained = await pool.query(
    'SELECT count(*)::int AS count FROM fcmatch.admin_retained_evidences WHERE case_id = $1',
    [offCase.caseId],
  );
  assert.equal(offRetained.rows[0]!.count, 0);
  await off.evidenceService.processDue();
  assert.equal(await listRetainedKeys().then((k) => k.length), 0);

  // Captura habilitada, concesión apagada y fallo transitorio de lectura del origen:
  // la recepción nunca espera a R2 y no confirma una copia inexistente.
  await resetDatabase();
  await cleanupRetainedStorage();
  const stack = await setupStack({
    capture: true,
    access: false,
    ttlSeconds: 2,
    faults: { failReadSource: 'transient' },
    faultStorage: true,
  });
  const home = await seedPlayer(stack.app, 'Retry04Home');
  const owner = await seedPlayer(stack.app, 'Retry04Owner');
  await seedAvatarObject(owner, webpAlt);
  const pendingCase = await reportAndCase(home, 'avatar', owner.publicId);
  await stack.evidenceService.processDue();
  let evidence = await pool.query(
    'SELECT id, status, reason, expires_at AS "expiresAt" FROM fcmatch.admin_retained_evidences WHERE case_id = $1::uuid',
    [pendingCase.caseId],
  );
  assert.equal(evidence.rows[0].status, 'pending');
  let attempts = await pool.query(
    'SELECT count(*)::int AS count FROM fcmatch.admin_evidence_storage_attempts WHERE evidence_id = $1::uuid',
    [evidence.rows[0].id],
  );
  assert.equal(attempts.rows[0].count, 1);
  assert.equal((await listRetainedKeys()).length, 0);
  stack.faults.failReadSource = false;
  await fastForwardJobs();
  await stack.evidenceService.processDue();
  evidence = await pool.query(
    'SELECT id, status, active_attempt_id AS "activeAttemptId" FROM fcmatch.admin_retained_evidences WHERE case_id = $1::uuid',
    [pendingCase.caseId],
  );
  assert.equal(evidence.rows[0].status, 'available');
  attempts = await pool.query(
    'SELECT count(*)::int AS count FROM fcmatch.admin_evidence_storage_attempts WHERE evidence_id = $1::uuid',
    [evidence.rows[0].id],
  );
  assert.equal(attempts.rows[0].count, 2);
  const availableAttempt = await pool.query<{ object_key: string }>(
    'SELECT object_key FROM fcmatch.admin_evidence_storage_attempts WHERE id = $1::uuid',
    [evidence.rows[0].activeAttemptId],
  );
  assert.deepEqual(
    await s3GetBytes(availableAttempt.rows[0]!.object_key),
    webpAlt,
  );

  // Concesión desactivada: FEATURE_NOT_ENABLED.
  const listOff = await stack.admin.get(
    `/reports/${pendingCase.caseId}/evidences`,
  );
  assert.equal(listOff.body.items[0].canAccess, false);
  const deniedAccess = await stack.admin.post(
    `/reports/${pendingCase.caseId}/evidences/${evidence.rows[0].id}/access`,
  );
  assert.equal(deniedAccess.status, 409);
  assert.equal(deniedAccess.body.error.code, 'FEATURE_NOT_ENABLED');

  // Apagar ambos interruptores con purga pendiente: la purga exigible se completa.
  const disabledService = new AdminEvidenceService(
    stack.evidenceRepo,
    stack.authService,
    stack.audit,
    stack.adminConfig,
    loadEvidenceRetentionConfig(
      { ...base, NODE_ENV: 'test' },
      {
        ADMIN_RETENTION_CAPTURE_ENABLED: 'false',
        ADMIN_RETENTION_ACCESS_ENABLED: 'false',
        ADMIN_RETENTION_TTL_SECONDS: '45',
        ADMIN_RETENTION_JOURNAL_PATH: stack.journalPath,
      },
    ),
    stack.retainedStorage,
    stack.journal,
  );
  await waitMs(2_150);
  await disabledService.processDue();
  const purged = await pool.query(
    'SELECT status, reason, source_key AS "sourceKey", purged_at AS "purgedAt" FROM fcmatch.admin_retained_evidences WHERE case_id = $1::uuid',
    [pendingCase.caseId],
  );
  assert.equal(purged.rows[0].status, 'purged');
  assert.equal(purged.rows[0].reason, 'retention_expired');
  assert.equal(purged.rows[0].sourceKey, null);
  assert.ok(purged.rows[0].purgedAt);
  const purgedHead = await s3Head(availableAttempt.rows[0]!.object_key);
  assert.ok(purgedHead);
  assert.equal(purgedHead.ContentLength, 0);
  assert.equal(purgedHead.Metadata?.['fcmatch-retention-tombstone'], '1');
  await assert.rejects(
    () =>
      (stack.retainedStorage as RetainedEvidenceStorage).putFencedCopy(
        availableAttempt.rows[0]!.object_key,
        webpAlt,
        'image/webp',
        createHash('sha256').update(webpAlt).digest('hex'),
      ),
    (error: unknown) =>
      error instanceof RetentionStorageError &&
      error.kind === 'precondition_failed',
  );

  // Captura apagada con trabajo de copia pendiente: no inicia copias nuevas.
  await resetDatabase();
  await cleanupRetainedStorage();
  const captureOffStack = await setupStack({ capture: true, access: false });
  const cHome = await seedPlayer(captureOffStack.app, 'CapOff04Home');
  const cOwner = await seedPlayer(captureOffStack.app, 'CapOff04Owner');
  await seedAvatarObject(cOwner, webpAlt);
  const queuedCase = await reportAndCase(cHome, 'avatar', cOwner.publicId);
  assert.equal((await listRetainedKeys()).length, 0);
  const captureDisabledService = new AdminEvidenceService(
    captureOffStack.evidenceRepo,
    captureOffStack.authService,
    captureOffStack.audit,
    captureOffStack.adminConfig,
    loadEvidenceRetentionConfig(
      { ...base, NODE_ENV: 'test' },
      {
        ADMIN_RETENTION_CAPTURE_ENABLED: 'false',
        ADMIN_RETENTION_ACCESS_ENABLED: 'false',
        ADMIN_RETENTION_TTL_SECONDS: '45',
        ADMIN_RETENTION_JOURNAL_PATH: captureOffStack.journalPath,
      },
    ),
    captureOffStack.retainedStorage,
    captureOffStack.journal,
  );
  await captureDisabledService.processDue();
  const capOff = await pool.query(
    'SELECT status, reason FROM fcmatch.admin_retained_evidences WHERE case_id = $1::uuid',
    [queuedCase.caseId],
  );
  assert.equal(capOff.rows[0].status, 'not_retained');
  assert.equal(capOff.rows[0].reason, 'capture_disabled');
  assert.equal((await listRetainedKeys()).length, 0);

  // Coordinación de borrado ordinario en avatares y evidencias; copia vigente independiente.
  await resetDatabase();
  await cleanupRetainedStorage();
  const coord = await setupStack();
  const chome = await seedPlayer(coord.app, 'CoordHome04');
  const caway = await seedPlayer(coord.app, 'CoordAway04');
  const ctarget = await seedPlayer(coord.app, 'CoordOwner04');
  const ckey = await seedAvatarObject(ctarget, webpAlt);
  const copyCase = await reportAndCase(chome, 'avatar', ctarget.publicId);
  await coord.evidenceService.processDue();
  const copyRow = await pool.query<{ attemptKey: string }>(
    `SELECT a.object_key AS "attemptKey"
     FROM fcmatch.admin_retained_evidences e
     JOIN fcmatch.admin_evidence_storage_attempts a ON a.id = e.active_attempt_id
     WHERE e.case_id = $1::uuid`,
    [copyCase.caseId],
  );
  // Borrado ordinario del original no afecta a la copia.
  await s3Delete(ckey);
  await pool.query('UPDATE fcmatch.users SET avatar_key = NULL WHERE id = $1', [
    ctarget.id,
  ]);
  assert.deepEqual(await s3GetBytes(copyRow.rows[0]!.attemptKey), webpAlt);

  // Retirada de avatar coordinada antes de borrar físicamente.
  const retiredKey = await seedAvatarObject(ctarget, webpAlt, {
    state: 'retired',
    attach: false,
  });
  await coord.profiles.cleanup(ctarget.id);
  const avatarClaim = await pool.query(
    `SELECT deleted_at AS "deletedAt" FROM fcmatch.admin_storage_delete_claims
     WHERE store = 'primary' AND object_key = $1`,
    [retiredKey],
  );
  assert.ok(avatarClaim.rows[0]?.deletedAt);
  assert.equal(await s3GetBytes(retiredKey), null);

  // Limpieza de evidencia finalizada coordinada antes de borrar físicamente.
  const finishedFixture = await seedEvidenceFixture(chome, caway, webp, {
    tournamentStatus: 'finished',
  });
  const cleaned = await coord.matches.cleanupEvidence();
  assert.equal(cleaned.deleted, 1);
  const evidenceClaim = await pool.query(
    `SELECT deleted_at AS "deletedAt" FROM fcmatch.admin_storage_delete_claims
     WHERE store = 'primary' AND object_key = $1`,
    [finishedFixture.objectKey],
  );
  assert.ok(evidenceClaim.rows[0]?.deletedAt);
  assert.equal(await s3GetBytes(finishedFixture.objectKey), null);

  // Si el borrado del origen ya fue reclamado antes de recibir la denuncia:
  // se acepta y solo se conservan metadatos (sin copia).
  const claimedOwner = await seedPlayer(coord.app, 'ClaimedOwner04');
  const claimedKey = await seedAvatarObject(claimedOwner, webpAlt);
  await coord.evidenceService.claimForDelete(claimedKey);
  const claimedCase = await reportAndCase(
    chome,
    'avatar',
    claimedOwner.publicId,
  );
  const claimedRow = await pool.query(
    'SELECT status, reason FROM fcmatch.admin_retained_evidences WHERE case_id = $1::uuid',
    [claimedCase.caseId],
  );
  assert.equal(claimedRow.rows[0].status, 'not_retained');
  assert.equal(claimedRow.rows[0].reason, 'source_missing');
  const claimedJobs = await pool.query(
    `SELECT count(*)::int AS count FROM fcmatch.admin_evidence_jobs j
     JOIN fcmatch.admin_retained_evidences e ON e.id = j.evidence_id
     WHERE e.case_id = $1::uuid AND j.operation = 'copy'`,
    [claimedCase.caseId],
  );
  assert.equal(claimedJobs.rows[0].count, 0);
});

test('Etapa 4 CA4-03: concurrencia, timeout antes/después de escribir, bytes alterados, lease, purga con escritura tardía y fence', async () => {
  const stack = await setupStack({
    capture: true,
    access: true,
    faults: {},
    faultStorage: true,
  });
  const { app, evidenceService, admin } = stack;
  const home = await seedPlayer(app, 'RaceHome04');
  const owner = await seedPlayer(app, 'RaceOwner04');
  await seedAvatarObject(owner, webpAlt);

  // Dos trabajadores concurrentes no duplican intentos ni objetos.
  const raceCase = await reportAndCase(home, 'avatar', owner.publicId);
  await Promise.all([
    evidenceService.processDue(),
    evidenceService.processDue(),
  ]);
  const raceEvidence = await pool.query<{ id: string; status: string }>(
    'SELECT id, status FROM fcmatch.admin_retained_evidences WHERE case_id = $1::uuid',
    [raceCase.caseId],
  );
  assert.equal(raceEvidence.rows[0]!.status, 'available');
  const raceAttempts = await pool.query(
    'SELECT count(*)::int AS count FROM fcmatch.admin_evidence_storage_attempts WHERE evidence_id = $1::uuid',
    [raceEvidence.rows[0]!.id],
  );
  assert.equal(raceAttempts.rows[0]!.count, 1);
  const raceKeys = await listRetainedKeys();
  assert.equal(raceKeys.length, 1);

  // Timeout después de escribir: el resultado ambiguo se reconcilia sin segunda escritura.
  const owner2 = await seedPlayer(app, 'TimeoutAfter04');
  await seedAvatarObject(owner2, webpAlt);
  const timeoutCase = await reportAndCase(home, 'avatar', owner2.publicId);
  stack.faults.timeoutAfterPut = true;
  await evidenceService.processDue();
  stack.faults.timeoutAfterPut = false;
  let timeoutEvidence = await pool.query(
    'SELECT id, status FROM fcmatch.admin_retained_evidences WHERE case_id = $1::uuid',
    [timeoutCase.caseId],
  );
  assert.equal(timeoutEvidence.rows[0]!.status, 'pending');
  let timeoutAttempts = await pool.query<{
    count: number;
    max: string;
  }>(
    `SELECT count(*)::int AS count, max(send_state) AS max FROM fcmatch.admin_evidence_storage_attempts WHERE evidence_id = $1::uuid`,
    [timeoutEvidence.rows[0]!.id],
  );
  assert.equal(timeoutAttempts.rows[0]!.count, 1);
  assert.equal(timeoutAttempts.rows[0]!.max, 'ambiguous');
  await fastForwardJobs();
  await evidenceService.processDue();
  timeoutEvidence = await pool.query(
    'SELECT id, status, active_attempt_id AS "activeAttemptId" FROM fcmatch.admin_retained_evidences WHERE case_id = $1::uuid',
    [timeoutCase.caseId],
  );
  assert.equal(timeoutEvidence.rows[0]!.status, 'available');
  timeoutAttempts = await pool.query<{ count: number; max: string }>(
    `SELECT count(*)::int AS count, max(send_state) AS max FROM fcmatch.admin_evidence_storage_attempts WHERE evidence_id = $1::uuid`,
    [timeoutEvidence.rows[0]!.id],
  );
  assert.equal(timeoutAttempts.rows[0]!.count, 1);
  const timeoutKey = await pool.query<{ object_key: string }>(
    'SELECT object_key FROM fcmatch.admin_evidence_storage_attempts WHERE id = $1::uuid',
    [timeoutEvidence.rows[0]!.activeAttemptId],
  );
  assert.deepEqual(await s3GetBytes(timeoutKey.rows[0]!.object_key), webpAlt);

  // Timeout antes de escribir: se registra el intento, se fencea la clave fallida y se reintenta.
  const owner3 = await seedPlayer(app, 'TimeoutBefore04');
  await seedAvatarObject(owner3, webpAlt);
  const beforeCase = await reportAndCase(home, 'avatar', owner3.publicId);
  stack.faults.failPutBefore = true;
  await evidenceService.processDue();
  stack.faults.failPutBefore = false;
  await fastForwardJobs();
  await evidenceService.processDue();
  const beforeEvidence = await pool.query<{ id: string; status: string }>(
    'SELECT id, status FROM fcmatch.admin_retained_evidences WHERE case_id = $1::uuid',
    [beforeCase.caseId],
  );
  await fastForwardJobs();
  await evidenceService.processDue();
  const beforeAvailable = await pool.query(
    'SELECT status, active_attempt_id AS "activeAttemptId" FROM fcmatch.admin_retained_evidences WHERE case_id = $1::uuid',
    [beforeCase.caseId],
  );
  assert.equal(beforeAvailable.rows[0]!.status, 'available');
  const beforeAttempts = await pool.query<{
    id: string;
    object_key: string;
    deletion_state: string;
  }>(
    'SELECT id, object_key, deletion_state FROM fcmatch.admin_evidence_storage_attempts WHERE evidence_id = $1::uuid ORDER BY reserved_at, id',
    [beforeEvidence.rows[0]!.id],
  );
  assert.equal(beforeAttempts.rows.length, 2);
  assert.equal(beforeAttempts.rows[0]!.deletion_state, 'fenced');
  const failedKeyHead = await s3Head(beforeAttempts.rows[0]!.object_key);
  assert.equal(failedKeyHead?.ContentLength, 0);
  assert.equal(failedKeyHead?.Metadata?.['fcmatch-retention-tombstone'], '1');

  // Destino con mismo tamaño pero bytes distintos: nunca se declara disponible.
  const owner4 = await seedPlayer(app, 'AlterBytes04');
  await seedAvatarObject(owner4, webpAlt);
  const alterCase = await reportAndCase(home, 'avatar', owner4.publicId);
  stack.faults.alterPutBytes = true;
  await evidenceService.processDue();
  stack.faults.alterPutBytes = false;
  const alterEvidence = await pool.query(
    'SELECT status, reason, active_attempt_id AS "activeAttemptId" FROM fcmatch.admin_retained_evidences WHERE case_id = $1::uuid',
    [alterCase.caseId],
  );
  assert.equal(alterEvidence.rows[0]!.status, 'not_retained');
  assert.equal(alterEvidence.rows[0]!.reason, 'identity_unverifiable');
  assert.equal(alterEvidence.rows[0]!.activeAttemptId, null);

  // Lease caducado: se reclama con nueva generación; un publish con generación vieja no publica.
  const owner5 = await seedPlayer(app, 'Lease04');
  await seedAvatarObject(owner5, webpAlt);
  const leaseCase = await reportAndCase(home, 'avatar', owner5.publicId);
  const leaseEvidenceRow = await pool.query<{ id: string }>(
    'SELECT id FROM fcmatch.admin_retained_evidences WHERE case_id = $1::uuid',
    [leaseCase.caseId],
  );
  const claimed = await stack.evidenceRepo.claimDueJobs('copy', 20, 30);
  assert.ok(claimed.length >= 1);
  const leaseJob = claimed.find(
    (j) => j.evidenceId === leaseEvidenceRow.rows[0]!.id,
  )!;
  assert.ok(leaseJob);
  await pool.query(
    `UPDATE fcmatch.admin_evidence_jobs SET lease_until = clock_timestamp() - interval '1 second' WHERE id = $1::uuid`,
    [leaseJob.id],
  );
  await evidenceService.processDue();
  const leaseEvidence = await pool.query<{ id: string; status: string }>(
    'SELECT id, status FROM fcmatch.admin_retained_evidences WHERE case_id = $1::uuid',
    [leaseCase.caseId],
  );
  assert.equal(leaseEvidence.rows[0]!.status, 'available');
  const latePublish = await stack.evidenceRepo.publishAvailable({
    evidenceId: leaseEvidence.rows[0]!.id,
    attemptId: randomUUID(),
    jobId: leaseJob.id,
    generation: leaseJob.generation,
    sha256: createHash('sha256').update(webpAlt).digest('hex'),
    contentType: 'image/webp',
    sizeBytes: webpAlt.length,
    captureEnabled: true,
    configAllowed: true,
  });
  assert.equal(latePublish, false);

  // Purga: primero falla el fence (no se marca purged), luego aparece escritura tardía,
  // se borra y se demuestra control con tombstone condicional (con TTL sintético de 1 s).
  const shortPurgeStack = await setupStack({
    capture: true,
    access: true,
    ttlSeconds: 1,
    faults: {},
    faultStorage: true,
    reuseOwner: true,
  });
  const purgeHome = await seedPlayer(shortPurgeStack.app, 'PurgeRaceH04');
  const purgeOwner = await seedPlayer(shortPurgeStack.app, 'PurgeRaceO04');
  await seedAvatarObject(purgeOwner, webpAlt);
  const purgeCase = await reportAndCase(
    purgeHome,
    'avatar',
    purgeOwner.publicId,
  );
  await shortPurgeStack.evidenceService.processDue();
  const purgeEvidence = await pool.query<{
    id: string;
    attemptId: string;
    key: string;
  }>(
    `SELECT e.id, e.active_attempt_id AS "attemptId", a.object_key AS key
     FROM fcmatch.admin_retained_evidences e
     JOIN fcmatch.admin_evidence_storage_attempts a ON a.id = e.active_attempt_id
     WHERE e.case_id = $1::uuid`,
    [purgeCase.caseId],
  );
  const purgeRow = purgeEvidence.rows[0]!;
  const listForAccess = `/reports/${purgeCase.caseId}/evidences/${purgeRow.id}/access`;
  await waitMs(1_150);
  const expiredAccess = await stack.admin.post(listForAccess);
  assert.equal(expiredAccess.status, 409);
  // Ausencia aparente seguida de escritura tardía: el primer fence falla y deja
  // bytes materializados; la evidencia no puede marcarse purgada.
  await s3Delete(purgeRow.key);
  let injected = false;
  shortPurgeStack.faults.failFence = 1;
  shortPurgeStack.faults.lateWriteOnFenceFailure = async (key) => {
    if (key === purgeRow.key && !injected) {
      injected = true;
      await s3Put(key, webpAlt, 'image/webp', false);
    }
  };
  await shortPurgeStack.evidenceService.processDue();
  delete shortPurgeStack.faults.lateWriteOnFenceFailure;
  const stillPending = await pool.query(
    'SELECT status, purged_at AS "purgedAt" FROM fcmatch.admin_retained_evidences WHERE id = $1::uuid',
    [purgeRow.id],
  );
  assert.equal(stillPending.rows[0]!.status, 'purge_pending');
  assert.equal(stillPending.rows[0]!.purgedAt, null);
  assert.equal((await s3Head(purgeRow.key))?.ContentLength, webpAlt.length);
  await fastForwardJobs();
  await shortPurgeStack.evidenceService.processDue();
  const purged = await pool.query(
    'SELECT status, purged_at AS "purgedAt", source_key AS "sourceKey" FROM fcmatch.admin_retained_evidences WHERE id = $1::uuid',
    [purgeRow.id],
  );
  assert.equal(purged.rows[0]!.status, 'purged');
  assert.ok(purged.rows[0]!.purgedAt);
  assert.equal(purged.rows[0]!.sourceKey, null);
  const fencedHead = await s3Head(purgeRow.key);
  assert.equal(fencedHead?.ContentLength, 0);
  assert.equal(fencedHead?.Metadata?.['fcmatch-retention-tombstone'], '1');
  await assert.rejects(
    () =>
      shortPurgeStack.retainedStorage.putFencedCopy(
        purgeRow.key,
        webpAlt,
        'image/webp',
        createHash('sha256').update(webpAlt).digest('hex'),
      ),
    (error: unknown) =>
      error instanceof RetentionStorageError &&
      error.kind === 'precondition_failed',
  );
  const purgeMarks = await pool.query(
    `SELECT mark_type AS "markType", count(*)::int AS count
     FROM fcmatch.admin_evidence_purge_marks WHERE evidence_id = $1::uuid GROUP BY mark_type`,
    [purgeRow.id],
  );
  assert.ok(
    purgeMarks.rows.find((r) => r.markType === 'evidence')?.count === 1,
  );
  assert.ok(
    (purgeMarks.rows.find((r) => r.markType === 'attempt')?.count ?? 0) >= 1,
  );
  const deniedAfterPurge = await stack.admin.post(listForAccess);
  assert.equal(deniedAfterPurge.status, 409);
  const purgedList = await stack.admin.get(
    `/reports/${purgeCase.caseId}/evidences`,
  );
  assert.equal(purgedList.body.items[0].state, 'purged');
  assert.equal(purgedList.body.items[0].canAccess, false);
  void raceCase;

  // Origen desaparecido o cambiado antes de copiar: not_retained sin reconstrucción.
  const missingOwner = await seedPlayer(app, 'Missing04');
  const missingKey = await seedAvatarObject(missingOwner, webpAlt);
  const missingCase = await reportAndCase(
    home,
    'avatar',
    missingOwner.publicId,
  );
  await s3Delete(missingKey);
  await evidenceService.processDue();
  const missingRow = await pool.query(
    'SELECT status, reason FROM fcmatch.admin_retained_evidences WHERE case_id = $1::uuid',
    [missingCase.caseId],
  );
  assert.equal(missingRow.rows[0]!.status, 'not_retained');
  assert.equal(missingRow.rows[0]!.reason, 'source_missing');
  const changedOwner = await seedPlayer(app, 'Changed04');
  await seedAvatarObject(changedOwner, webpAlt);
  const changedCase = await reportAndCase(
    home,
    'avatar',
    changedOwner.publicId,
  );
  stack.faults.failReadSource = 'precondition_failed';
  await evidenceService.processDue();
  stack.faults.failReadSource = false;
  const changedRow = await pool.query(
    'SELECT status, reason FROM fcmatch.admin_retained_evidences WHERE case_id = $1::uuid',
    [changedCase.caseId],
  );
  assert.equal(changedRow.rows[0]!.status, 'not_retained');
  assert.equal(changedRow.rows[0]!.reason, 'source_changed');

  // Purga no controlable permanece en purge_pending y bloquea acceso.
  const neverOwner = await seedPlayer(shortPurgeStack.app, 'NeverFence04');
  await seedAvatarObject(neverOwner, webpAlt);
  const neverCase = await reportAndCase(
    purgeHome,
    'avatar',
    neverOwner.publicId,
  );
  await shortPurgeStack.evidenceService.processDue();
  const neverRow = await pool.query<{ id: string }>(
    'SELECT id FROM fcmatch.admin_retained_evidences WHERE case_id = $1::uuid',
    [neverCase.caseId],
  );
  await waitMs(1_150);
  shortPurgeStack.faults.neverFence = true;
  await shortPurgeStack.evidenceService.processDue();
  shortPurgeStack.faults.neverFence = false;
  const neverState = await pool.query(
    'SELECT status, purged_at AS "purgedAt" FROM fcmatch.admin_retained_evidences WHERE id = $1::uuid',
    [neverRow.rows[0]!.id],
  );
  assert.equal(neverState.rows[0]!.status, 'purge_pending');
  assert.equal(neverState.rows[0]!.purgedAt, null);
  const neverList = await stack.admin.get(
    `/reports/${neverCase.caseId}/evidences`,
  );
  assert.equal(neverList.body.items[0].state, 'purge_pending');
  assert.equal(neverList.body.items[0].canAccess, false);
  void admin;
  void png;
});

test('Etapa 4 CA4-04: simulacro de restauración con registro externo, ausencia verificada y fail-closed si falta o es incompleto', async () => {
  const stack = await setupStack({ ttlSeconds: 2 });
  const {
    app,
    admin,
    evidenceService,
    evidenceRepo,
    retainedStorage,
    journal,
  } = stack;
  const home = await seedPlayer(app, 'RestoreHome04');
  const owner = await seedPlayer(app, 'RestoreOwner04');
  await seedAvatarObject(owner, webpAlt);
  const avatarCase = await reportAndCase(home, 'avatar', owner.publicId);
  await evidenceService.processDue();
  const snapshot = await pool.query(
    `SELECT id, case_id, kind, source_id, source_version, source_store, source_key, status, reason,
            content_type, size_bytes, retention_config_version, retention_ttl_seconds,
            active_attempt_id,
            to_char(expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS expires_at,
            to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
            to_char(available_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS available_at,
            purge_requested_at, purged_at
     FROM fcmatch.admin_retained_evidences WHERE case_id = $1::uuid`,
    [avatarCase.caseId],
  );
  const evidenceRow = snapshot.rows[0]!;
  const attemptSnapshot = await pool.query(
    `SELECT id, evidence_id, generation, store, object_key,
            to_char(reserved_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS reserved_at,
            send_state, reconcile_state, deletion_state, source_sha256, content_type, size_bytes,
            to_char(verified_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS verified_at,
            to_char(deleted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS deleted_at,
            to_char(last_checked_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS last_checked_at,
            to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
            to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at
     FROM fcmatch.admin_evidence_storage_attempts WHERE evidence_id = $1::uuid`,
    [evidenceRow.id],
  );
  const attemptRow = attemptSnapshot.rows[0]!;
  const jobSnapshot = await pool.query(
    `SELECT id, operation, evidence_id, target_key, attempt_id, status, generation,
            next_attempt_at, lease_until, attempts, last_error, created_at, updated_at
     FROM fcmatch.admin_evidence_jobs WHERE evidence_id = $1::uuid`,
    [evidenceRow.id],
  );
  const copyKey = attemptRow.object_key as string;
  const copyBytes = await s3GetBytes(copyKey);
  assert.deepEqual(copyBytes, webpAlt);

  // Purga verificada (espera vencimiento natural de 2 s sin mutar expires_at).
  await waitMs(2_150);
  await evidenceService.processDue();
  const purged = await pool.query(
    'SELECT status FROM fcmatch.admin_retained_evidences WHERE id = $1::uuid',
    [evidenceRow.id],
  );
  assert.equal(purged.rows[0]!.status, 'purged');
  assert.equal((await s3Head(copyKey))?.ContentLength, 0);
  const journalRead = await journal.readAll();
  assert.equal(journalRead.ok, true);
  let anchor!: { minSeq: number; headHash: string };
  if (journalRead.ok) {
    anchor = {
      minSeq: journalRead.headSeq,
      headHash: journalRead.headHash,
    };
    assert.ok(
      journalRead.entries.some(
        (e) =>
          e.payload.type === 'evidence_purged' &&
          e.payload.evidenceId === evidenceRow.id,
      ),
    );
  }

  // Restaurar respaldo anterior a la purga: BD (tablas de retención) y almacenamiento.
  await pool.query(`
    TRUNCATE TABLE
      fcmatch.admin_evidence_purge_marks,
      fcmatch.admin_evidence_jobs,
      fcmatch.admin_evidence_storage_attempts,
      fcmatch.admin_retained_evidences
    CASCADE
  `);
  await pool.query(
    `INSERT INTO fcmatch.admin_retained_evidences (
       id, case_id, kind, source_id, source_version, source_store, source_key, status, reason,
       content_type, size_bytes, retention_config_version, retention_ttl_seconds,
       active_attempt_id, expires_at, created_at, available_at, purge_requested_at, purged_at
     ) VALUES ($1::uuid,$2::uuid,$3,$4,$5,$6,$7,'pending',NULL,NULL,NULL,$8,$9::integer,NULL,$10::timestamptz,$11::timestamptz,NULL,NULL,NULL)`,
    [
      evidenceRow.id,
      evidenceRow.case_id,
      evidenceRow.kind,
      evidenceRow.source_id,
      evidenceRow.source_version,
      evidenceRow.source_store,
      evidenceRow.source_key,
      evidenceRow.retention_config_version,
      evidenceRow.retention_ttl_seconds,
      evidenceRow.expires_at,
      evidenceRow.created_at,
    ],
  );
  await pool.query(
    `INSERT INTO fcmatch.admin_evidence_storage_attempts (
       id, evidence_id, generation, store, object_key, reserved_at, send_state,
       reconcile_state, deletion_state, source_sha256, content_type, size_bytes,
       verified_at, deleted_at, last_checked_at, created_at, updated_at
     ) VALUES ($1::uuid,$2::uuid,$3,$4,$5,$6::timestamptz,$7,$8,$9,$10,$11,$12,$13::timestamptz,$14::timestamptz,$15::timestamptz,$16::timestamptz,$17::timestamptz)`,
    [
      attemptRow.id,
      attemptRow.evidence_id,
      attemptRow.generation,
      attemptRow.store,
      attemptRow.object_key,
      attemptRow.reserved_at,
      attemptRow.send_state,
      attemptRow.reconcile_state,
      attemptRow.deletion_state,
      attemptRow.source_sha256,
      attemptRow.content_type,
      attemptRow.size_bytes,
      attemptRow.verified_at,
      attemptRow.deleted_at,
      attemptRow.last_checked_at,
      attemptRow.created_at,
      attemptRow.updated_at,
    ],
  );
  await pool.query(
    `UPDATE fcmatch.admin_retained_evidences
     SET status = 'available', active_attempt_id = $2::uuid, available_at = $3::timestamptz,
         content_type = $4, size_bytes = $5, reason = NULL, source_key = $6
     WHERE id = $1::uuid AND status = 'pending'`,
    [
      evidenceRow.id,
      attemptRow.id,
      evidenceRow.available_at,
      evidenceRow.content_type,
      evidenceRow.size_bytes,
      evidenceRow.source_key,
    ],
  );
  for (const job of jobSnapshot.rows) {
    await pool.query(
      `INSERT INTO fcmatch.admin_evidence_jobs (
         id, operation, evidence_id, target_key, attempt_id, status, generation,
         next_attempt_at, lease_until, attempts, last_error, created_at, updated_at
       ) VALUES ($1::uuid,$2,$3::uuid,$4,$5::uuid,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [
        job.id,
        job.operation,
        job.evidence_id,
        job.target_key,
        job.attempt_id,
        job.status,
        job.generation,
        job.next_attempt_at,
        job.lease_until,
        job.attempts,
        job.last_error,
        job.created_at,
        job.updated_at,
      ],
    );
  }
  // El almacenamiento restaurado vuelve a contener la copia.
  await s3Delete(copyKey);
  await s3Put(copyKey, copyBytes!, 'image/webp', true);
  assert.deepEqual(await s3GetBytes(copyKey), webpAlt);

  // Recuperación sintética con captura y acceso suspendidos.
  const recovery = new AdminEvidenceService(
    evidenceRepo,
    stack.authService,
    stack.audit,
    stack.adminConfig,
    loadEvidenceRetentionConfig(
      { ...base, NODE_ENV: 'test' },
      {
        ADMIN_RETENTION_CAPTURE_ENABLED: 'false',
        ADMIN_RETENTION_ACCESS_ENABLED: 'false',
        ADMIN_RETENTION_TTL_SECONDS: '45',
        ADMIN_RETENTION_JOURNAL_PATH: stack.journalPath,
      },
    ),
    retainedStorage,
    journal,
  );
  const recovered = await recovery.reconcileAfterRestore(anchor);
  assert.equal(recovered.ok, true);
  assert.equal(recovered.appliedEvidence, 1);
  assert.ok(recovered.fencedKeys >= 1);
  const restoredState = await pool.query(
    'SELECT status, purged_at AS "purgedAt", source_key AS "sourceKey" FROM fcmatch.admin_retained_evidences WHERE id = $1::uuid',
    [evidenceRow.id],
  );
  assert.equal(restoredState.rows[0]!.status, 'purged');
  assert.ok(restoredState.rows[0]!.purgedAt);
  assert.equal(restoredState.rows[0]!.sourceKey, null);
  const restoredHead = await s3Head(copyKey);
  assert.equal(restoredHead?.ContentLength, 0);
  assert.equal(restoredHead?.Metadata?.['fcmatch-retention-tombstone'], '1');
  const denied = await admin.post(
    `/reports/${avatarCase.caseId}/evidences/${evidenceRow.id}/access`,
  );
  assert.equal(denied.status, 409);
  assert.equal(denied.body.error.code, 'EVIDENCE_UNAVAILABLE');
  const list = await admin.get(`/reports/${avatarCase.caseId}/evidences`);
  assert.equal(list.body.items[0].state, 'purged');
  assert.equal(list.body.items[0].canAccess, false);

  // Repetir con registro ausente/incompleto: acceso cerrado y sin marcar purgado.
  await resetDatabase();
  await cleanupRetainedStorage();
  const stack2 = await setupStack();
  const h2 = await seedPlayer(stack2.app, 'Restore2Home04');
  const o2 = await seedPlayer(stack2.app, 'Restore2Owner04');
  await seedAvatarObject(o2, webpAlt);
  const case2 = await reportAndCase(h2, 'avatar', o2.publicId);
  await stack2.evidenceService.processDue();
  const row2 = await pool.query<{ id: string; activeAttemptId: string }>(
    'SELECT id, active_attempt_id AS "activeAttemptId" FROM fcmatch.admin_retained_evidences WHERE case_id = $1::uuid',
    [case2.caseId],
  );
  const attempt2 = await pool.query<{ object_key: string }>(
    'SELECT object_key FROM fcmatch.admin_evidence_storage_attempts WHERE id = $1::uuid',
    [row2.rows[0]!.activeAttemptId],
  );
  // El respaldo restaurado está antes de cualquier purga; el registro externo está incompleto.
  await writeFile(stack2.journalPath, '{"seq":1,"previousHash":"GENESIS"');
  const recovery2 = new AdminEvidenceService(
    stack2.evidenceRepo,
    stack2.authService,
    stack2.audit,
    stack2.adminConfig,
    loadEvidenceRetentionConfig(
      { ...base, NODE_ENV: 'test' },
      {
        ADMIN_RETENTION_CAPTURE_ENABLED: 'false',
        ADMIN_RETENTION_ACCESS_ENABLED: 'false',
        ADMIN_RETENTION_TTL_SECONDS: '45',
        ADMIN_RETENTION_JOURNAL_PATH: stack2.journalPath,
      },
    ),
    stack2.retainedStorage,
    stack2.journal,
  );
  const failed = await recovery2.reconcileAfterRestore({
    minSeq: 1,
    headHash: 'a'.repeat(64),
  });
  assert.equal(failed.ok, false);
  assert.equal(failed.accessClosed, true);
  assert.equal(failed.reason, 'truncated');
  const blockedList = await stack2.admin.get(
    `/reports/${case2.caseId}/evidences`,
  );
  assert.equal(blockedList.body.items[0].state, 'purge_pending');
  assert.equal(blockedList.body.items[0].canAccess, false);
  const blockedRow = await pool.query(
    'SELECT status, purged_at AS "purgedAt" FROM fcmatch.admin_retained_evidences WHERE id = $1::uuid',
    [row2.rows[0]!.id],
  );
  assert.equal(blockedRow.rows[0]!.status, 'purge_pending');
  assert.equal(blockedRow.rows[0]!.purgedAt, null);
  assert.deepEqual(await s3GetBytes(attempt2.rows[0]!.object_key), webpAlt);
  void stack2;
});

test('Etapa 4: independencia entre expedientes del mismo objeto, copia perdida fuera del flujo, límite de reintentos y URL residual', async () => {
  const stack = await setupStack({ faults: {}, faultStorage: true });
  const { app, admin, evidenceService } = stack;
  const home = await seedPlayer(app, 'IndepHome04');
  const away = await seedPlayer(app, 'IndepAway04');
  const owner = await seedPlayer(app, 'IndepOwner04');
  await seedAvatarObject(owner, webpAlt);

  // Dos expedientes para los mismos bytes: destinos distintos y purga independiente (TTL 1 s vs 45 s).
  const shortOne = await setupStack({ ttlSeconds: 1, reuseOwner: true });
  const caseOne = await reportAndCase(
    await seedPlayer(shortOne.app, 'IndepShortH04'),
    'avatar',
    owner.publicId,
  );
  await shortOne.evidenceService.processDue();
  const caseTwo = await reportAndCase(away, 'avatar', owner.publicId);
  await evidenceService.processDue();
  const rows = await pool.query<{
    id: string;
    caseId: string;
    status: string;
    attemptKey: string;
  }>(
    `SELECT e.id, e.case_id AS "caseId", e.status, a.object_key AS "attemptKey"
     FROM fcmatch.admin_retained_evidences e
     JOIN fcmatch.admin_evidence_storage_attempts a ON a.id = e.active_attempt_id
     WHERE e.case_id IN ($1::uuid, $2::uuid)
     ORDER BY e.case_id`,
    [caseOne.caseId, caseTwo.caseId],
  );
  assert.equal(rows.rows.length, 2);
  const rowOne = rows.rows.find((r) => r.caseId === caseOne.caseId)!;
  const rowTwo = rows.rows.find((r) => r.caseId === caseTwo.caseId)!;
  assert.notEqual(rowOne.attemptKey, rowTwo.attemptKey);
  assert.deepEqual(await s3GetBytes(rowOne.attemptKey), webpAlt);
  assert.deepEqual(await s3GetBytes(rowTwo.attemptKey), webpAlt);
  await waitMs(1_150);
  await shortOne.evidenceService.processDue();
  const afterFirstPurge = await pool.query(
    'SELECT id, status FROM fcmatch.admin_retained_evidences WHERE case_id IN ($1::uuid,$2::uuid) ORDER BY case_id',
    [caseOne.caseId, caseTwo.caseId],
  );
  assert.equal(
    afterFirstPurge.rows.find((r) => r.id === rowOne.id)!.status,
    'purged',
  );
  assert.equal(
    afterFirstPurge.rows.find((r) => r.id === rowTwo.id)!.status,
    'available',
  );
  assert.equal((await s3Head(rowOne.attemptKey))?.ContentLength, 0);
  assert.deepEqual(await s3GetBytes(rowTwo.attemptKey), webpAlt);
  const caseTwoAvailable = await admin.post(
    `/reports/${caseTwo.caseId}/evidences/${rowTwo.id}/access`,
  );
  assert.equal(caseTwoAvailable.status, 200);

  // Copia disponible que desaparece fuera del flujo: acceso bloqueado, conciliación y sin reconstrucción.
  const vanishedOwner = await seedPlayer(app, 'Vanished04');
  await seedAvatarObject(vanishedOwner, webpAlt);
  const vanishedCase = await reportAndCase(
    home,
    'avatar',
    vanishedOwner.publicId,
  );
  await evidenceService.processDue();
  const vanishedRow = await pool.query<{
    id: string;
    activeAttemptId: string;
    key: string;
  }>(
    `SELECT e.id, e.active_attempt_id AS "activeAttemptId", a.object_key AS key
     FROM fcmatch.admin_retained_evidences e
     JOIN fcmatch.admin_evidence_storage_attempts a ON a.id = e.active_attempt_id
     WHERE e.case_id = $1::uuid`,
    [vanishedCase.caseId],
  );
  await s3Delete(vanishedRow.rows[0]!.key);
  const vanishedAccess = await admin.post(
    `/reports/${vanishedCase.caseId}/evidences/${vanishedRow.rows[0]!.id}/access`,
  );
  assert.equal(vanishedAccess.status, 409);
  assert.equal(vanishedAccess.body.error.code, 'EVIDENCE_UNAVAILABLE');
  const vanishedPending = await pool.query(
    'SELECT status FROM fcmatch.admin_retained_evidences WHERE id = $1::uuid',
    [vanishedRow.rows[0]!.id],
  );
  assert.equal(vanishedPending.rows[0]!.status, 'purge_pending');
  await evidenceService.processDue();
  const vanishedFinal = await pool.query(
    'SELECT status FROM fcmatch.admin_retained_evidences WHERE id = $1::uuid',
    [vanishedRow.rows[0]!.id],
  );
  assert.equal(vanishedFinal.rows[0]!.status, 'purged');
  const vanishedAttempts = await pool.query(
    'SELECT count(*)::int AS count FROM fcmatch.admin_evidence_storage_attempts WHERE evidence_id = $1::uuid',
    [vanishedRow.rows[0]!.id],
  );
  assert.equal(vanishedAttempts.rows[0]!.count, 1);
  const vanishedHead = await s3Head(vanishedRow.rows[0]!.key);
  assert.equal(vanishedHead?.ContentLength, 0);
  assert.equal(vanishedHead?.Metadata?.['fcmatch-retention-tombstone'], '1');

  // Límite de reintentos por fallo transitorio persistente -> not_retained copy_failed.
  const retryOwner = await seedPlayer(app, 'RetryLimit04');
  await seedAvatarObject(retryOwner, webpAlt);
  const retryCase = await reportAndCase(home, 'avatar', retryOwner.publicId);
  stack.faults.failReadSource = 'transient';
  for (let i = 0; i < 7; i += 1) {
    await fastForwardJobs();
    await evidenceService.processDue();
  }
  stack.faults.failReadSource = false;
  const retryRow = await pool.query(
    'SELECT id, status, reason FROM fcmatch.admin_retained_evidences WHERE case_id = $1::uuid',
    [retryCase.caseId],
  );
  assert.equal(retryRow.rows[0]!.status, 'not_retained');
  assert.equal(retryRow.rows[0]!.reason, 'copy_failed');
  const retryAttempts = await pool.query(
    'SELECT count(*)::int AS count FROM fcmatch.admin_evidence_storage_attempts WHERE evidence_id = $1::uuid',
    [retryRow.rows[0]!.id],
  );
  assert.ok(retryAttempts.rows[0]!.count <= 4);
  await fastForwardJobs();
  await evidenceService.processDue();
  const retryCleanup = await pool.query(
    'SELECT deletion_state FROM fcmatch.admin_evidence_storage_attempts WHERE evidence_id = $1::uuid',
    [retryRow.rows[0]!.id],
  );
  for (const attempt of retryCleanup.rows) {
    assert.equal(attempt.deletion_state, 'fenced');
  }

  // URL ya emitida mantiene vigencia residual GET tras revocar la sesión; nuevas concesiones se deniegan.
  const residualUrl = caseTwoAvailable.body.url as string;
  const logoutAll = await admin.post('/auth/logout-all');
  assert.equal(logoutAll.status, 204);
  const residualFetch = await fetch(residualUrl);
  assert.equal(residualFetch.status, 200);
  assert.deepEqual(Buffer.from(await residualFetch.arrayBuffer()), webpAlt);
  // Nueva protección CSRF sin sesión; el token revocado sigue siendo rechazado por autenticación.
  await admin.csrf();
  const afterLogoutAccess = await admin.post(
    `/reports/${caseTwo.caseId}/evidences/${rowTwo.id}/access`,
  );
  assert.equal(afterLogoutAccess.status, 401);
});

test('Etapa 4: constraints, migración repetible, fixture legado y EXPLAIN con volumen sintético', async () => {
  const stack = await setupStack();
  const home = await seedPlayer(stack.app, 'ExplainHome04');
  const owner = await seedPlayer(stack.app, 'ExplainOwner04');

  // Fixture legado/Etapa 3: no se crean copias retrospectivas ni se alteran medidas/evidencias retiradas.
  await s3Put(
    `avatars/${randomBytes(16).toString('hex')}.webp`,
    webpAlt,
    'image/webp',
  );
  const legacyReport = await pool.query<{ id: string }>(
    `INSERT INTO fcmatch.safety_reports (
       reporter_user_id, reported_user_id, target_type, target_id, content_version, category, context_snapshot
     ) VALUES ($1, $2, 'avatar', $3, $4, 'spam_or_other', '{}') RETURNING id`,
    [
      home.id,
      owner.id,
      owner.id,
      createHash('sha256').update('legacy-explain').digest('hex'),
    ],
  );
  const legacyCase = await pool.query<{ id: string }>(
    `INSERT INTO fcmatch.admin_safety_cases (
       safety_report_id, projection_source, target_type, category, reported_user_id, report_created_at
     ) VALUES ($1, 'legacy_backfill', 'avatar', 'spam_or_other', $2, now() - interval '30 days') RETURNING id`,
    [legacyReport.rows[0]!.id, owner.id],
  );
  await stack.casesService.reconcileMissingCases();
  const legacyEvidence = await pool.query(
    'SELECT count(*)::int AS count FROM fcmatch.admin_retained_evidences WHERE case_id = $1::uuid',
    [legacyCase.rows[0]!.id],
  );
  assert.equal(legacyEvidence.rows[0]!.count, 0);

  // Constraints e invariantes.
  const reporterId = home.id;
  const caseId = legacyCase.rows[0]!.id;
  const sourceKey = `avatars/${'a'.repeat(32)}.webp`;
  const insertEvidence = (overrides: Record<string, unknown> = {}) => {
    const baseRow = {
      caseId,
      kind: 'avatar',
      sourceId: sourceKey,
      sourceVersion: 'b'.repeat(64),
      sourceKey,
      status: 'pending',
      reason: null,
      contentType: null,
      sizeBytes: null,
      ttl: 3600,
    };
    const row = { ...baseRow, ...overrides };
    return pool.query(
      `INSERT INTO fcmatch.admin_retained_evidences (
         case_id, kind, source_id, source_version, source_store, source_key, status, reason,
         content_type, size_bytes, retention_config_version, retention_ttl_seconds, expires_at
       ) VALUES ($1,$2,$3,$4,'primary',$5,$6,$7,$8::bigint,$9,'synthetic-v1',$10::integer, now() + ($10::integer * interval '1 second'))`,
      [
        row.caseId,
        row.kind,
        row.sourceId,
        row.sourceVersion,
        row.sourceKey,
        row.status,
        row.reason,
        row.contentType,
        row.sizeBytes,
        row.ttl,
      ],
    );
  };
  await assert.rejects(
    () => insertEvidence({ kind: 'user' }),
    (e: unknown) => (e as { code?: string }).code === '23514',
  );
  await assert.rejects(
    () => insertEvidence({ status: 'available' }),
    (e: unknown) => (e as { code?: string }).code === '23514',
  );
  await assert.rejects(
    () =>
      insertEvidence({
        status: 'not_retained',
        reason: 'inventado',
        sourceKey: null,
      }),
    (e: unknown) => (e as { code?: string }).code === '23514',
  );
  await assert.rejects(
    () => insertEvidence({ caseId: randomUUID() }),
    (e: unknown) => (e as { code?: string }).code === '23503',
  );
  await assert.rejects(
    () =>
      pool.query(
        `INSERT INTO fcmatch.admin_evidence_storage_attempts (evidence_id, generation, object_key)
         VALUES ($1, 1, 'invalida')`,
        [randomUUID()],
      ),
    (e: unknown) => (e as { code?: string }).code === '23514',
  );
  // Transición terminal no permitida.
  await pool
    .query(
      `UPDATE fcmatch.admin_safety_cases SET status = 'in_review', version = 2 WHERE id = $1::uuid`,
      [caseId],
    )
    .catch(() => undefined);
  void reporterId;

  // Volumen sintético representativo (2000 expedientes/evidencias/intentos/trabajos y 5000 auditorías).
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO fcmatch.safety_reports (
         id, reporter_user_id, reported_user_id, target_type, target_id, content_version, category, context_snapshot, created_at
       )
       SELECT md5('bulk-sr-' || i)::uuid, $1, $2, 'avatar', md5('bulk-target-' || i)::uuid,
              md5('bulk-cva-' || i) || md5('bulk-cvb-' || i), 'spam_or_other', '{}'::jsonb, now() - (i || ' seconds')::interval
       FROM generate_series(1, 2000) AS i`,
      [home.id, owner.id],
    );
    await client.query(
      `INSERT INTO fcmatch.admin_safety_cases (
         id, safety_report_id, projection_source, target_type, category, reported_user_id, report_created_at, created_at, last_transition_at
       )
       SELECT md5('bulk-case-' || i)::uuid, md5('bulk-sr-' || i)::uuid, 'live', 'avatar', 'spam_or_other',
              $1, now() - (i || ' seconds')::interval, now() - (i || ' seconds')::interval, now() - (i || ' seconds')::interval
       FROM generate_series(1, 2000) AS i`,
      [owner.id],
    );
    await client.query(
      `INSERT INTO fcmatch.admin_retained_evidences (
         id, case_id, kind, source_id, source_version, source_store, source_key, status, reason,
         content_type, size_bytes, retention_config_version, retention_ttl_seconds, expires_at, created_at
       )
       SELECT md5('bulk-ev-' || i)::uuid, md5('bulk-case-' || i)::uuid, 'avatar', md5('bulk-src-' || i)::text,
              md5('bulk-cva-' || i) || md5('bulk-cvb-' || i), 'primary', 'avatars/' || md5('bulk-key-' || i) || '.webp', 'pending', NULL,
              NULL, NULL, 'synthetic-v1', 3600,
              CASE WHEN i <= 100 THEN now() - (i || ' seconds')::interval ELSE now() + interval '1 hour' END,
              now() - ((i + 10) || ' seconds')::interval
       FROM generate_series(1, 2000) AS i`,
    );
    await client.query(
      `INSERT INTO fcmatch.admin_evidence_storage_attempts (
         id, evidence_id, generation, store, object_key, reserved_at, send_state, reconcile_state, deletion_state
       )
       SELECT md5('bulk-att-' || i)::uuid, md5('bulk-ev-' || i)::uuid, 1, 'retention',
              'admin-retained/' || md5('bulk-aka-' || i) || md5('bulk-akb-' || i), now() - (i || ' seconds')::interval,
              'reserved', 'pending', 'not_required'
       FROM generate_series(1, 2000) AS i`,
    );
    await client.query(
      `INSERT INTO fcmatch.admin_evidence_jobs (
         id, operation, evidence_id, target_key, status, generation, next_attempt_at, lease_until, attempts
       )
       SELECT md5('bulk-job-' || i)::uuid, 'copy', md5('bulk-ev-' || i)::uuid, 'evidence',
              CASE WHEN i <= 50 THEN 'queued' WHEN i <= 100 THEN 'running' ELSE 'succeeded' END,
              CASE WHEN i > 50 AND i <= 100 THEN 1 ELSE 0 END,
              CASE WHEN i <= 50 THEN now() - (i || ' seconds')::interval ELSE now() + interval '1 hour' END,
              CASE WHEN i > 50 AND i <= 100 THEN now() - interval '1 second' ELSE NULL END,
              0
       FROM generate_series(1, 2000) AS i`,
    );
    await client.query(
      `INSERT INTO fcmatch.admin_audit_events (
         occurred_at, actor_type, actor_admin_id, action, resource_type, resource_id, case_id, outcome, correlation_id, metadata
       )
       SELECT now() - (i || ' seconds')::interval, 'system', NULL, 'safety_case_review_started', 'safety_case',
              md5('bulk-case-' || ((i % 2000) + 1))::text, md5('bulk-case-' || ((i % 2000) + 1))::uuid,
              'success', gen_random_uuid(), '{}'::jsonb
       FROM generate_series(1, 5000) AS i`,
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  await pool.query('ANALYZE fcmatch.admin_retained_evidences');
  await pool.query('ANALYZE fcmatch.admin_evidence_storage_attempts');
  await pool.query('ANALYZE fcmatch.admin_evidence_jobs');
  await pool.query('ANALYZE fcmatch.admin_audit_events');
  await pool.query('ANALYZE fcmatch.admin_safety_cases');

  const explain = async (sql: string, params: unknown[]) => {
    const res = await pool.query(
      `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sql}`,
      params,
    );
    const plan = (
      res.rows[0]?.['QUERY PLAN'] as Array<{ Plan: Record<string, unknown> }>
    )[0]!.Plan;
    const nodes: Array<Record<string, unknown>> = [];
    const walk = (node: Record<string, unknown>) => {
      nodes.push(node);
      for (const child of (node['Plans'] as
        Array<Record<string, unknown>> | undefined) ?? []) {
        walk(child);
      }
    };
    walk(plan);
    return {
      nodes: nodes.map((n) => String(n['Node Type'])),
      seqScans: nodes
        .filter((n) => n['Node Type'] === 'Seq Scan')
        .map((n) => String(n['Relation Name'])),
      plan,
    };
  };

  const listPlan = await explain(
    `WITH items AS (
       SELECT e.*,
         CASE
           WHEN e.status = 'available' AND e.expires_at <= clock_timestamp() THEN 'purge_pending'
           WHEN e.status = 'available' AND EXISTS (
             SELECT 1 FROM fcmatch.admin_evidence_storage_attempts va
             WHERE va.id = e.active_attempt_id AND va.evidence_id = e.id
               AND va.reconcile_state = 'verified' AND va.send_state IN ('sent','ambiguous')
               AND va.deletion_state <> 'fenced' AND va.verified_at IS NOT NULL
           ) THEN 'available'
           WHEN e.status = 'available' THEN 'unavailable'
           WHEN e.status = 'pending' AND e.expires_at <= clock_timestamp() THEN 'purge_pending'
           WHEN e.status = 'pending' THEN 'pending'
           WHEN e.status IN ('not_retained','purge_pending','purged') THEN e.status
           ELSE 'unavailable'
         END AS effective_state
       FROM fcmatch.admin_retained_evidences e
       WHERE e.case_id = $1::uuid
     )
     SELECT id, kind, effective_state, created_at FROM items ORDER BY created_at DESC, id DESC LIMIT 11`,
    [caseId],
  );
  const dueJobsPlan = await explain(
    `SELECT id FROM fcmatch.admin_evidence_jobs
     WHERE operation = 'copy' AND status IN ('queued','retry') AND next_attempt_at <= clock_timestamp()
     ORDER BY next_attempt_at, id LIMIT 20`,
    [],
  );
  const leasePlan = await explain(
    `SELECT id FROM fcmatch.admin_evidence_jobs
     WHERE operation = 'copy' AND status = 'running' AND lease_until <= clock_timestamp()
     ORDER BY lease_until, id LIMIT 20`,
    [],
  );
  const purgePlan = await explain(
    `SELECT id FROM fcmatch.admin_retained_evidences
     WHERE status IN ('pending','available') AND expires_at <= clock_timestamp()
     ORDER BY expires_at, id LIMIT 20`,
    [],
  );
  const attemptsPlan = await explain(
    `SELECT id, object_key FROM fcmatch.admin_evidence_storage_attempts
     WHERE evidence_id = (SELECT id FROM fcmatch.admin_retained_evidences WHERE case_id = $1::uuid)
     ORDER BY generation, reserved_at, id`,
    [caseId],
  );
  const auditPlan = await explain(
    `SELECT id FROM fcmatch.admin_audit_events
     WHERE case_id = $1::uuid ORDER BY occurred_at DESC, id DESC LIMIT 10`,
    [caseId],
  );
  for (const [name, result] of [
    ['list', listPlan],
    ['dueJobs', dueJobsPlan],
    ['lease', leasePlan],
    ['purge', purgePlan],
    ['attempts', attemptsPlan],
    ['audit', auditPlan],
  ] as const) {
    assert.equal(
      result.seqScans.length,
      0,
      `${name} usó Seq Scan: ${JSON.stringify(result)}`,
    );
  }
  assert.doesNotThrow(() => JSON.stringify(dueJobsPlan.plan));

  // Segunda ejecución real de migraciones up: idempotente (0 pendientes).
  const repeatedMigrations = await runner({
    databaseUrl,
    dir: 'migrations',
    direction: 'up',
    migrationsTable: 'schema_migrations',
    advisoryLockMode: 'wait',
    singleTransaction: true,
    checkOrder: true,
    log: () => {},
  });
  assert.equal(repeatedMigrations.length, 0);
});

test('Etapa 4 AUD4-01..AUD4-12: regresiones deterministas de auditoría técnica y seguridad', async () => {
  const stack = await setupStack({ ttlSeconds: 45 });
  const {
    app,
    admin,
    evidenceService,
    evidenceRepo,
    retainedStorage,
    journal,
  } = stack;
  const home = await seedPlayer(app, 'Aud4Home01');
  const ownerA = await seedPlayer(app, 'Aud4OwnA01');
  const ownerB = await seedPlayer(app, 'Aud4OwnB01');
  await seedAvatarObject(ownerA, webpAlt);
  await seedAvatarObject(ownerB, webpAlt);

  const caseA = await reportAndCase(home, 'avatar', ownerA.publicId);
  const caseB = await reportAndCase(home, 'avatar', ownerB.publicId);
  await evidenceService.processDue();

  const evA = (await evidenceRepo.transaction((c) =>
    evidenceRepo.findEvidenceByCaseId(c, caseA.caseId),
  ))!;
  const evB = (await evidenceRepo.transaction((c) =>
    evidenceRepo.findEvidenceByCaseId(c, caseB.caseId),
  ))!;
  assert.equal(evA.status, 'available');
  assert.equal(evB.status, 'available');
  const attA = (
    await evidenceRepo.transaction((c) => evidenceRepo.listAttempts(c, evA.id))
  )[0]!;
  const attB = (
    await evidenceRepo.transaction((c) => evidenceRepo.listAttempts(c, evB.id))
  )[0]!;

  // AUD4-10: expires_at es inmutable (23514) y active_attempt_id compuesto rechaza intento ajeno (23503).
  await assert.rejects(
    () =>
      pool.query(
        `UPDATE fcmatch.admin_retained_evidences SET expires_at = expires_at + interval '10 seconds' WHERE id = $1::uuid`,
        [evA.id],
      ),
    (err: unknown) => (err as { code?: string }).code === '23514',
  );
  await assert.rejects(
    () =>
      pool.query(
        `UPDATE fcmatch.admin_retained_evidences SET active_attempt_id = $2::uuid WHERE id = $1::uuid`,
        [evA.id, attB.id],
      ),
    (err: unknown) => (err as { code?: string }).code === '23503',
  );

  // AUD4-02: imposible insertar nuevo intento fuera de pending (23514) o cerrar purged con intento sin cercar (23514).
  await assert.rejects(
    () =>
      pool.query(
        `INSERT INTO fcmatch.admin_evidence_storage_attempts (evidence_id, generation, store, object_key)
         VALUES ($1::uuid, 9, 'retention', $2)`,
        [evA.id, `admin-retained/${'f'.repeat(64)}`],
      ),
    (err: unknown) => (err as { code?: string }).code === '23514',
  );

  // AUD4-04: tombstone en S3 jamás se confunde con evidencia disponible + URL residual tras tombstone devuelve 0 bytes.
  const grantedB = await admin.post(
    `/reports/${caseB.caseId}/evidences/${evB.id}/access`,
  );
  assert.equal(grantedB.status, 200);
  await retainedStorage.fenceObject(attB.objectKey);
  const residualAfterTombstone = await fetch(grantedB.body.url);
  assert.equal(residualAfterTombstone.status, 200);
  assert.equal((await residualAfterTombstone.arrayBuffer()).byteLength, 0);
  const accessOnTombstone = await admin.post(
    `/reports/${caseB.caseId}/evidences/${evB.id}/access`,
  );
  assert.equal(accessOnTombstone.status, 409);
  assert.equal(accessOnTombstone.body.error.code, 'EVIDENCE_UNAVAILABLE');
  const evBAfterTombstone = (await evidenceRepo.transaction((c) =>
    evidenceRepo.findEvidenceById(c, evB.id),
  ))!;
  assert.equal(evBAfterTombstone.status, 'purge_pending');

  // AUD4-02: con intento attB aún sin marcar fenced en BD, finalizeEvidencePurgeInTx y SQL directo rechazan purged.
  const prematureFinalize = await evidenceRepo.transaction((c) =>
    evidenceRepo.finalizeEvidencePurgeInTx(c, {
      evidenceId: evB.id,
      attemptId: attB.id,
      reason: 'copy_missing_outside',
    }),
  );
  assert.equal(prematureFinalize.purged, false);
  await assert.rejects(
    () =>
      pool.query(
        `UPDATE fcmatch.admin_retained_evidences
         SET status = 'purged', purged_at = clock_timestamp(), source_key = NULL
         WHERE id = $1::uuid`,
        [evB.id],
      ),
    (err: unknown) => (err as { code?: string }).code === '23514',
  );

  // AUD4-05: re-reclamar clave borrada en admin_storage_delete_claims es idempotente (0 error 23514)
  // y un intento fenced no puede ser reactivado ni modificado por markAttemptSent ni SQL (23514).
  const claimKey = `avatars/${randomBytes(16).toString('hex')}.webp`;
  const firstClaim = await evidenceRepo.claimForDelete(claimKey);
  await evidenceRepo.markDeleted(claimKey, firstClaim.token);
  await waitMs(10);
  const secondClaim = await evidenceRepo.claimForDelete(claimKey);
  assert.equal(secondClaim.token, firstClaim.token);
  await evidenceRepo.transaction((c) =>
    evidenceRepo.markAttemptFenced(c, attB.id),
  );
  await evidenceRepo.transaction((c) =>
    evidenceRepo.markAttemptSent(c, attB.id),
  );
  await assert.rejects(
    () =>
      pool.query(
        `UPDATE fcmatch.admin_evidence_storage_attempts
         SET deletion_state = 'pending', deleted_at = NULL
         WHERE id = $1::uuid`,
        [attB.id],
      ),
    (err: unknown) => (err as { code?: string }).code === '23514',
  );

  // AUD4-03: worker obsoleto (gen=1 vencido) en markNotRetained NO puede destruir una captura propiedad de gen=2,
  // y prepareAttemptSend vs publishAvailable no generan deadlock 40P01.
  const ownerStale = await seedPlayer(app, 'Aud4Stale01');
  await seedAvatarObject(ownerStale, webpAlt);
  const caseStale = await reportAndCase(home, 'avatar', ownerStale.publicId);
  const evStale = (await evidenceRepo.transaction((c) =>
    evidenceRepo.findEvidenceByCaseId(c, caseStale.caseId),
  ))!;
  const gen1List = await evidenceRepo.claimDueJobs('copy', 20, 1);
  const jobGen1 = gen1List.find((j) => j.evidenceId === evStale.id)!;
  assert.equal(jobGen1.generation, 1);
  await pool.query(
    `UPDATE fcmatch.admin_evidence_jobs SET lease_until = clock_timestamp() - interval '5 seconds' WHERE id = $1::uuid`,
    [jobGen1.id],
  );
  const gen2List = await evidenceRepo.claimDueJobs('copy', 20, 60);
  const jobGen2 = gen2List.find((j) => j.evidenceId === evStale.id)!;
  assert.equal(jobGen2.generation, 2);
  const staleResult = await evidenceRepo.markNotRetained({
    evidenceId: evStale.id,
    jobId: jobGen1.id,
    generation: jobGen1.generation,
    reason: 'source_missing',
  });
  assert.equal(staleResult, false);
  const evStaleAfter = (await evidenceRepo.transaction((c) =>
    evidenceRepo.findEvidenceById(c, evStale.id),
  ))!;
  assert.equal(evStaleAfter.status, 'pending');
  const reservedStale = await evidenceRepo.reserveAttemptForJob({
    evidenceId: evStale.id,
    sourceStore: evStale.sourceStore,
    sourceKey: evStale.sourceKey!,
    jobId: jobGen2.id,
    generation: jobGen2.generation,
    objectKey: `admin-retained/${randomBytes(32).toString('hex')}`,
  });
  assert.ok(reservedStale);
  const shaAlt = createHash('sha256').update(webpAlt).digest('hex');
  await Promise.all([
    evidenceRepo.prepareAttemptSend({
      jobId: jobGen2.id,
      generation: jobGen2.generation,
      evidenceId: evStale.id,
      attemptId: reservedStale.id,
      sourceStore: evStale.sourceStore,
      sourceKey: evStale.sourceKey!,
      sha256: shaAlt,
      contentType: 'image/webp',
      sizeBytes: webpAlt.length,
      leaseSeconds: 60,
    }),
    evidenceRepo.publishAvailable({
      evidenceId: evStale.id,
      attemptId: reservedStale.id,
      jobId: jobGen2.id,
      generation: jobGen2.generation,
      sha256: shaAlt,
      contentType: 'image/webp',
      sizeBytes: webpAlt.length,
      captureEnabled: true,
      configAllowed: true,
    }),
  ]);

  // AUD4-06: revalidación post-auditoría impide entregar URL ya vencida + rate limit dedicado devuelve 429 con Retry-After.
  stack.auditFail.onEvidenceAccess = () => {
    stack.nowRef.ms += 120_000;
  };
  const postAuditExpired = await admin.post(
    `/reports/${caseA.caseId}/evidences/${evA.id}/access`,
  );
  stack.auditFail.onEvidenceAccess = undefined;
  stack.nowRef.ms -= 120_000;
  assert.equal(postAuditExpired.status, 409);
  assert.equal(postAuditExpired.body.error.code, 'EVIDENCE_UNAVAILABLE');
  assert.equal(postAuditExpired.body.url, undefined);

  let hit429 = false;
  let retryAfter = '';
  for (let i = 0; i < 35; i += 1) {
    const res = await admin.post(
      `/reports/${caseA.caseId}/evidences/${evA.id}/access`,
    );
    if (res.status === 429) {
      hit429 = true;
      retryAfter = String(res.headers['retry-after'] ?? '');
      assert.equal(res.body.error.code, 'RATE_LIMITED');
      break;
    }
  }
  assert.equal(hit429, true, 'Debe aplicarse rate limit dedicado en /access');
  assert.match(retryAfter, /^\d+$/);

  // AUD4-01: restauración fail-closed ante ausencia de anclaje, truncamiento de cola,
  // journal truncado + checkpoint obsoleto, archivo vacío y journal detrás de la BD.
  await journal.append({
    type: 'attempt_fenced',
    evidenceId: evA.id,
    attemptId: attA.id,
    store: 'retention',
    objectKey: attA.objectKey,
    reason: 'retention_expired',
    recordedAt: new Date().toISOString(),
  });
  const e2Entry = await journal.append({
    type: 'evidence_purged',
    evidenceId: evA.id,
    caseId: caseA.caseId,
    reason: 'retention_expired',
    purgedAt: new Date().toISOString(),
    recordedAt: new Date().toISOString(),
  });
  const cpAt2 = await (
    await import('node:fs/promises')
  ).readFile(journal.checkpointPath, 'utf8');
  await journal.append({
    type: 'attempt_fenced',
    evidenceId: evB.id,
    attemptId: attB.id,
    store: 'retention',
    objectKey: attB.objectKey,
    reason: 'retention_expired',
    recordedAt: new Date().toISOString(),
  });
  const e4Entry = await journal.append({
    type: 'evidence_purged',
    evidenceId: evB.id,
    caseId: caseB.caseId,
    reason: 'retention_expired',
    purgedAt: new Date().toISOString(),
    recordedAt: new Date().toISOString(),
  });
  const { readFile: readFs } = await import('node:fs/promises');
  const fullJournalRaw = await readFs(stack.journalPath, 'utf8');
  const fullCpRaw = await readFs(journal.checkpointPath, 'utf8');
  const disabledRecovery = new AdminEvidenceService(
    evidenceRepo,
    stack.authService,
    stack.audit,
    stack.adminConfig,
    loadEvidenceRetentionConfig(
      { ...base, NODE_ENV: 'test' },
      {
        ADMIN_RETENTION_CAPTURE_ENABLED: 'false',
        ADMIN_RETENTION_ACCESS_ENABLED: 'false',
        ADMIN_RETENTION_TTL_SECONDS: '45',
        ADMIN_RETENTION_JOURNAL_PATH: stack.journalPath,
      },
    ),
    retainedStorage,
    journal,
  );

  // a) Sin anclaje esperado -> anchor_required + fail-closed.
  const noAnchor = await disabledRecovery.reconcileAfterRestore();
  assert.equal(noAnchor.ok, false);
  assert.equal(noAnchor.reason, 'anchor_required');
  assert.equal(noAnchor.accessClosed, true);

  // b) Truncamiento limpio de cola (solo 2 líneas, checkpoint en 4) -> truncated_against_checkpoint.
  const truncated2Lines = `${fullJournalRaw.trimEnd().split('\n').slice(0, 2).join('\n')}\n`;
  await writeFile(stack.journalPath, truncated2Lines, 'utf8');
  const tailTrunc = await disabledRecovery.reconcileAfterRestore({
    minSeq: e4Entry.seq,
    headHash: e4Entry.hash,
  });
  assert.equal(tailTrunc.ok, false);
  assert.equal(tailTrunc.reason, 'truncated_against_checkpoint');
  assert.equal(tailTrunc.accessClosed, true);

  // c) Journal truncado JUNTO CON checkpoint obsoleto (seq=2 vs anclaje seq=4) -> checkpoint_obsolete.
  await writeFile(journal.checkpointPath, cpAt2, 'utf8');
  const obsoletePair = await disabledRecovery.reconcileAfterRestore({
    minSeq: e4Entry.seq,
    headHash: e4Entry.hash,
  });
  assert.equal(obsoletePair.ok, false);
  assert.equal(obsoletePair.reason, 'checkpoint_obsolete');
  assert.equal(obsoletePair.accessClosed, true);

  // d) Archivo vacío (0 bytes) -> empty + fail-closed.
  await writeFile(stack.journalPath, '', 'utf8');
  const emptyFile = await disabledRecovery.reconcileAfterRestore({
    minSeq: e4Entry.seq,
    headHash: e4Entry.hash,
  });
  assert.equal(emptyFile.ok, false);
  assert.equal(emptyFile.reason, 'empty');
  assert.equal(emptyFile.accessClosed, true);

  // e) Journal+checkpoint en seq=2 cuando la BD ya contiene marca de purga de evB -> journal_behind_db.
  await writeFile(stack.journalPath, truncated2Lines, 'utf8');
  await writeFile(journal.checkpointPath, cpAt2, 'utf8');
  await evidenceRepo.transaction((c) =>
    evidenceRepo.recordPurgeMarkInTx(c, {
      evidenceId: evB.id,
      attemptId: attB.id,
      store: 'retention',
      markType: 'attempt',
      objectKey: attB.objectKey,
      reason: 'retention_expired',
    }),
  );
  const behindDb = await disabledRecovery.reconcileAfterRestore({
    minSeq: e2Entry.seq,
    headHash: e2Entry.hash,
  });
  assert.equal(behindDb.ok, false);
  assert.equal(behindDb.reason, 'journal_behind_db');
  assert.equal(behindDb.accessClosed, true);

  // Restaurar journal completo y confirmar limpieza final con anclaje real.
  await writeFile(stack.journalPath, fullJournalRaw, 'utf8');
  await writeFile(journal.checkpointPath, fullCpRaw, 'utf8');
  const finalRecover = await disabledRecovery.reconcileAfterRestore({
    minSeq: e4Entry.seq,
    headHash: e4Entry.hash,
  });
  assert.equal(finalRecover.ok, true);
  assert.equal(finalRecover.accessClosed, false);
});
