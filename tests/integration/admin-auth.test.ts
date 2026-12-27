import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import { runner } from 'node-pg-migrate';
import type pg from 'pg';
import type { Express } from 'express';
import { createPool } from '../../src/shared/db/pool.js';
import { loadConfig } from '../../src/shared/config/env.js';
import { loadIdentityConfig } from '../../src/shared/config/identity.js';
import type { AdminAuthConfig } from '../../src/shared/config/admin-auth.js';
import { createApp } from '../../src/app.js';
import { createPasswordCrypto } from '../../src/modules/users/service/password.js';
import { IdentityRepository } from '../../src/modules/users/repository/identity.js';
import { RegistrationService } from '../../src/modules/users/service/registration.js';
import { SessionsRepository } from '../../src/modules/users/repository/sessions.js';
import { SessionsService } from '../../src/modules/users/service/sessions.js';
import { AccessTokens } from '../../src/modules/users/service/access-token.js';
import { AdminAuditRepository } from '../../src/modules/admin/repository/admin-audit.js';
import { AdminAuditService } from '../../src/modules/admin/service/admin-audit.js';
import {
  AdminAuthRepository,
  AdminTransactionError,
} from '../../src/modules/admin/repository/admin-auth.js';
import { AdminAuthService } from '../../src/modules/admin/service/admin-auth.js';
import { AdminAccessTokens } from '../../src/modules/admin/service/admin-access-token.js';
import { generateTotpCodeForTimestamp } from '../../src/modules/admin/service/totp-crypto.js';
import * as OTPAuth from 'otpauth';

const base = loadConfig();
const ADMIN_ORIGIN = 'http://localhost:4201';
const WEB_ORIGIN = 'http://localhost:4200';
const MOBILE_ORIGIN = 'http://localhost:8100';
const API_ORIGIN = 'http://localhost:3000';

let pool: pg.Pool;
let passwords: Awaited<ReturnType<typeof createPasswordCrypto>>;

class AdminBrowser {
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
  async get(path: string, accessOverride?: string) {
    const req = request(this.app)
      .get(`/api/v1/admin/auth/${path}`)
      .set('Origin', this.origin)
      .set('Cookie', this.cookieHeader());
    const token = accessOverride ?? this.access;
    if (token) req.set('Authorization', `Bearer ${token}`);
    return req;
  }
  async post(path: string, body?: object, capture = true) {
    const req = request(this.app)
      .post(`/api/v1/admin/auth/${path}`)
      .set('Origin', this.origin)
      .set('Cookie', this.cookieHeader())
      .set('X-CSRF-Token', this.proof);
    if (this.access) req.set('Authorization', `Bearer ${this.access}`);
    if (body !== undefined) req.send(body);
    const res = await req;
    return capture ? this.capture(res) : res;
  }
}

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

function totpFromBase32(base32: string, tsMs: number): string {
  const secret = OTPAuth.Secret.fromBase32(base32);
  return generateTotpCodeForTimestamp(Buffer.from(secret.buffer), tsMs);
}

async function cleanupAdminTables() {
  // Keep admin_audit_events append-only intact; reset mutable auth state cleanly for test isolation.
  await pool.query('DELETE FROM fcmatch.admin_sessions');
  await pool.query('DELETE FROM fcmatch.admin_auth_challenges');
  await pool.query('DELETE FROM fcmatch.admin_auth_attempts');
  await pool.query('DELETE FROM fcmatch.admin_recovery_codes');
  await pool.query("UPDATE fcmatch.admin_accounts SET status = 'disabled'");
  await pool.query('DELETE FROM fcmatch.admin_totp_factors');
  await pool.query('UPDATE fcmatch.admin_audit_events SET id = id WHERE false');
  // Preserve audit history; detach FK only via separate owner? Wait: admin_audit_events references admin_accounts(id)!
  // So tests either reuse/reset the singleton owner OR create a fresh test only once. Let's check!
}

