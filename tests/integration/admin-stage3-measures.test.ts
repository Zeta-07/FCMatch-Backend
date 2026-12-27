import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import { runner } from 'node-pg-migrate';
import type pg from 'pg';
import type { Express } from 'express';
import * as OTPAuth from 'otpauth';
import { createPool } from '../../src/shared/db/pool.js';
import { loadConfig } from '../../src/shared/config/env.js';
import { loadIdentityConfig } from '../../src/shared/config/identity.js';
import type { AdminAuthConfig } from '../../src/shared/config/admin-auth.js';
import type { AvatarStorage } from '../../src/shared/storage/avatars.js';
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
import { FriendsRepository } from '../../src/modules/friends/repository/friends.js';
import { FriendsService } from '../../src/modules/friends/service/friends.js';
import { SafetyRepository } from '../../src/modules/safety/repository/safety.js';
import { SafetyService } from '../../src/modules/safety/service/safety.js';
import {
  ContentModerationService,
  MODERATED_LEAGUE_NAME,
  MODERATED_TOURNAMENT_DESCRIPTION,
  MODERATED_TOURNAMENT_NAME,
} from '../../src/modules/safety/service/content-moderation.js';
import { loadSocialLimitsConfig } from '../../src/shared/config/social.js';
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
import { generateTotpCodeForTimestamp } from '../../src/modules/admin/service/totp-crypto.js';

const base = loadConfig();
const ADMIN_ORIGIN = 'http://localhost:4201';
const WEB_ORIGIN = 'http://localhost:4200';
const MOBILE_ORIGIN = 'http://localhost:8100';
const API_ORIGIN = 'http://localhost:3000';
const SUPPORT_EMAIL = 'soporte@fcmatch.test';