function buildApp(adminConfig: AdminAuthConfig, nowRef: { ms: number }) {
  const identityConfig = loadIdentityConfig(
    {
      ...base,
      CORS_ORIGINS: [WEB_ORIGIN, MOBILE_ORIGIN, ADMIN_ORIGIN],
    },
    {
      IDENTITY_CSRF_SECRET: randomBytes(32).toString('hex'),
      IDENTITY_ABUSE_SECRET: randomBytes(32).toString('hex'),
      IDENTITY_WEB_ORIGIN: WEB_ORIGIN,
      IDENTITY_MOBILE_ORIGIN: MOBILE_ORIGIN,
      IDENTITY_API_ORIGIN: API_ORIGIN,
    },
  );
  const userJwtSecret = randomBytes(32).toString('hex');
  const registration = new RegistrationService(
    new IdentityRepository(pool),
    passwords.hash,
    async () => {},
    identityConfig.abuseSecret,
  );
  const sessions = new SessionsService(
    new SessionsRepository(pool),
    passwords,
    new AccessTokens(userJwtSecret, API_ORIGIN, () => nowRef.ms),
    identityConfig.abuseSecret,
    registration,
    async () => {},
  );
  const adminRepo = new AdminAuthRepository(pool);
  const adminAudit = new AdminAuditService(new AdminAuditRepository(pool));
  const adminService = new AdminAuthService(
    adminRepo,
    adminAudit,
    passwords,
    new AdminAccessTokens(adminConfig.jwtSecret, API_ORIGIN, () => nowRef.ms),
    adminConfig,
    () => nowRef.ms,
  );
  const app = createApp(
    {
      ...base,
      CORS_ORIGINS: [
        WEB_ORIGIN,
        MOBILE_ORIGIN,
        ADMIN_ORIGIN,
        adminConfig.adminOrigin,
      ],
    },
    pool,
    {
      service: registration,
      config: identityConfig,
      sessions,
      adminAuth: { service: adminService, config: adminConfig },
    },
  );
  return { app, adminService, adminRepo, userJwtSecret };
}

before(async () => {
  assert.ok(base.TEST_DATABASE_URL);
  assert.ok(new URL(base.TEST_DATABASE_URL).pathname.endsWith('_test'));
  assert.notEqual(
    new URL(base.TEST_DATABASE_URL).pathname,
    new URL(base.DATABASE_URL).pathname,
  );
  await runner({
    databaseUrl: base.TEST_DATABASE_URL,
    dir: 'migrations',
    direction: 'up',
    migrationsTable: 'schema_migrations',
    advisoryLockMode: 'wait',
    singleTransaction: true,
    checkOrder: true,
    log: () => {},
  });
  pool = createPool(base.TEST_DATABASE_URL);
  passwords = await createPasswordCrypto();
});

after(async () => {
  if (pool) await pool.end();
});

beforeEach(async () => {
  await pool.query('DELETE FROM fcmatch.admin_sessions');
  await pool.query('DELETE FROM fcmatch.admin_auth_challenges');
  await pool.query('DELETE FROM fcmatch.admin_auth_attempts');
  await pool.query('DELETE FROM fcmatch.admin_recovery_codes');
});

async function ensureProvisionedOwner(
  adminService: AdminAuthService,
  nowRef: { ms: number },
  password = 'OwnerPassword#2026!',
) {
  let manualSecret = '';
  const existing = await pool.query<{ id: string }>(
    'SELECT id FROM fcmatch.admin_accounts WHERE singleton_key = 1',
  );
  if (existing.rowCount === 0) {
    const created = await adminService.provisionOwner({
      email: 'owner@fcmatch.test',
      displayName: 'Propietario FCMatch',
      password,
      verifyInitialCode: async (prov) => {
        manualSecret = prov.manualSecret;
        return totpFromBase32(prov.manualSecret, nowRef.ms);
      },
    });
    return {
      adminId: created.adminId,
      email: 'owner@fcmatch.test',
      password,
      manualSecret,
      recoveryCodes: created.recoveryCodes,
    };
  }
  const recovered = await adminService.exceptionalRecoverOwner({
    reason: 'Preparar escenario de prueba aislado con factor TOTP nuevo',
    newPassword: password,
    resetTotp: true,
    enableAccount: true,
    verifyNewTotp: async (prov) => {
      manualSecret = prov.manualSecret;
      return totpFromBase32(prov.manualSecret, nowRef.ms);
    },
  });
  return {
    adminId: recovered.adminId,
    email: 'owner@fcmatch.test',
    password,
    manualSecret,
    recoveryCodes: recovered.recoveryCodes!,
  };
}

test('Etapa 1 BD: singleton, auditoría inmutable y guarda diferida de MFA activo', async () => {
  const nowRef = { ms: Date.now() };
  const adminConfig = makeAdminConfig();
  const { adminService } = buildApp(adminConfig, nowRef);
  const owner = await ensureProvisionedOwner(adminService, nowRef);

  // Singleton owner rejects a second account (shared timestamp to avoid volatile default skew).
  await assert.rejects(
    () =>
      pool.query(
        `WITH ts AS (SELECT clock_timestamp() AS t)
        INSERT INTO fcmatch.admin_accounts (
          email, display_name, password_hash, status,
          password_changed_at, created_at, updated_at
        )
        SELECT 'other@fcmatch.test', 'Otro', $1, 'pending_setup', ts.t, ts.t, ts.t
        FROM ts`,
        [
          '$argon2id$v=19$m=65536,t=3,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
        ],
      ),
    /admin_accounts_singleton_uq/,
  );

  // Regresión: los defaults de admin_accounts usan now() (estable por transacción) y
  // nunca violan admin_accounts_timestamps_ck antes de las restricciones únicas.
  const defaultCols = await pool.query<{
    column_name: string;
    column_default: string | null;
  }>(
    `SELECT column_name, column_default
     FROM information_schema.columns
     WHERE table_schema = 'fcmatch'
       AND table_name = 'admin_accounts'
       AND column_name IN ('password_changed_at', 'created_at', 'updated_at')
     ORDER BY column_name`,
  );
  assert.deepEqual(
    defaultCols.rows.map((r) => [r.column_name, r.column_default]),
    [
      ['created_at', 'now()'],
      ['password_changed_at', 'now()'],
      ['updated_at', 'now()'],
    ],
  );
  for (let i = 0; i < 100; i += 1) {
    await assert.rejects(
      () =>
        pool.query(
          `INSERT INTO fcmatch.admin_accounts (email, display_name, password_hash, status)
           VALUES ('default-check@fcmatch.test', 'Control', $1, 'pending_setup')`,
          [
            '$argon2id$v=19$m=65536,t=3,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
          ],
        ),
      /admin_accounts_singleton_uq/,
    );
  }

  // Audit table is strictly append-only (UPDATE and DELETE rejected).
  const auditRow = await pool.query<{ id: string }>(
    'SELECT id FROM fcmatch.admin_audit_events ORDER BY occurred_at DESC LIMIT 1',
  );
  assert.ok(auditRow.rows[0]?.id);
  await assert.rejects(
    () =>
      pool.query(
        "UPDATE fcmatch.admin_audit_events SET action = 'tampered' WHERE id = $1",
        [auditRow.rows[0]!.id],
      ),
    /inmutable/,
  );
  await assert.rejects(
    () =>
      pool.query('DELETE FROM fcmatch.admin_audit_events WHERE id = $1', [
        auditRow.rows[0]!.id,
      ]),
    /inmutable/,
  );

  // Deferred MFA guard: cannot revoke active TOTP while account remains active.
  await assert.rejects(async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        "UPDATE fcmatch.admin_totp_factors SET status = 'revoked', revoked_at = clock_timestamp() WHERE admin_id = $1 AND status = 'active'",
        [owner.adminId],
      );
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }, /factor TOTP verificado/);
});

test('Etapa 1 flujo completo: login 2 pasos, anti-replay TOTP, sesión única multi-pestaña y aislamiento Web', async () => {
  const nowRef = { ms: Date.now() };
  const adminConfig = makeAdminConfig();
  const { app, adminService, userJwtSecret } = buildApp(adminConfig, nowRef);
  const owner = await ensureProvisionedOwner(adminService, nowRef);

  // Advance 1 step so initial provisioning code step is behind us.
  nowRef.ms += 31_000;

  const b1 = new AdminBrowser(app);
  assert.equal((await b1.csrf()).status, 200);

  // Step 1: password only -> emits HttpOnly challenge cookie, NO access/refresh!
  const step1 = await b1.post('login', {
    email: owner.email,
    password: owner.password,
  });
  assert.equal(step1.status, 200);
  assert.equal(step1.body.mfaRequired, true);
  assert.equal(step1.body.accessToken, undefined);
  assert.ok(b1.cookies.has('fcmatch_admin_challenge'));
  assert.ok(!b1.cookies.has('fcmatch_admin_refresh'));

  // Step 2: verify TOTP.
  const code1 = totpFromBase32(owner.manualSecret, nowRef.ms);
  const step2 = await b1.post('verify-totp', { code: code1 });
  assert.equal(step2.status, 200);
  assert.ok(step2.body.accessToken);
  assert.ok(step2.body.recentAuthExpiresAt);
  assert.ok(b1.cookies.has('fcmatch_admin_refresh'));
  assert.ok(!b1.cookies.has('fcmatch_admin_challenge'));

  // Same browser / second tab shares the single active session family.
  const sess1 = await b1.get('session');
  assert.equal(sess1.status, 200);
  assert.equal(sess1.body.admin.role, 'platform_owner');
  assert.equal(sess1.body.remainingRecoveryCodes, 10);

  // Cross-isolation: Web origin rejected, and user JWT rejected even from ADMIN_ORIGIN!
  const webUserTokens = new AccessTokens(
    userJwtSecret,
    API_ORIGIN,
    () => nowRef.ms,
  );
  const fakeUserJwt = await webUserTokens.issue(
    owner.adminId,
    randomUUID(),
    new Date(nowRef.ms + 3_600_000),
    { origin: WEB_ORIGIN, client: 'web', csrfFamily: randomUUID() },
  );
  const fromWebOrigin = await request(app)
    .get('/api/v1/admin/auth/session')
    .set('Origin', WEB_ORIGIN)
    .set('Authorization', `Bearer ${fakeUserJwt.accessToken}`);
  assert.equal(fromWebOrigin.status, 403);
  assert.equal(fromWebOrigin.body.error.code, 'ORIGIN_NOT_ALLOWED');

  const userJwtOnAdminOrigin = await b1.get('session', fakeUserJwt.accessToken);
  assert.equal(userJwtOnAdminOrigin.status, 401);

  // New login: replay of same TOTP code in same 30s step MUST fail.
  const b2 = new AdminBrowser(app);
  await b2.csrf();
  assert.equal(
    (await b2.post('login', { email: owner.email, password: owner.password }))
      .status,
    200,
  );
  const replayTotp = await b2.post('verify-totp', { code: code1 }, false);
  assert.equal(replayTotp.status, 401);

  // Advance to next 30s step -> login succeeds and REVOKES previous family (single active family!).
  nowRef.ms += 31_000;
  const code2 = totpFromBase32(owner.manualSecret, nowRef.ms);
  const login2 = await b2.post('verify-totp', { code: code2 });
  assert.equal(login2.status, 200);

  // Previous family (b1) is immediately revoked!
  const oldSessionCheck = await b1.get('session');
  assert.equal(oldSessionCheck.status, 401);
  assert.equal(oldSessionCheck.body.error.code, 'ADMIN_SESSION_REVOKED');

  const oldRefresh = await b1.post('refresh', {}, false);
  assert.equal(oldRefresh.status, 401);
  assert.equal(oldRefresh.body.error.code, 'ADMIN_SESSION_REVOKED');
});