let pool: pg.Pool;
let passwords: Awaited<ReturnType<typeof createPasswordCrypto>>;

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
  async get(path: string) {
    return request(this.app)
      .get(`/api/v1/admin${path}`)
      .set('Origin', this.origin)
      .set('Cookie', this.cookieHeader())
      .set('Authorization', `Bearer ${this.access}`);
  }
  async post(path: string, body?: object, headers?: Record<string, string>) {
    const req = request(this.app)
      .post(`/api/v1/admin${path}`)
      .set('Origin', this.origin)
      .set('Cookie', this.cookieHeader())
      .set('X-CSRF-Token', this.proof)
      .set('Authorization', `Bearer ${this.access}`);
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
  async csrf() {
    return this.capture(
      await request(this.app)
        .get('/api/v1/auth/csrf')
        .set('Origin', this.origin)
        .set('Cookie', this.cookieHeader()),
    );
  }
  async login(email: string, password: string) {
    await this.csrf();
    return this.capture(
      await request(this.app)
        .post('/api/v1/auth/login')
        .set('Origin', this.origin)
        .set('Cookie', this.cookieHeader())
        .set('X-CSRF-Token', this.proof)
        .send({ email, password }),
    );
  }
  async get(path: string, headers: Record<string, string> = {}) {
    const req = request(this.app)
      .get(`/api/v1${path}`)
      .set('Origin', this.origin)
      .set('Cookie', this.cookieHeader());
    if (this.access) req.set('Authorization', `Bearer ${this.access}`);
    for (const [k, v] of Object.entries(headers)) req.set(k, v);
    return req;
  }
  async post(
    path: string,
    body?: object,
    headers: Record<string, string> = {},
  ) {
    if (!this.proof) await this.csrf();
    const req = request(this.app)
      .post(`/api/v1${path}`)
      .set('Origin', this.origin)
      .set('Cookie', this.cookieHeader())
      .set('X-CSRF-Token', this.proof);
    if (this.access) req.set('Authorization', `Bearer ${this.access}`);
    for (const [k, v] of Object.entries(headers)) req.set(k, v);
    if (body !== undefined) req.send(body);
    return this.capture(await req);
  }
  async patch(path: string, body?: object) {
    if (!this.proof) await this.csrf();
    const req = request(this.app)
      .patch(`/api/v1${path}`)
      .set('Origin', this.origin)
      .set('Cookie', this.cookieHeader())
      .set('X-CSRF-Token', this.proof);
    if (this.access) req.set('Authorization', `Bearer ${this.access}`);
    if (body !== undefined) req.send(body);
    return this.capture(await req);
  }
  async put(path: string, body?: object) {
    if (!this.proof) await this.csrf();
    const req = request(this.app)
      .put(`/api/v1${path}`)
      .set('Origin', this.origin)
      .set('Cookie', this.cookieHeader())
      .set('X-CSRF-Token', this.proof);
    if (this.access) req.set('Authorization', `Bearer ${this.access}`);
    if (body !== undefined) req.send(body);
    return this.capture(await req);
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

async function setupStack(initialNowMs = Date.now()) {
  const nowRef = { ms: initialNowMs - 30_000 };
  const signedAvatarKeys: string[] = [];
  const fakeAvatarStorage = {
    put: async () => {},
    remove: async () => {},
    sign: async (key: string) => {
      signedAvatarKeys.push(key);
      return {
        url: `https://storage.fcmatch.test/${key}?sig=ok`,
        expiresAt: new Date(nowRef.ms + 300_000).toISOString(),
      };
    },
  } as unknown as AvatarStorage;

  const appConfig = {
    ...base,
    CORS_ORIGINS: [WEB_ORIGIN, MOBILE_ORIGIN, ADMIN_ORIGIN],
    STORAGE_PROVIDER: 'disabled' as const,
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

  const mail = async () => {};
  const reg = new RegistrationService(
    new IdentityRepository(pool),
    passwords.hash,
    mail,
    identityConfig.abuseSecret,
  );
  const sessionsRepo = new SessionsRepository(pool);
  const sessions = new SessionsService(
    sessionsRepo,
    passwords,
    new AccessTokens(jwtSecret, API_ORIGIN, () => nowRef.ms),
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
  const profiles = new ProfilesService(
    new ProfilesRepository(pool),
    sessions,
    reg,
    fakeAvatarStorage,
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
  const matches = new MatchesService(
    new MatchesRepository(pool),
    sessions,
    tournaments,
    null,
  );
  tournaments.configureCompetition(matches);

  const limits = loadSocialLimitsConfig();
  const friends = new FriendsService(
    new FriendsRepository(pool),
    sessions,
    fakeAvatarStorage,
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
    fakeAvatarStorage,
    limits,
  );
  invitations.setContentModeration(contentModeration);

  const audit = new AdminAuditService(new AdminAuditRepository(pool));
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
    fakeAvatarStorage,
    measuresService,
  );
  const consoleService = new AdminConsoleService(
    new AdminReadRepository(),
    authService,
    adminConfig,
    appConfig,
    fakeAvatarStorage,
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
    },
  });

  let manualSecret = '';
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
  const totpSecret = Buffer.from(
    OTPAuth.Secret.fromBase32(manualSecret).buffer,
  );
  nowRef.ms += 30_000;

  const admin = new AdminClient(app);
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

  return {
    app,
    admin,
    nowRef,
    totpSecret,
    recoveryCodes: provisioned.recoveryCodes,
    signedAvatarKeys,
    casesService,
    measuresService,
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

async function createOpenTournamentWithMembers(
  organizer: Awaited<ReturnType<typeof seedPlayer>>,
  extras: Array<Awaited<ReturnType<typeof seedPlayer>>>,
  options: { name?: string; description?: string; start?: boolean } = {},
) {
  const createRes = await organizer.client.post('/tournaments', {
    name: options.name ?? 'Copa Etapa Tres',
    description: options.description ?? 'Descripción inicial del torneo.',
    format: 'knockout',
    maxParticipants: 8,
    publication: 'open',
  });
  assert.equal(createRes.status, 201, JSON.stringify(createRes.body));
  const tournamentId = createRes.body.id as string;
  const inviteCode = createRes.body.inviteCode as string;
  if (options.start) {
    const orgJoin = await organizer.client.post(
      `/tournaments/${tournamentId}/join`,
      { code: inviteCode },
    );
    assert.equal(orgJoin.status, 200, JSON.stringify(orgJoin.body));
  }
  for (const player of extras) {
    const joinRes = await player.client.post(
      `/tournaments/${tournamentId}/join`,
      {
        code: inviteCode,
      },
    );
    assert.equal(joinRes.status, 200, JSON.stringify(joinRes.body));
  }
  if (options.start) {
    const startRes = await organizer.client.post(
      `/tournaments/${tournamentId}/start`,
      {},
    );
    assert.equal(startRes.status, 200, JSON.stringify(startRes.body));
  }
  return { tournamentId, inviteCode };
}

before(async () => {
  const url = base.TEST_DATABASE_URL ?? base.DATABASE_URL;
  pool = createPool(url);
  await runner({
    databaseUrl: url,
    dir: 'migrations',
    direction: 'up',
    migrationsTable: 'schema_migrations',
    advisoryLockMode: 'wait',
    singleTransaction: true,
    checkOrder: true,
    log: () => {},
  });
  passwords = await createPasswordCrypto();
});

async function resetDatabase() {
  await pool.query(`
    TRUNCATE TABLE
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
      fcmatch.sessions,
      fcmatch.users
    RESTART IDENTITY CASCADE
  `);
}

beforeEach(resetDatabase);

after(async () => {
  await pool.end();
});

test('Etapa 3: reautenticación reciente sin revocar sesión, Idempotency-Key obligatoria y prevención de duplicados', async () => {
  const { app, nowRef, totpSecret, recoveryCodes } = await setupStack();
  const target = await seedPlayer(app, 'JugadorIdem01');

  // Iniciar sesión con código de recuperación -> sesión válida pero sin recent_auth (recentAuthExpiresAt = null)
  const admin = new AdminClient(app);
  await admin.csrf();
  const s1 = await admin.post('/auth/login', {
    email: 'owner@fcmatch.test',
    password: 'OwnerStrongPassword!2026',
  });
  assert.equal(s1.status, 200);
  const s2 = await admin.post('/auth/recovery-code', {
    code: recoveryCodes[0]!,
  });
  assert.equal(s2.status, 200);
  assert.equal(s2.body.recentAuthExpiresAt, null);

  // 1) Sin Idempotency-Key -> 422
  const missingKey = await admin.post(`/users/${target.id}/suspensions`, {
    mode: 'restricted',
    durationPreset: '24h',
    reason: 'Motivo de prueba sin clave de idempotencia.',
    confirm: true,
  });
  assert.equal(missingKey.status, 422);

  // 2) Sin reautenticación reciente -> 403 ADMIN_REAUTH_REQUIRED sin revocar sesión
  const stale = await admin.post(
    `/users/${target.id}/suspensions`,
    {
      mode: 'restricted',
      durationPreset: '24h',
      reason: 'Intento sin reautenticación reciente.',
      confirm: true,
    },
    { 'Idempotency-Key': 'idem-reauth-0001' },
  );
  assert.equal(stale.status, 403);
  assert.equal(stale.body.error.code, 'ADMIN_REAUTH_REQUIRED');

  // La sesión sigue activa (GET /dashboard devuelve 200)
  const stillAlive = await admin.get('/dashboard');
  assert.equal(stillAlive.status, 200);

  // Avanzar un paso TOTP determinista para reautenticar sin colisión anti-replay
  nowRef.ms += 30_000;
  const reauth = await admin.post('/auth/reauthenticate', {
    password: 'OwnerStrongPassword!2026',
    totpCode: generateTotpCodeForTimestamp(totpSecret, nowRef.ms),
  });
  assert.equal(reauth.status, 200);

  const payload = {
    mode: 'restricted',
    durationPreset: '24h',
    reason: 'Suspensión restringida verificada por idempotencia.',
    confirm: true,
  };
  const first = await admin.post(`/users/${target.id}/suspensions`, payload, {
    'Idempotency-Key': 'idem-susp-0001',
  });
  assert.equal(first.status, 201);
  assert.match(first.body.measureRef, /^M-\d+$/);

  // 3) Replay idéntico con misma Idempotency-Key -> mismo resultado sin duplicar
  const replay = await admin.post(`/users/${target.id}/suspensions`, payload, {
    'Idempotency-Key': 'idem-susp-0001',
  });
  assert.equal(replay.status, 201);
  assert.equal(replay.body.id, first.body.id);

  // 4) Misma Idempotency-Key con payload diferente -> 409 IDEMPOTENCY_KEY_CONFLICT
  const conflictKey = await admin.post(
    `/users/${target.id}/suspensions`,
    { ...payload, durationPreset: '3d' },
    { 'Idempotency-Key': 'idem-susp-0001' },
  );
  assert.equal(conflictKey.status, 409);
  assert.equal(conflictKey.body.error.code, 'IDEMPOTENCY_KEY_REUSED');

  // 5) Nueva Idempotency-Key mientras ya hay medida activa -> 409 ACTIVE_MEASURE_EXISTS
  const dup = await admin.post(`/users/${target.id}/suspensions`, payload, {
    'Idempotency-Key': 'idem-susp-0002',
  });
  assert.equal(dup.status, 409);
  assert.equal(dup.body.error.code, 'ACCOUNT_MEASURE_ALREADY_ACTIVE');

  // 6) Levantamiento sin Idempotency-Key -> 422; con clave -> 200
  const liftMissing = await admin.post(
    `/users/${target.id}/suspensions/${first.body.id}/lift`,
    { reason: 'Intento sin cabecera idempotencia.', confirm: true },
  );
  assert.equal(liftMissing.status, 422);

  const lifted = await admin.post(
    `/users/${target.id}/suspensions/${first.body.id}/lift`,
    { reason: 'Levantamiento verificado en prueba.', confirm: true },
    { 'Idempotency-Key': 'idem-lift-0001' },
  );
  assert.equal(lifted.status, 200);
  assert.equal(lifted.body.status, 'lifted');
});

test('Etapa 3: matriz completa restricted (preserva compromisos, bloquea nuevas acciones y targets) + comunicación neutra y expiración determinista', async () => {
  const { app, admin, nowRef } = await setupStack();
  const restrictedUser = await seedPlayer(app, 'JugadorRest01', {
    leagueName: 'Liga Rest',
  });
  const peer = await seedPlayer(app, 'JugadorPeer02');
  const other = await seedPlayer(app, 'JugadorPeer03');
  const extras = [];
  for (let i = 4; i <= 9; i++) {
    extras.push(await seedPlayer(app, `JugadorEx0${i}`));
  }

  // Crear torneo en borrador propio de restrictedUser y un torneo abierto donde organiza
  const draftRes = await restrictedUser.client.post('/tournaments', {
    name: 'Borrador Propio',
    format: 'knockout',
    maxParticipants: 8,
    publication: 'draft',
  });
  assert.equal(draftRes.status, 201);
  const draftId = draftRes.body.id as string;

  const { tournamentId: ownOpenId } = await createOpenTournamentWithMembers(
    restrictedUser,
    [restrictedUser, peer, other, ...extras.slice(0, 5)],
    { name: 'Torneo Propio Abierto', start: false },
  );

  // Crear torneo abierto de peer para probar bloqueo de join/transfer/collaborator/invitation
  const { tournamentId: peerOpenId, inviteCode: peerCode } =
    await createOpenTournamentWithMembers(peer, [other], {
      name: 'Torneo de Peer',
      start: false,
    });

  // Hacer amigos a peer y restrictedUser ANTES de la restricción para probar invitaciones previas
  const fr1 = await peer.client.post('/friends/requests', {
    targetPublicId: restrictedUser.publicId,
  });
  assert.equal(fr1.status, 201);
  const frAcc = await restrictedUser.client.post(
    `/friends/requests/${fr1.body.id}/accept`,
    {},
  );
  assert.equal(frAcc.status, 200);

  // Enviar invitación a torneo de peer ANTES de restringir
  const invPre = await peer.client.post(
    `/tournaments/${peerOpenId}/invitations`,
    { targetPublicId: restrictedUser.publicId },
  );
  assert.equal(invPre.status, 201);
  const invitationId = invPre.body.id as string;

  // Solicitud de amistad entrante de other ANTES de restringir
  const incomingFr = await other.client.post('/friends/requests', {
    targetPublicId: restrictedUser.publicId,
  });
  assert.equal(incomingFr.status, 201);
  const incomingFrId = incomingFr.body.id as string;

  // Aplicar suspensión restricted de 60 minutos (personalizada)
  const applyRes = await admin.post(
    `/users/${restrictedUser.id}/suspensions`,
    {
      mode: 'restricted',
      durationPreset: 'custom',
      customDurationMinutes: 60,
      reason: 'Motivo interno confidencial NUNCA visible para el jugador.',
      confirm: true,
    },
    { 'Idempotency-Key': 'idem-rest-matrix-01' },
  );
  assert.equal(applyRes.status, 201);

  // Comunicación neutra en GET /users/me y notificación account_restricted sin filtrar motivo interno
  const ownProfile = await restrictedUser.client.get('/users/me', {
    Accept: 'application/vnd.fcmatch.identity.v2+json',
  });
  assert.equal(ownProfile.status, 200);
  assert.equal(ownProfile.body.accountRestriction.mode, 'restricted');
  assert.equal(
    ownProfile.body.accountRestriction.supportContact,
    SUPPORT_EMAIL,
  );
  assert.equal(JSON.stringify(ownProfile.body).includes('confidencial'), false);
  assert.equal(
    JSON.stringify(ownProfile.body).includes(applyRes.body.measureRef),
    false,
  );

  const notifs = await restrictedUser.client.get('/notifications');
  assert.equal(notifs.status, 200);
  assert.ok(
    notifs.body.items.some(
      (n: { type: string; target: { kind: string } }) =>
        n.type === 'account_restricted' && n.target.kind === 'account',
    ),
  );

  // === ACCIONES BLOQUEADAS (403 ACCOUNT_RESTRICTED con expiresAt y supportContact) ===
  const createBlocked = await restrictedUser.client.post('/tournaments', {
    name: 'Torneo Prohibido',
    format: 'knockout',
    maxParticipants: 8,
    publication: 'draft',
  });
  assert.equal(createBlocked.status, 403);
  assert.equal(createBlocked.body.error.code, 'ACCOUNT_RESTRICTED');
  assert.equal(
    createBlocked.body.error.details[0].supportContact,
    SUPPORT_EMAIL,
  );

  // Publicar borrador existente -> bloqueado
  const publishBlocked = await restrictedUser.client.patch(
    `/tournaments/${draftId}`,
    {
      name: 'Borrador Propio',
      format: 'knockout',
      maxParticipants: 8,
      publication: 'open',
    },
  );
  assert.equal(publishBlocked.status, 403);
  assert.equal(publishBlocked.body.error.code, 'ACCOUNT_RESTRICTED');

  // Unirse a torneo por código -> bloqueado
  const joinBlocked = await restrictedUser.client.post(
    `/tournaments/${peerOpenId}/join`,
    { code: peerCode },
  );
  assert.equal(joinBlocked.status, 403);
  assert.equal(joinBlocked.body.error.code, 'ACCOUNT_RESTRICTED');

  // Aceptar invitación personal -> bloqueado
  const acceptInvBlocked = await restrictedUser.client.post(
    `/invitations/${invitationId}/accept`,
    {},
  );
  assert.equal(acceptInvBlocked.status, 403);
  assert.equal(acceptInvBlocked.body.error.code, 'ACCOUNT_RESTRICTED');

  // Enviar solicitud de amistad -> bloqueado
  const sendFrBlocked = await restrictedUser.client.post('/friends/requests', {
    targetPublicId: extras[0]!.publicId,
  });
  assert.equal(sendFrBlocked.status, 403);
  assert.equal(sendFrBlocked.body.error.code, 'ACCOUNT_RESTRICTED');

  // Aceptar solicitud entrante -> bloqueado
  const accFrBlocked = await restrictedUser.client.post(
    `/friends/requests/${incomingFrId}/accept`,
    {},
  );
  assert.equal(accFrBlocked.status, 403);
  assert.equal(accFrBlocked.body.error.code, 'ACCOUNT_RESTRICTED');

  // Enviar invitación personal a torneo -> bloqueado
  const sendInvBlocked = await restrictedUser.client.post(
    `/tournaments/${ownOpenId}/invitations`,
    { targetPublicId: extras[5]!.publicId },
  );
  assert.equal(sendInvBlocked.status, 403);
  assert.equal(sendInvBlocked.body.error.code, 'ACCOUNT_RESTRICTED');

  // === PRESERVACIÓN DE COMPROMISOS DEPORTIVOS Y SEGURIDAD ===
  // 1) Iniciar su torneo abierto existente -> PERMITIDO
  const startOwn = await restrictedUser.client.post(
    `/tournaments/${ownOpenId}/start`,
    {},
  );
  assert.equal(startOwn.status, 200);

  // 2) Transferir voluntariamente su organización hacia peer (no restringido) -> PERMITIDO
  const membersRes = await restrictedUser.client.get(
    `/tournaments/${ownOpenId}/members?page=1&limit=20`,
  );
  const peerMember = membersRes.body.items.find(
    (m: { publicId: string }) => m.publicId === peer.publicId,
  );
  const restrictedMember = membersRes.body.items.find(
    (m: { publicId: string }) => m.publicId === restrictedUser.publicId,
  );
  assert.ok(peerMember && restrictedMember);

  const transferOut = await restrictedUser.client.post(
    `/tournaments/${ownOpenId}/transfer`,
    { memberId: peerMember.id, confirm: true },
  );
  assert.equal(transferOut.status, 200);

  // 3) Intentar devolverle la organización o nombrarlo colaborador -> 409 TARGET_USER_RESTRICTED
  const transferBack = await peer.client.post(
    `/tournaments/${ownOpenId}/transfer`,
    { memberId: restrictedMember.id, confirm: true },
  );
  assert.equal(transferBack.status, 409);
  assert.equal(transferBack.body.error.code, 'TARGET_USER_RESTRICTED');

  const promoteCollab = await peer.client.put(
    `/tournaments/${ownOpenId}/members/${restrictedMember.id}/collaborator`,
    { enabled: true },
  );
  assert.equal(promoteCollab.status, 409);
  assert.equal(promoteCollab.body.error.code, 'TARGET_USER_RESTRICTED');

  // 4) Editar perfil propio -> PERMITIDO
  const patchSelf = await restrictedUser.client.patch('/users/me', {
    leagueName: 'Liga Permitida',
  });
  assert.equal(patchSelf.status, 200);

  // === EXPIRACIÓN DETERMINISTA POR RELOJ (sin intervención manual) ===
  nowRef.ms += 61 * 60_000;
  // Re-emitir token de acceso con el reloj avanzado (refrescar sesión)
  const refreshed = await restrictedUser.client.post('/auth/refresh', {});
  assert.equal(refreshed.status, 200);

  const ownAfterExpiry = await restrictedUser.client.get('/users/me');
  assert.equal(ownAfterExpiry.status, 200);
  assert.equal(ownAfterExpiry.body.accountRestriction, null);

  const createAfterExpiry = await restrictedUser.client.post('/tournaments', {
    name: 'Torneo Tras Vencimiento',
    format: 'knockout',
    maxParticipants: 8,
    publication: 'draft',
  });
  assert.equal(createAfterExpiry.status, 201);
});

test('Etapa 3: full_block exige 0 impacto deportivo en los 6 ejes (incl. colaborador y tercero delegado), revoca sesiones y valida login', async () => {
  const { app, admin, nowRef } = await setupStack();
  const organizer = await seedPlayer(app, 'OrgFull01');
  const collaborator = await seedPlayer(app, 'CollabFull02');
  const delegateUser = await seedPlayer(app, 'DelegFull03');
  const cleanUser = await seedPlayer(app, 'CleanFull04');
  const extras = [];
  for (let i = 5; i <= 10; i++) {
    extras.push(await seedPlayer(app, `FillFull0${i}`));
  }

  const { tournamentId } = await createOpenTournamentWithMembers(
    organizer,
    [collaborator, ...extras],
    { name: 'Torneo Impacto Full', start: true },
  );

  // Nombrar colaborador activo
  const membersRes = await organizer.client.get(
    `/tournaments/${tournamentId}/members?page=1&limit=20`,
  );
  const collabMember = membersRes.body.items.find(
    (m: { publicId: string }) => m.publicId === collaborator.publicId,
  );
  assert.ok(collabMember);
  const setCollab = await organizer.client.put(
    `/tournaments/${tournamentId}/members/${collabMember.id}/collaborator`,
    { enabled: true },
  );
  assert.equal(setCollab.status, 200);

  // Retirar al colaborador como jugador: sigue siendo colaborador activo -> DEBE bloquear full_block!
  const withdrawCollab = await collaborator.client.post(
    `/tournaments/${tournamentId}/members/${collabMember.id}/removal`,
    { reason: 'withdrawn', confirm: true },
  );
  assert.equal(withdrawCollab.status, 200);

  // 1) Organizador bloqueado para full_block
  const orgImpact = await admin.get(`/users/${organizer.id}/suspension-impact`);
  assert.equal(orgImpact.status, 200);
  assert.equal(orgImpact.body.canApplyFullBlock, false);
  assert.ok(orgImpact.body.activeOrganizedTournamentsCount >= 1);

  const orgFullDenied = await admin.post(
    `/users/${organizer.id}/suspensions`,
    {
      mode: 'full_block',
      durationPreset: '24h',
      reason: 'Debe rechazarse por organizar torneo activo.',
      confirm: true,
    },
    { 'Idempotency-Key': 'idem-full-org-01' },
  );
  assert.equal(orgFullDenied.status, 409);
  assert.equal(orgFullDenied.body.error.code, 'FULL_BLOCK_IMPACT_CONFLICT');

  // 2) Colaborador retirado como jugador pero activo como colaborador -> BLOQUEADO para full_block
  const collabImpact = await admin.get(
    `/users/${collaborator.id}/suspension-impact`,
  );
  assert.equal(collabImpact.status, 200);
  assert.equal(collabImpact.body.canApplyFullBlock, false);
  assert.equal(collabImpact.body.activeCollaboratorTournamentsCount, 1);

  const collabFullDenied = await admin.post(
    `/users/${collaborator.id}/suspensions`,
    {
      mode: 'full_block',
      durationPreset: '24h',
      reason: 'Debe rechazarse por ser colaborador activo.',
      confirm: true,
    },
    { 'Idempotency-Key': 'idem-full-collab-01' },
  );
  assert.equal(collabFullDenied.status, 409);
  assert.equal(collabFullDenied.body.error.code, 'FULL_BLOCK_IMPACT_CONFLICT');

  // 3) Tercero delegado activo en disputa -> BLOQUEADO para full_block
  const matchRow = await pool.query<{ id: string }>(
    `SELECT id FROM fcmatch.matches WHERE tournament_id = $1 LIMIT 1`,
    [tournamentId],
  );
  const disputeId = randomUUID();
  await pool.query(
    `UPDATE fcmatch.matches SET status = 'disputed' WHERE id = $1`,
    [matchRow.rows[0]!.id],
  );
  await pool.query(
    `INSERT INTO fcmatch.disputes (id, match_id, opened_by, reason)
     VALUES ($1, $2, $3, 'Disputa de prueba impacto')`,
    [disputeId, matchRow.rows[0]!.id, organizer.id],
  );
  await pool.query(
    `INSERT INTO fcmatch.moderation_delegations (dispute_id, user_id, appointed_by)
     VALUES ($1, $2, $3)`,
    [disputeId, delegateUser.id, organizer.id],
  );
  const delegImpact = await admin.get(
    `/users/${delegateUser.id}/suspension-impact`,
  );
  assert.equal(delegImpact.status, 200);
  assert.equal(delegImpact.body.canApplyFullBlock, false);
  assert.equal(delegImpact.body.activeDelegatedDisputesCount, 1);

  const delegFullDenied = await admin.post(
    `/users/${delegateUser.id}/suspensions`,
    {
      mode: 'full_block',
      durationPreset: '24h',
      reason: 'Debe rechazarse por delegación activa en disputa.',
      confirm: true,
    },
    { 'Idempotency-Key': 'idem-full-deleg-01' },
  );
  assert.equal(delegFullDenied.status, 409);
  assert.equal(delegFullDenied.body.error.code, 'FULL_BLOCK_IMPACT_CONFLICT');

  // 4) Usuario sin impacto deportivo -> full_block PERMITIDO, revoca todas sus sesiones
  const cleanImpact = await admin.get(
    `/users/${cleanUser.id}/suspension-impact`,
  );
  assert.equal(cleanImpact.status, 200);
  assert.equal(cleanImpact.body.canApplyFullBlock, true);
  assert.deepEqual(cleanImpact.body.blockingReasons, []);

  const appliedFull = await admin.post(
    `/users/${cleanUser.id}/suspensions`,
    {
      mode: 'full_block',
      durationPreset: 'custom',
      customDurationMinutes: 60,
      reason: 'Bloqueo total sobre cuenta sin impacto deportivo.',
      confirm: true,
    },
    { 'Idempotency-Key': 'idem-full-clean-01' },
  );
  assert.equal(appliedFull.status, 201);
  assert.equal(appliedFull.body.mode, 'full_block');

  // Sesión previa inmediatamente bloqueada (403 ACCOUNT_SUSPENDED en /users/me y 401 en /auth/refresh por revocación)
  const meAfterFull = await cleanUser.client.get('/users/me');
  assert.equal(meAfterFull.status, 403);
  assert.equal(meAfterFull.body.error.code, 'ACCOUNT_SUSPENDED');
  const refreshAfterFull = await cleanUser.client.post('/auth/refresh', {});
  assert.equal(refreshAfterFull.status, 401);

  // Login con contraseña INCORRECTA -> 401 (no revela suspensión)
  const badLoginClient = new PlayerClient(app);
  const badPass = await badLoginClient.login(
    cleanUser.email,
    'WrongPassword!9999',
  );
  assert.equal(badPass.status, 401);

  // Login con contraseña CORRECTA -> 403 ACCOUNT_SUSPENDED con vigencia y soporte, sin motivo interno
  const goodPass = await badLoginClient.login(
    cleanUser.email,
    cleanUser.password,
  );
  assert.equal(goodPass.status, 403);
  assert.equal(goodPass.body.error.code, 'ACCOUNT_SUSPENDED');
  assert.equal(goodPass.body.error.details[0].supportContact, SUPPORT_EMAIL);
  assert.equal(
    JSON.stringify(goodPass.body).includes('sin impacto deportivo'),
    false,
  );

  // Avanzar reloj determinista > 60 min -> sesión vieja sigue revocada, login nuevo vuelve a funcionar
  nowRef.ms += 61 * 60_000;
  const oldRefreshStillDead = await cleanUser.client.post('/auth/refresh', {});
  assert.equal(oldRefreshStillDead.status, 401);

  const relogin = await badLoginClient.login(
    cleanUser.email,
    cleanUser.password,
  );
  assert.equal(relogin.status, 200);
});

test('Etapa 3: moderación por versión exacta, proyección sin firma R2, coexistencia multi-expediente y cierre measure_applied', async () => {
  const { app, admin, signedAvatarKeys } = await setupStack();
  const avatarKey = `avatars/${randomUUID().replaceAll('-', '')}.webp`;
  const owner = await seedPlayer(app, 'JugadorMod01', {
    leagueName: 'Liga Ofensiva',
    avatarKey,
  });
  const reporter1 = await seedPlayer(app, 'ReporteroMod01');
  const reporter2 = await seedPlayer(app, 'ReporteroMod02');

  const { tournamentId, inviteCode } = await createOpenTournamentWithMembers(
    owner,
    [reporter1],
    {
      name: 'Torneo Inapropiado',
      description: 'Descripción inapropiada de torneo.',
      start: false,
    },
  );

  // 1) Denuncia RF-08C sobre perfil (avatar + liga)
  const repProfile = await reporter1.client.post('/reports', {
    targetType: 'profile',
    targetId: owner.publicId,
    category: 'violence_or_offensive',
    detail: 'Avatar y liga ofensivos.',
  });
  assert.equal(repProfile.status, 201);

  // 2) Dos denuncias RF-08C de dos reporteros sobre nombre del mismo torneo (coexistencia) + una sobre descripción
  const repT1 = await reporter1.client.post('/reports', {
    targetType: 'tournament_name',
    targetId: tournamentId,
    category: 'violence_or_offensive',
    detail: 'Nombre ofensivo del torneo (caso 1).',
  });
  assert.equal(repT1.status, 201);
  const repT2 = await reporter2.client.post('/reports', {
    targetType: 'tournament_name',
    targetId: tournamentId,
    category: 'harassment_discrimination_threats',
    detail: 'Nombre ofensivo del torneo (caso 2).',
  });
  assert.equal(repT2.status, 201);
  const repTDesc = await reporter1.client.post('/reports', {
    targetType: 'tournament_description',
    targetId: tournamentId,
    category: 'violence_or_offensive',
    detail: 'Descripción ofensiva del torneo.',
  });
  assert.equal(repTDesc.status, 201);

  // 3) Denuncia RF-08C sobre 'user' (username) -> ocultamiento directo debe rechazarse (409 FEATURE_NOT_ENABLED)
  const repUser = await reporter2.client.post('/reports', {
    targetType: 'user',
    targetId: owner.publicId,
    category: 'impersonation_or_privacy',
    detail: 'Denuncia directa de usuario.',
  });
  assert.equal(repUser.status, 201);

  const listCases = await admin.get('/reports?status=open&limit=20');
  assert.equal(listCases.status, 200);
  const profileCaseSummary = listCases.body.items.find(
    (c: { targetType: string }) => c.targetType === 'profile',
  );
  const userCaseSummary = listCases.body.items.find(
    (c: { targetType: string }) => c.targetType === 'user',
  );
  const tournamentCases = listCases.body.items.filter(
    (c: { targetType: string }) => c.targetType === 'tournament_name',
  );
  const tournamentDescCase = listCases.body.items.find(
    (c: { targetType: string }) => c.targetType === 'tournament_description',
  );
  assert.ok(
    profileCaseSummary &&
      userCaseSummary &&
      tournamentCases.length === 2 &&
      tournamentDescCase,
  );

  // Verificar que 'user' rechaza hide con 409 FEATURE_NOT_ENABLED
  const userCaseDetail = await admin.get(`/reports/${userCaseSummary.id}`);
  assert.equal(userCaseDetail.body.contentModeration.supported, false);
  const hideUserDenied = await admin.post(
    `/reports/${userCaseSummary.id}/content-actions`,
    {
      action: 'hide',
      contentScope: 'user_league_name',
      expectedContentVersion: 'a'.repeat(64),
      reason: 'Intento prohibido sobre caso de usuario.',
      confirm: true,
    },
    { 'Idempotency-Key': 'idem-hide-user-denied-1' },
  );
  assert.equal(hideUserDenied.status, 409);
  assert.equal(hideUserDenied.body.error.code, 'FEATURE_NOT_ENABLED');

  // Iniciar revisión en los expedientes antes de moderar (política: requiere estado in_review)
  for (const cid of [
    profileCaseSummary.id,
    tournamentCases[0].id,
    tournamentCases[1].id,
    tournamentDescCase.id,
  ]) {
    const sr = await admin.post(`/reports/${cid}/start-review`, {
      expectedVersion: 1,
    });
    assert.equal(sr.status, 200);
  }

  // Consultar detalle del caso de perfil y ocultar avatar y liga
  const profileCase = await admin.get(`/reports/${profileCaseSummary.id}`);
  assert.equal(profileCase.status, 200);
  assert.equal(profileCase.body.contentModeration.supported, true);
  const avatarScope = profileCase.body.contentModeration.hideableScopes.find(
    (s: { contentScope: string }) => s.contentScope === 'user_avatar',
  );
  const leagueScope = profileCase.body.contentModeration.hideableScopes.find(
    (s: { contentScope: string }) => s.contentScope === 'user_league_name',
  );
  assert.ok(avatarScope?.canHide && leagueScope?.canHide);

  const hideAvatar = await admin.post(
    `/reports/${profileCaseSummary.id}/content-actions`,
    {
      action: 'hide',
      contentScope: 'user_avatar',
      expectedContentVersion: avatarScope.reportedFieldVersion,
      reason: 'Ocultamiento de avatar ofensivo por versión exacta.',
      confirm: true,
    },
    { 'Idempotency-Key': 'idem-hide-avatar-01' },
  );
  assert.equal(hideAvatar.status, 201);

  const hideLeague = await admin.post(
    `/reports/${profileCaseSummary.id}/content-actions`,
    {
      action: 'hide',
      contentScope: 'user_league_name',
      expectedContentVersion: leagueScope.reportedFieldVersion,
      reason: 'Ocultamiento de liga ofensiva por versión exacta.',
      confirm: true,
    },
    { 'Idempotency-Key': 'idem-hide-league-01' },
  );
  assert.equal(hideLeague.status, 201);

  // Verificar proyección neutra y CERO llamadas a storage.sign() para el avatar oculto
  signedAvatarKeys.length = 0;
  const ownMod = await owner.client.get('/users/me', {
    Accept: 'application/vnd.fcmatch.identity.v2+json',
  });
  assert.equal(ownMod.status, 200);
  assert.equal(ownMod.headers['cache-control'], 'no-store');
  assert.equal(ownMod.body.profile.avatar, null);
  assert.equal(ownMod.body.profile.avatarSuppressed, true);
  assert.equal(ownMod.body.profile.leagueName, MODERATED_LEAGUE_NAME);
  assert.equal(ownMod.body.profile.leagueNameModerated, true);

  const pubMod = await reporter1.client.get(`/users/${owner.publicId}`, {
    Accept: 'application/vnd.fcmatch.identity.v2+json',
  });
  assert.equal(pubMod.status, 200);
  assert.equal(pubMod.body.avatar, null);
  assert.equal(pubMod.body.avatarSuppressed, true);
  assert.equal(pubMod.body.leagueName, MODERATED_LEAGUE_NAME);

  const searchMod = await reporter1.client.get('/users?query=JugadorMod01', {
    Accept: 'application/vnd.fcmatch.identity.v2+json',
  });
  assert.equal(searchMod.status, 200);
  assert.equal(searchMod.body.items[0].avatar, null);
  assert.equal(searchMod.body.items[0].avatarSuppressed, true);
  assert.equal(searchMod.body.items[0].leagueName, MODERATED_LEAGUE_NAME);

  assert.equal(
    signedAvatarKeys.includes(avatarKey),
    false,
    'Nunca se debe firmar una URL de R2 para un avatar oculto',
  );

  // El usuario cambia su liga -> nueva versión visible inmediatamente y ocultar la vieja falla con 409 CONTENT_VERSION_CHANGED
  const changeLeague = await owner.client.patch('/users/me', {
    leagueName: 'Liga Limpia Nueva',
  });
  assert.equal(changeLeague.status, 200);
  assert.equal(changeLeague.body.profile.leagueName, 'Liga Limpia Nueva');
  assert.equal(changeLeague.body.profile.leagueNameModerated, undefined);

  const hideStaleLeague = await admin.post(
    `/reports/${profileCaseSummary.id}/content-actions`,
    {
      action: 'hide',
      contentScope: 'user_league_name',
      expectedContentVersion: leagueScope.reportedFieldVersion,
      reason: 'Intento sobre versión ya modificada por el usuario.',
      confirm: true,
    },
    { 'Idempotency-Key': 'idem-hide-league-stale' },
  );
  assert.equal(hideStaleLeague.status, 409);
  assert.equal(hideStaleLeague.body.error.code, 'CONTENT_VERSION_CHANGED');

  // === COEXISTENCIA MULTI-EXPEDIENTE EN NOMBRE Y DESCRIPCIÓN DE TORNEO (INCL. ESPECTADOR) ===
  const tc1 = await admin.get(`/reports/${tournamentCases[0].id}`);
  const tc2 = await admin.get(`/reports/${tournamentCases[1].id}`);
  const tcDesc = await admin.get(`/reports/${tournamentDescCase.id}`);
  const t1NameScope = tc1.body.contentModeration.hideableScopes.find(
    (s: { contentScope: string }) => s.contentScope === 'tournament_name',
  );
  const t1DescScope = tcDesc.body.contentModeration.hideableScopes.find(
    (s: { contentScope: string }) =>
      s.contentScope === 'tournament_description',
  );
  const t2NameScope = tc2.body.contentModeration.hideableScopes.find(
    (s: { contentScope: string }) => s.contentScope === 'tournament_name',
  );

  const hideT1Name = await admin.post(
    `/reports/${tournamentCases[0].id}/content-actions`,
    {
      action: 'hide',
      contentScope: 'tournament_name',
      expectedContentVersion: t1NameScope.reportedFieldVersion,
      reason: 'Ocultar nombre ofensivo desde expediente 1.',
      confirm: true,
    },
    { 'Idempotency-Key': 'idem-hide-t1-name' },
  );
  assert.equal(hideT1Name.status, 201);

  const hideT1Desc = await admin.post(
    `/reports/${tournamentDescCase.id}/content-actions`,
    {
      action: 'hide',
      contentScope: 'tournament_description',
      expectedContentVersion: t1DescScope.reportedFieldVersion,
      reason: 'Ocultar descripción ofensiva desde expediente de descripción.',
      confirm: true,
    },
    { 'Idempotency-Key': 'idem-hide-t1-desc' },
  );
  assert.equal(hideT1Desc.status, 201);

  const hideT2Name = await admin.post(
    `/reports/${tournamentCases[1].id}/content-actions`,
    {
      action: 'hide',
      contentScope: 'tournament_name',
      expectedContentVersion: t2NameScope.reportedFieldVersion,
      reason: 'Ocultar mismo nombre desde expediente 2.',
      confirm: true,
    },
    { 'Idempotency-Key': 'idem-hide-t2-name' },
  );
  assert.equal(hideT2Name.status, 201);

  // Verificar vista autenticada, preview de unión y vista pública de espectador
  const tAuth = await owner.client.get(`/tournaments/${tournamentId}`);
  assert.equal(tAuth.status, 200);
  assert.equal(tAuth.body.name, MODERATED_TOURNAMENT_NAME);
  assert.equal(tAuth.body.description, MODERATED_TOURNAMENT_DESCRIPTION);

  const tPreview = await request(app).get(
    `/api/v1/tournaments/join/${inviteCode}`,
  );
  assert.equal(tPreview.status, 200);
  assert.equal(tPreview.body.name, MODERATED_TOURNAMENT_NAME);
  assert.equal(tPreview.body.description, MODERATED_TOURNAMENT_DESCRIPTION);

  const tSpectate = await request(app).get(
    `/api/v1/tournaments/spectate/${inviteCode}`,
  );
  assert.equal(tSpectate.status, 200);
  assert.equal(tSpectate.body.name, MODERATED_TOURNAMENT_NAME);
  assert.equal(tSpectate.body.description, MODERATED_TOURNAMENT_DESCRIPTION);

  // Restaurar solo la medida del expediente 1 -> SIGUE OCULTO porque expediente 2 sigue activo
  const restoreT1Name = await admin.post(
    `/content-actions/${hideT1Name.body.id}/restore`,
    { reason: 'Se levanta medida 1 pero queda medida 2.', confirm: true },
    { 'Idempotency-Key': 'idem-restore-t1-name' },
  );
  assert.equal(restoreT1Name.status, 200);

  const stillHidden = await request(app).get(
    `/api/v1/tournaments/spectate/${inviteCode}`,
  );
  assert.equal(stillHidden.body.name, MODERATED_TOURNAMENT_NAME);

  // Restaurar también la medida del expediente 2 -> ahora sí se restaura el nombre original
  const restoreT2Name = await admin.post(
    `/content-actions/${hideT2Name.body.id}/restore`,
    { reason: 'Se levanta la segunda medida pendiente.', confirm: true },
    { 'Idempotency-Key': 'idem-restore-t2-name' },
  );
  assert.equal(restoreT2Name.status, 200);

  const restoredSpectate = await request(app).get(
    `/api/v1/tournaments/spectate/${inviteCode}`,
  );
  assert.equal(restoredSpectate.body.name, 'Torneo Inapropiado');

  // === VALIDACIÓN DE VÍNCULO DE MEDIDAS Y CIERRE measure_applied ===
  // Vínculo cruzado con otro usuario rechazado -> 409 MEASURE_TARGET_MISMATCH
  const mismatch = await admin.post(
    `/users/${reporter1.id}/suspensions`,
    {
      mode: 'restricted',
      durationPreset: '24h',
      caseId: profileCaseSummary.id,
      reason: 'Intento de vincular expediente ajeno a otro usuario.',
      confirm: true,
    },
    { 'Idempotency-Key': 'idem-mismatch-user' },
  );
  assert.equal(mismatch.status, 409);
  assert.equal(mismatch.body.error.code, 'CASE_MEASURE_TARGET_MISMATCH');

  // Cerrar profileCase con medida vinculada de OTRO expediente -> 409 MEASURE_NOT_LINKED (ya está en v2 in_review)
  const closeWrongMeasure = await admin.post(
    `/reports/${profileCaseSummary.id}/close`,
    {
      expectedVersion: 2,
      outcome: 'measure_applied',
      linkedMeasureId: hideT1Desc.body.id,
      reason: 'Intento de cierre con medida de otro expediente.',
    },
  );
  assert.equal(closeWrongMeasure.status, 409);
  assert.equal(closeWrongMeasure.body.error.code, 'MEASURE_NOT_LINKED_TO_CASE');

  // Cerrar profileCase con su propia medida vinculada (hideAvatar) -> 200
  const closeOk = await admin.post(`/reports/${profileCaseSummary.id}/close`, {
    expectedVersion: 2,
    outcome: 'measure_applied',
    linkedMeasureId: hideAvatar.body.id,
    reason: 'Se ocultó el avatar ofensivo y se cierra el expediente.',
  });
  assert.equal(closeOk.status, 200);
  assert.equal(closeOk.body.status, 'closed');
  assert.equal(closeOk.body.resolutionOutcome, 'measure_applied');
  assert.equal(closeOk.body.linkedMeasureId, hideAvatar.body.id);
  assert.equal(closeOk.body.linkedMeasureRef, hideAvatar.body.measureRef);
});

test('Etapa 3: concurrencia real sin duplicados ni deadlocks 40P01 y EXPLAIN (ANALYZE, BUFFERS) con 0 Seq Scan', async () => {
  const { app, admin } = await setupStack();
  const u1 = await seedPlayer(app, 'ConcUser01', { leagueName: 'Liga Conc' });
  const u2 = await seedPlayer(app, 'ConcUser02');
  const organizer = await seedPlayer(app, 'ConcOrg03');

  // 1) Dos suspensiones concurrentes con claves distintas -> exactamente 1x 201 y 1x 409
  const [s1, s2] = await Promise.all([
    admin.post(
      `/users/${u1.id}/suspensions`,
      {
        mode: 'restricted',
        durationPreset: '24h',
        reason: 'Concurrencia suspensión uno.',
        confirm: true,
      },
      { 'Idempotency-Key': 'idem-conc-a-0001' },
    ),
    admin.post(
      `/users/${u1.id}/suspensions`,
      {
        mode: 'restricted',
        durationPreset: '3d',
        reason: 'Concurrencia suspensión dos.',
        confirm: true,
      },
      { 'Idempotency-Key': 'idem-conc-b-0002' },
    ),
  ]);
  assert.deepEqual([s1.status, s2.status].sort(), [201, 409]);

  // 2) Carrera join vs full_block -> sin deadlock 40P01 y estado consistente
  const { tournamentId, inviteCode } = await createOpenTournamentWithMembers(
    organizer,
    [],
    { name: 'Torneo Carrera FullBlock', start: false },
  );
  const [joinRace, fullRace] = await Promise.all([
    u2.client.post(`/tournaments/${tournamentId}/join`, { code: inviteCode }),
    admin.post(
      `/users/${u2.id}/suspensions`,
      {
        mode: 'full_block',
        durationPreset: '24h',
        reason: 'Carrera entre full_block y unión al torneo.',
        confirm: true,
      },
      { 'Idempotency-Key': 'idem-race-full-01' },
    ),
  ]);
  assert.notEqual(joinRace.status, 500);
  assert.notEqual(fullRace.status, 500);
  // Invariante: jamás coexisten join 200 y full_block 201
  assert.equal(
    joinRace.status === 200 && fullRace.status === 201,
    false,
    'Invariante violado: join y full_block no pueden triunfar a la vez',
  );

  // 3) EXPLAIN (ANALYZE, BUFFERS) con volumen sintético real (2000 filas) para justificar todos los índices de Etapa 3
  const adminAccount = (
    await pool.query<{ id: string }>(
      `SELECT id FROM fcmatch.admin_accounts LIMIT 1`,
    )
  ).rows[0]!;
  const hash = await passwords.hash('BulkUserPass!2026');
  const bulkRes = await pool.query<{ id: string }>(
    `INSERT INTO fcmatch.users (username, email, password_hash, email_verified_at)
     SELECT 'BulkExplain' || g, 'bulk' || g || '@fcmatch.test', $1, now()
     FROM generate_series(1, 2000) AS g
     RETURNING id`,
    [hash],
  );
  const bulkUsers = bulkRes.rows.map((r) => r.id);
  await pool.query(
    `WITH inserted_measures AS (
       INSERT INTO fcmatch.admin_measures (kind, target_user_id, created_by_admin_id, correlation_id)
       SELECT 'account_restriction', u.id, $1::uuid, gen_random_uuid()
       FROM unnest($2::uuid[]) WITH ORDINALITY AS u(id, ord)
       RETURNING id, target_user_id
     ),
     numbered AS (
       SELECT id, target_user_id, row_number() OVER () AS rn FROM inserted_measures
     )
     INSERT INTO fcmatch.admin_account_measures (
       measure_id, user_id, mode, status, duration_preset, duration_minutes, reason,
       starts_at, expires_at, lifted_at, lifted_by_admin_id, lift_reason
     )
     SELECT
       id, target_user_id, 'restricted',
       CASE WHEN rn <= 1970 THEN 'lifted' ELSE 'active' END,
       '24h', 1440, 'Motivo de prueba masiva para plan de índices.',
       now(), now() + interval '1 day',
       CASE WHEN rn <= 1970 THEN now() ELSE NULL END,
       CASE WHEN rn <= 1970 THEN $1::uuid ELSE NULL END,
       CASE WHEN rn <= 1970 THEN 'Levantamiento sintético para EXPLAIN.' ELSE NULL END
     FROM numbered`,
    [adminAccount.id, bulkUsers],
  );
  await pool.query(
    `WITH inserted_cm AS (
       INSERT INTO fcmatch.admin_measures (kind, target_user_id, created_by_admin_id, correlation_id)
       SELECT 'content_hide', u.id, $1::uuid, gen_random_uuid()
       FROM unnest($2::uuid[]) WITH ORDINALITY AS u(id, ord)
       RETURNING id, target_user_id
     ),
     numbered AS (
       SELECT id, target_user_id, row_number() OVER () AS rn FROM inserted_cm
     )
     INSERT INTO fcmatch.admin_content_moderations (
       measure_id, content_scope, target_id, target_user_id, case_content_version, content_version,
       status, reason, restored_at, restored_by_admin_id, restore_reason
     )
     SELECT
       id, 'user_league_name', target_user_id, target_user_id,
       lpad(rn::text, 64, 'a'), lpad(rn::text, 64, 'a'),
       CASE WHEN rn <= 1970 THEN 'restored' ELSE 'hidden' END,
       'Moderación de volumen para EXPLAIN.',
       CASE WHEN rn <= 1970 THEN now() ELSE NULL END,
       CASE WHEN rn <= 1970 THEN $1::uuid ELSE NULL END,
       CASE WHEN rn <= 1970 THEN 'Restauración sintética para EXPLAIN.' ELSE NULL END
     FROM numbered`,
    [adminAccount.id, bulkUsers],
  );
  await pool.query('ANALYZE');

  const activeAccountRow = (
    await pool.query<{ user_id: string }>(
      `SELECT user_id FROM fcmatch.admin_account_measures WHERE status = 'active' LIMIT 1`,
    )
  ).rows[0]!;
  const hiddenContentRow = (
    await pool.query<{ target_id: string; content_version: string }>(
      `SELECT target_id, content_version FROM fcmatch.admin_content_moderations WHERE status = 'hidden' LIMIT 1`,
    )
  ).rows[0]!;

  const explainQueries: Array<{
    name: string;
    sql: string;
    params: unknown[];
  }> = [
    {
      name: 'admin_account_measures activa por usuario',
      sql: `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
            SELECT measure_id, mode, expires_at FROM fcmatch.admin_account_measures
            WHERE user_id = $1 AND status = 'active' AND expires_at > now()`,
      params: [activeAccountRow.user_id],
    },
    {
      name: 'admin_account_measures historial por usuario',
      sql: `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
            SELECT measure_id, status, created_at FROM fcmatch.admin_account_measures
            WHERE user_id = $1 ORDER BY created_at DESC, measure_id DESC LIMIT 10`,
      params: [activeAccountRow.user_id],
    },
    {
      name: 'admin_account_measures activas por vigencia',
      sql: `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
            SELECT measure_id, user_id FROM fcmatch.admin_account_measures
            WHERE status = 'active' AND mode = 'restricted' AND expires_at > now()`,
      params: [],
    },
    {
      name: 'admin_content_moderations lookup activo por recurso/ámbito/versión',
      sql: `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
            SELECT measure_id FROM fcmatch.admin_content_moderations
            WHERE content_scope = 'user_league_name' AND target_id = $1
              AND content_version = $2 AND status = 'hidden'`,
      params: [hiddenContentRow.target_id, hiddenContentRow.content_version],
    },
  ];

  const hasSeqScan = (node: Record<string, unknown>): boolean => {
    if (node['Node Type'] === 'Seq Scan') return true;
    const plans = node['Plans'] as Record<string, unknown>[] | undefined;
    return plans ? plans.some(hasSeqScan) : false;
  };

  for (const q of explainQueries) {
    const res = await pool.query<{
      'QUERY PLAN': Array<{ Plan: Record<string, unknown> }>;
    }>(q.sql, q.params);
    const plan = res.rows[0]!['QUERY PLAN'][0]!.Plan;
    assert.equal(
      hasSeqScan(plan),
      false,
      `EXPLAIN detectó Seq Scan inesperado en "${q.name}": ${JSON.stringify(plan)}`,
    );
  }
});