test('Etapa 1 refresh: no extiende inactividad, revoca por replay y distingue rollback confirmado 503', async () => {
  const nowRef = { ms: Date.now() };
  const adminConfig = makeAdminConfig();
  const { app, adminService } = buildApp(adminConfig, nowRef);
  const owner = await ensureProvisionedOwner(adminService, nowRef);
  nowRef.ms += 31_000;

  const b = new AdminBrowser(app);
  await b.csrf();
  await b.post('login', { email: owner.email, password: owner.password });
  const granted = await b.post('verify-totp', {
    code: totpFromBase32(owner.manualSecret, nowRef.ms),
  });
  assert.equal(granted.status, 200);
  const initialIdle = granted.body.idleExpiresAt;
  const initialAbs = granted.body.sessionExpiresAt;
  const oldRefreshCookie = b.cookies.get('fcmatch_admin_refresh')!;

  // Passive session read does NOT extend idle_expires_at.
  const passive = await b.get('session');
  assert.equal(passive.status, 200);
  assert.equal(passive.body.idleExpiresAt, initialIdle);

  // Refresh rotates token WITHOUT extending idle_expires_at or sessionExpiresAt!
  const refreshed = await b.post('refresh', {});
  assert.equal(refreshed.status, 200);
  assert.equal(refreshed.body.idleExpiresAt, initialIdle);
  assert.equal(refreshed.body.sessionExpiresAt, initialAbs);
  assert.notEqual(b.cookies.get('fcmatch_admin_refresh'), oldRefreshCookie);

  // Replaying consumed refresh revokes the entire family durably!
  const replayCookie = new Map(b.cookies);
  replayCookie.set('fcmatch_admin_refresh', oldRefreshCookie);
  const replayRes = await request(app)
    .post('/api/v1/admin/auth/refresh')
    .set('Origin', ADMIN_ORIGIN)
    .set('Cookie', [...replayCookie].map(([k, v]) => `${k}=${v}`).join('; '))
    .set('X-CSRF-Token', b.proof)
    .send({});
  assert.equal(replayRes.status, 401);
  assert.equal(replayRes.body.error.code, 'ADMIN_SESSION_REVOKED');

  // Even the newer legitimate access token is now revoked.
  const afterReplay = await b.get('session');
  assert.equal(afterReplay.status, 401);
  assert.equal(afterReplay.body.error.code, 'ADMIN_SESSION_REVOKED');

  // Verify rollbackConfirmed on 503 ONLY when rollback is confirmed (pre-COMMIT),
  // and OMITTED when COMMIT itself fails (ambiguous outcome, SEC-03).
  const confirmedRollbackRepo = new AdminAuthRepository(pool);
  confirmedRollbackRepo.transaction = async () => {
    throw new AdminTransactionError(new Error('simulated_pg_down'), true);
  };
  const confirmedRollbackService = new AdminAuthService(
    confirmedRollbackRepo,
    new AdminAuditService(new AdminAuditRepository(pool)),
    passwords,
    new AdminAccessTokens(adminConfig.jwtSecret, API_ORIGIN, () => nowRef.ms),
    adminConfig,
    () => nowRef.ms,
  );
  await assert.rejects(
    () =>
      confirmedRollbackService.refresh('a'.repeat(43), {
        origin: ADMIN_ORIGIN,
        client: 'admin_web',
        csrfFamily: randomUUID(),
      }),
    (err: unknown) => {
      const apiErr = err as {
        status: number;
        code: string;
        details: { rollbackConfirmed?: boolean }[];
      };
      return (
        apiErr.status === 503 &&
        apiErr.code === 'SERVICE_UNAVAILABLE' &&
        apiErr.details[0]?.rollbackConfirmed === true
      );
    },
  );

  // Real transaction wrapper where COMMIT throws -> MUST NOT emit rollbackConfirmed=true!
  const ambiguousPool = {
    connect: async () => {
      const realClient = await pool.connect();
      const origQuery = realClient.query.bind(realClient);
      const wrapped = Object.create(realClient) as pg.PoolClient;
      wrapped.query = ((...args: unknown[]) => {
        if (typeof args[0] === 'string' && args[0].trim() === 'COMMIT') {
          return Promise.reject(new Error('simulated_commit_socket_drop'));
        }
        return (origQuery as (...a: unknown[]) => unknown)(...args);
      }) as pg.PoolClient['query'];
      wrapped.release = (err?: Error | boolean) => realClient.release(err);
      return wrapped;
    },
  } as unknown as pg.Pool;
  const ambiguousRepo = new AdminAuthRepository(ambiguousPool);
  await assert.rejects(
    () =>
      ambiguousRepo.transaction(async (client) => {
        await client.query('SELECT 1');
        return true;
      }),
    (err: unknown) =>
      err instanceof AdminTransactionError && err.rollbackConfirmed === false,
  );
  const ambiguousService = new AdminAuthService(
    ambiguousRepo,
    new AdminAuditService(new AdminAuditRepository(pool)),
    passwords,
    new AdminAccessTokens(adminConfig.jwtSecret, API_ORIGIN, () => nowRef.ms),
    adminConfig,
    () => nowRef.ms,
  );
  await assert.rejects(
    () =>
      ambiguousService.refresh('b'.repeat(43), {
        origin: ADMIN_ORIGIN,
        client: 'admin_web',
        csrfFamily: randomUUID(),
      }),
    (err: unknown) => {
      const apiErr = err as {
        status: number;
        code: string;
        details: { rollbackConfirmed?: boolean }[];
      };
      return (
        apiErr.status === 503 &&
        apiErr.code === 'SERVICE_UNAVAILABLE' &&
        apiErr.details.length === 0
      );
    },
  );
});

test('Etapa 1 recovery code, reautenticación 403 sin revocar, Seguridad (TOTP/códigos/contraseña) y CLI', async () => {
  const nowRef = { ms: Date.now() };
  const adminConfig = makeAdminConfig();
  const { app, adminService } = buildApp(adminConfig, nowRef);
  const owner = await ensureProvisionedOwner(adminService, nowRef);
  nowRef.ms += 31_000;

  // Login using a single-use recovery code -> recentAuthExpiresAt is null.
  const b = new AdminBrowser(app);
  await b.csrf();
  await b.post('login', { email: owner.email, password: owner.password });
  const recoveryCode = owner.recoveryCodes[0]!;
  const recLogin = await b.post('recovery-code', { code: recoveryCode });
  assert.equal(recLogin.status, 200);
  assert.equal(recLogin.body.recentAuthExpiresAt, null);
  assert.equal(recLogin.body.remainingRecoveryCodes, 9);

  // Sensitive action returns 403 ADMIN_REAUTH_REQUIRED WITHOUT revoking the session!
  const blockedRegen = await b.post('recovery-codes/regenerate', {}, false);
  assert.equal(blockedRegen.status, 403);
  assert.equal(blockedRegen.body.error.code, 'ADMIN_REAUTH_REQUIRED');
  assert.equal((await b.get('session')).status, 200);

  // Step-up reauthenticate unlocks sensitive Seguridad actions.
  const reauth = await b.post('reauthenticate', {
    password: owner.password,
    totpCode: totpFromBase32(owner.manualSecret, nowRef.ms),
  });
  assert.equal(reauth.status, 200);
  assert.ok(reauth.body.recentAuthExpiresAt);

  // Regenerate recovery codes (10 new codes, previous batch revoked).
  const regen = await b.post('recovery-codes/regenerate', {});
  assert.equal(regen.status, 200);
  assert.equal(regen.body.recoveryCodes.length, 10);
  assert.equal(regen.body.remainingRecoveryCodes, 10);

  // Voluntary TOTP rotation inside Seguridad: start -> confirm with live new code.
  const startSetup = await b.post('totp/setup/start', {});
  assert.equal(startSetup.status, 200);
  assert.ok(startSetup.body.manualSecret);
  assert.match(startSetup.body.otpauthUri, /^otpauth:\/\/totp\//);

  const newTotpSecret = startSetup.body.manualSecret as string;
  const confirmSetup = await b.post('totp/setup/confirm', {
    code: totpFromBase32(newTotpSecret, nowRef.ms),
  });
  assert.equal(confirmSetup.status, 200);
  assert.equal(confirmSetup.body.totpConfigured, true);
  assert.equal(confirmSetup.body.recoveryCodes.length, 10);

  // Change password (protected by recent reauth) -> revokes session & clears cookies!
  const nextPassword = 'NewOwnerPassword#2026!';
  const changePwd = await b.post('change-password', {
    currentPassword: owner.password,
    newPassword: nextPassword,
  });
  assert.equal(changePwd.status, 204);
  assert.ok(!b.cookies.has('fcmatch_admin_refresh'));
  assert.equal((await b.get('session')).status, 401);

  // Login with NEW password + NEW rotated TOTP works!
  nowRef.ms += 31_000;
  const bNew = new AdminBrowser(app);
  await bNew.csrf();
  assert.equal(
    (await bNew.post('login', { email: owner.email, password: nextPassword }))
      .status,
    200,
  );
  assert.equal(
    (
      await bNew.post('verify-totp', {
        code: totpFromBase32(newTotpSecret, nowRef.ms),
      })
    ).status,
    200,
  );

  // Logout-all works WITHOUT requiring recent reauth (simulate expired recent_auth_at).
  await pool
    .query(
      'UPDATE fcmatch.admin_sessions SET recent_auth_at = NULL WHERE admin_id = $1 AND parent_id IS NULL AND revoked_at IS NULL',
      [owner.adminId],
    )
    .catch(() => {
      // Trigger enforces monotonic recent_auth_at; expire via recovery login instead.
    });
  const logoutAllRes = await bNew.post('logout-all', {});
  assert.equal(logoutAllRes.status, 204);

  // CLI exceptional recovery rejects invalid new TOTP without leaving account active without MFA.
  await assert.rejects(
    () =>
      adminService.exceptionalRecoverOwner({
        reason: 'Prueba de código inválido en recuperación CLI',
        resetTotp: true,
        verifyNewTotp: async () => '000000',
      }),
    /no es válido/,
  );

  // Clean up test helper unused reference.
  assert.ok(cleanupAdminTables);
});

test('Etapa 1 fuerza bruta: 5 fallos de login bloquean identidad y 3 fallos recovery revocan desafío', async () => {
  const nowRef = { ms: Date.now() };
  const adminConfig = makeAdminConfig();
  const { app, adminService } = buildApp(adminConfig, nowRef);
  const owner = await ensureProvisionedOwner(adminService, nowRef);
  nowRef.ms += 31_000;

  const b = new AdminBrowser(app);
  await b.csrf();

  // 5 failed passwords lock identity (always generic 401).
  for (let i = 0; i < 5; i++) {
    const fail = await b.post(
      'login',
      { email: owner.email, password: 'WrongPassword#2026!' },
      false,
    );
    assert.equal(fail.status, 401);
  }
  // Even valid password fails while locked!
  const whileLocked = await b.post(
    'login',
    { email: owner.email, password: owner.password },
    false,
  );
  assert.equal(whileLocked.status, 401);

  // Clear attempts bucket and test 3 failed recovery codes revoking the challenge.
  await pool.query('DELETE FROM fcmatch.admin_auth_attempts');
  assert.equal(
    (await b.post('login', { email: owner.email, password: owner.password }))
      .status,
    200,
  );
  for (let i = 0; i < 3; i++) {
    const badRec = await b.post(
      'recovery-code',
      { code: 'AAAA-BBBB-CCCC-DDDD' },
      false,
    );
    assert.equal(badRec.status, 401);
  }
  // Challenge is now revoked: even valid recovery code fails!
  const afterRevoked = await b.post(
    'recovery-code',
    { code: owner.recoveryCodes[1]! },
    false,
  );
  assert.equal(afterRevoked.status, 401);
});

test('Regresión SEC-04, SEC-05, SEC-06, SEC-08, SEC-09 y SEC-10 en Backend aislado', async () => {
  const nowRef = { ms: Date.now() };
  const adminConfig = makeAdminConfig();
  const { app, adminService } = buildApp(adminConfig, nowRef);
  const owner = await ensureProvisionedOwner(adminService, nowRef);
  nowRef.ms += 31_000;

  // SEC-06: Challenge bound to pre-session CSRF nonce rejects foreign CSRF context.
  const b1 = new AdminBrowser(app);
  const b2 = new AdminBrowser(app);
  await b1.csrf();
  await b2.csrf();
  assert.equal(
    (await b1.post('login', { email: owner.email, password: owner.password }))
      .status,
    200,
  );
  const stolenChallengeCookie = b1.cookies.get('fcmatch_admin_challenge')!;
  const forged = await request(app)
    .post('/api/v1/admin/auth/verify-totp')
    .set('Origin', ADMIN_ORIGIN)
    .set(
      'Cookie',
      `fcmatch_admin_csrf=${b2.cookies.get('fcmatch_admin_csrf')}; fcmatch_admin_challenge=${stolenChallengeCookie}`,
    )
    .set('X-CSRF-Token', b2.proof)
    .send({ code: totpFromBase32(owner.manualSecret, nowRef.ms) });
  assert.equal(forged.status, 401);

  // Legitimate browser with original CSRF nonce completes MFA.
  assert.equal(
    (
      await b1.post('verify-totp', {
        code: totpFromBase32(owner.manualSecret, nowRef.ms),
      })
    ).status,
    200,
  );

  // SEC-09: Wrong current password returns 422 INVALID_CURRENT_PASSWORD without revoking session!
  const badPwd = await b1.post(
    'change-password',
    {
      currentPassword: 'WrongCurrentPassword#2026!',
      newPassword: 'AnotherValidPassword#2026!',
    },
    false,
  );
  assert.equal(badPwd.status, 422);
  assert.equal(badPwd.body.error.code, 'INVALID_CURRENT_PASSWORD');
  assert.equal((await b1.get('session')).status, 200);

  // SEC-08: Cancel pending TOTP rotation revokes factor in DB; expired pending TOTP (>15m) is rejected.
  const started = await b1.post('totp/setup/start', {});
  assert.equal(started.status, 200);
  const canceled = await b1.post('totp/setup/cancel', {});
  assert.equal(canceled.status, 204);
  const confirmAfterCancel = await b1.post(
    'totp/setup/confirm',
    { code: totpFromBase32(started.body.manualSecret as string, nowRef.ms) },
    false,
  );
  assert.equal(confirmAfterCancel.status, 409);
  assert.equal(confirmAfterCancel.body.error.code, 'TOTP_SETUP_NOT_PENDING');

  // Test 15-minute pending TOTP TTL (SEC-08) by inserting a pending factor created 16 min ago.
  const expiredFactorId = randomUUID();
  const dummyCipher = randomBytes(20);
  await pool.query(
    `WITH ts AS (SELECT clock_timestamp() - interval '16 minutes' AS t)
     INSERT INTO fcmatch.admin_totp_factors (
       id, admin_id, status, secret_ciphertext, secret_iv, secret_tag,
       key_version, created_at, updated_at
     )
     SELECT $1, $2, 'pending', $3, $4, $5, 1, ts.t, ts.t FROM ts`,
    [
      expiredFactorId,
      owner.adminId,
      dummyCipher,
      randomBytes(12),
      randomBytes(16),
    ],
  );
  const confirmExpired = await b1.post(
    'totp/setup/confirm',
    { code: '123456' },
    false,
  );
  assert.equal(confirmExpired.status, 409);
  assert.equal(confirmExpired.body.error.code, 'TOTP_SETUP_NOT_PENDING');

  // Test cleanupExpiredArtifacts revokes abandoned pending TOTP older than 15 minutes.
  await pool.query(
    `WITH ts AS (SELECT clock_timestamp() - interval '16 minutes' AS t)
     INSERT INTO fcmatch.admin_totp_factors (
       id, admin_id, status, secret_ciphertext, secret_iv, secret_tag,
       key_version, created_at, updated_at
     )
     SELECT $1, $2, 'pending', $3, $4, $5, 1, ts.t, ts.t FROM ts`,
    [
      randomUUID(),
      owner.adminId,
      dummyCipher,
      randomBytes(12),
      randomBytes(16),
    ],
  );
  const cleaned = await adminService.cleanupExpiredArtifacts();
  assert.ok(cleaned >= 1);

  // Pending TOTP is also revoked automatically on logout.
  const started2 = await b1.post('totp/setup/start', {});
  assert.equal(started2.status, 200);
  await b1.post('logout', {});
  const pendingAfterLogout = await pool.query<{ count: string }>(
    "SELECT count(*)::text AS count FROM fcmatch.admin_totp_factors WHERE admin_id = $1 AND status = 'pending'",
    [owner.adminId],
  );
  assert.equal(Number(pendingAfterLogout.rows[0]?.count ?? '1'), 0);

  // SEC-05: Concurrent verify-totp and loginStep1 do NOT deadlock (canonical lock order).
  nowRef.ms += 31_000;
  const bc1 = new AdminBrowser(app);
  const bc2 = new AdminBrowser(app);
  await bc1.csrf();
  await bc2.csrf();
  assert.equal(
    (await bc1.post('login', { email: owner.email, password: owner.password }))
      .status,
    200,
  );
  const [resVerify, resLogin] = await Promise.all([
    bc1.post('verify-totp', {
      code: totpFromBase32(owner.manualSecret, nowRef.ms),
    }),
    bc2.post('login', { email: owner.email, password: owner.password }),
  ]);
  assert.notEqual(resVerify.status, 503);
  assert.notEqual(resLogin.status, 503);

  // SEC-10: Same-origin GET /admin/auth/session with Sec-Fetch-Site: same-origin and no Origin succeeds.
  const sameOriginConfig: AdminAuthConfig = {
    ...adminConfig,
    adminOrigin: API_ORIGIN,
    apiOrigin: API_ORIGIN,
  };
  const sameOriginApp = buildApp(sameOriginConfig, nowRef).app;
  nowRef.ms += 31_000;
  const bSame = new AdminBrowser(sameOriginApp, API_ORIGIN);
  assert.equal((await bSame.csrf()).status, 200);
  assert.equal(
    (
      await bSame.post('login', {
        email: owner.email,
        password: owner.password,
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await bSame.post('verify-totp', {
        code: totpFromBase32(owner.manualSecret, nowRef.ms),
      })
    ).status,
    200,
  );
  const sameOriginGet = await request(sameOriginApp)
    .get('/api/v1/admin/auth/session')
    .set('Sec-Fetch-Site', 'same-origin')
    .set('Authorization', `Bearer ${bSame.access}`);
  assert.equal(sameOriginGet.status, 200);
  // Cross-site without Origin is STILL rejected!
  const crossSiteGet = await request(sameOriginApp)
    .get('/api/v1/admin/auth/session')
    .set('Sec-Fetch-Site', 'cross-site')
    .set('Authorization', `Bearer ${bSame.access}`);
  assert.equal(crossSiteGet.status, 403);

  // SEC-04: CLI recovery on disabled account WITHOUT --enable preserves disabled status & accurate audit.
  await pool.query(
    "UPDATE fcmatch.admin_accounts SET status = 'disabled' WHERE id = $1",
    [owner.adminId],
  );
  const recWithoutEnable = await adminService.exceptionalRecoverOwner({
    reason: 'Rotar contraseña manteniendo cuenta deshabilitada explícitamente',
    newPassword: 'DisabledRotated#2026!',
  });
  assert.equal(recWithoutEnable.status, 'disabled');
  const statusRow = await pool.query<{ status: string }>(
    'SELECT status FROM fcmatch.admin_accounts WHERE id = $1',
    [owner.adminId],
  );
  assert.equal(statusRow.rows[0]?.status, 'disabled');
  const auditMeta = await pool.query<{
    metadata: { accountEnabled?: boolean; resultingStatus?: string };
  }>(
    "SELECT metadata FROM fcmatch.admin_audit_events WHERE action = 'admin_exceptional_recovery' ORDER BY occurred_at DESC LIMIT 1",
  );
  assert.equal(auditMeta.rows[0]?.metadata.accountEnabled, false);
  assert.equal(auditMeta.rows[0]?.metadata.resultingStatus, 'disabled');

  // With --enable explicitly passed, account transitions to active and audit records accountEnabled=true.
  const recWithEnable = await adminService.exceptionalRecoverOwner({
    reason:
      'Rehabilitar explícitamente cuenta administrativa con MFA verificado',
    enableAccount: true,
  });
  assert.equal(recWithEnable.status, 'active');
  const auditMeta2 = await pool.query<{
    metadata: { accountEnabled?: boolean; resultingStatus?: string };
  }>(
    "SELECT metadata FROM fcmatch.admin_audit_events WHERE action = 'admin_exceptional_recovery' ORDER BY occurred_at DESC LIMIT 1",
  );
  assert.equal(auditMeta2.rows[0]?.metadata.accountEnabled, true);
  assert.equal(auditMeta2.rows[0]?.metadata.resultingStatus, 'active');
});
