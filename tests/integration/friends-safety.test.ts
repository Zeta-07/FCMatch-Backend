import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { runner } from 'node-pg-migrate';
import request from 'supertest';
import type pg from 'pg';
import { createApp } from '../../src/app.js';
import { loadConfig } from '../../src/shared/config/env.js';
import { loadIdentityConfig } from '../../src/shared/config/identity.js';
import {
  loadSocialLimitsConfig,
  type SocialLimitsConfig,
} from '../../src/shared/config/social.js';
import { createPool } from '../../src/shared/db/pool.js';
import { IdentityRepository } from '../../src/modules/users/repository/identity.js';
import { SessionsRepository } from '../../src/modules/users/repository/sessions.js';
import { ProfilesRepository } from '../../src/modules/users/repository/profiles.js';
import {
  RegistrationService,
  tokenDigest,
} from '../../src/modules/users/service/registration.js';
import { SessionsService } from '../../src/modules/users/service/sessions.js';
import { ProfilesService } from '../../src/modules/users/service/profiles.js';
import {
  AccessTokens,
  type BrowserContext,
} from '../../src/modules/users/service/access-token.js';
import { createPasswordCrypto } from '../../src/modules/users/service/password.js';
import { NotificationsRepository } from '../../src/modules/notifications/repository/notifications.js';
import { NotificationsService } from '../../src/modules/notifications/service/notifications.js';
import { TournamentsRepository } from '../../src/modules/tournaments/repository/tournaments.js';
import { TournamentsService } from '../../src/modules/tournaments/service/tournaments.js';
import { MatchesRepository } from '../../src/modules/matches/repository/matches.js';
import { MatchesService } from '../../src/modules/matches/service/matches.js';
import { FriendsRepository } from '../../src/modules/friends/repository/friends.js';
import { FriendsService } from '../../src/modules/friends/service/friends.js';
import { SafetyRepository } from '../../src/modules/safety/repository/safety.js';
import { SafetyService } from '../../src/modules/safety/service/safety.js';

const base = loadConfig();
let pool: pg.Pool;

before(async () => {
  assert.ok(base.TEST_DATABASE_URL);
  const db = new URL(base.TEST_DATABASE_URL);
  assert.ok(['127.0.0.1', 'localhost'].includes(db.hostname));
  assert.ok(db.pathname.endsWith('_test'));
  assert.ok(!['5550', '5433'].includes(db.port));
  assert.notEqual(db.pathname, new URL(base.DATABASE_URL).pathname);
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
});

after(async () => {
  if (pool) await pool.end();
});

async function createFixture(limitsOverride?: Partial<SocialLimitsConfig>) {
  const config = loadIdentityConfig(
    {
      ...base,
      CORS_ORIGINS: ['http://localhost:4200', 'http://localhost:8100'],
    },
    {
      IDENTITY_CSRF_SECRET: randomBytes(32).toString('hex'),
      IDENTITY_ABUSE_SECRET: randomBytes(32).toString('hex'),
      IDENTITY_WEB_ORIGIN: 'http://localhost:4200',
      IDENTITY_MOBILE_ORIGIN: 'http://localhost:8100',
      IDENTITY_API_ORIGIN: 'http://localhost:3000',
    },
  );
  const defaultLimits = loadSocialLimitsConfig({});
  const limits: SocialLimitsConfig = {
    friendRequests: {
      ...defaultLimits.friendRequests,
      ...(limitsOverride?.friendRequests ?? {}),
    },
    tournamentInvitations: {
      ...defaultLimits.tournamentInvitations,
      ...(limitsOverride?.tournamentInvitations ?? {}),
    },
    safetyReports: {
      ...defaultLimits.safetyReports,
      ...(limitsOverride?.safetyReports ?? {}),
    },
  };
  const passwords = await createPasswordCrypto();
  const tokens = new AccessTokens(
    randomBytes(32).toString('hex'),
    config.apiOrigin,
  );
  const noMail = async () => {
    throw new Error('Fixture Etapa 2 no envía correo');
  };
  const registration = new RegistrationService(
    new IdentityRepository(pool),
    passwords.hash,
    noMail,
    config.abuseSecret,
  );
  const sessions = new SessionsService(
    new SessionsRepository(pool),
    passwords,
    tokens,
    config.abuseSecret,
    registration,
    noMail,
  );
  const profiles = new ProfilesService(
    new ProfilesRepository(pool),
    sessions,
    registration,
    null,
    config.abuseSecret,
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
  const friends = new FriendsService(
    new FriendsRepository(pool),
    sessions,
    null,
    limits,
  );
  const visibility = friends.visibilityPolicy();
  profiles.setVisibilityPolicy(visibility);
  tournaments.setVisibilityPolicy(visibility);
  const safety = new SafetyService(
    new SafetyRepository(),
    sessions,
    friends,
    profiles,
    limits,
    tournaments,
    matches,
  );
  const notifications = new NotificationsService(
    new NotificationsRepository(),
    sessions,
    randomBytes(32).toString('hex'),
  );
  const app = createApp(
    { ...base, CORS_ORIGINS: [config.webOrigin, config.mobileOrigin] },
    pool,
    {
      service: registration,
      config,
      sessions,
      profiles,
      notifications,
      tournaments,
      matches,
      friends,
      safety,
    },
  );
  const passwordHash = await passwords.hash('Contraseña sintética Etapa 2');
  const userIds: string[] = [];
  const tournamentIds: string[] = [];

  async function createUser(
    prefix: string,
    opts?: { leagueName?: string; avatarKey?: string | null },
  ) {
    const id = randomUUID();
    userIds.push(id);
    const suffix = id.replaceAll('-', '').slice(0, 12);
    const username = `${prefix}_${suffix}`;
    const inserted = await pool.query<{
      id: string;
      public_id: string;
      public_number: string;
      username: string;
    }>(
      `INSERT INTO fcmatch.users
       (id, email, username, league_name, avatar_key, password_hash, email_verified_at)
       VALUES ($1, $2, $3, $4, $5, $6, CURRENT_TIMESTAMP)
       RETURNING id, public_id, public_number, username`,
      [
        id,
        `${id}@fcmatch.test`,
        username,
        opts?.leagueName ?? 'Liga Etapa 2',
        opts?.avatarKey ?? null,
        passwordHash,
      ],
    );
    const row = inserted.rows[0]!;
    const family = randomUUID();
    const refresh = randomBytes(32).toString('base64url');
    await pool.query(
      `INSERT INTO fcmatch.sessions
       (id, family_id, user_id, refresh_token_hash, client_context, client_origin, device, expires_at)
       VALUES ($1, $1, $2, $3, 'web', $4, 'Fixture Etapa 2', CURRENT_TIMESTAMP + interval '1 day')`,
      [family, id, tokenDigest(refresh), config.webOrigin],
    );
    const bootstrap = await request(app)
      .get('/api/v1/auth/csrf')
      .set('Origin', config.webOrigin)
      .set('Cookie', `fcmatch_refresh_web=${refresh}`);
    assert.equal(bootstrap.status, 200);
    const jar = new Map([['fcmatch_refresh_web', refresh]]);
    for (const cookie of (bootstrap.headers['set-cookie'] ??
      []) as unknown as string[]) {
      const first = cookie.split(';')[0]!;
      const eq = first.indexOf('=');
      const name = first.slice(0, eq);
      const value = first.slice(eq + 1);
      if (value) jar.set(name, value);
      else jar.delete(name);
    }
    const cookies = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const csrfToken = bootstrap.body.csrfToken as string;
    const context: BrowserContext = {
      origin: config.webOrigin,
      client: 'web',
      csrfFamily: family,
    };
    const { accessToken } = await tokens.issue(
      id,
      family,
      new Date(Date.now() + 3_600_000),
      context,
    );

    const req = (
      method: 'get' | 'post' | 'patch' | 'delete',
      path: string,
      body?: Record<string, unknown>,
    ) => {
      const client = request(app);
      const r = client[method](`/api/v1${path}`)
        .set('Origin', config.webOrigin)
        .set('Authorization', `Bearer ${accessToken}`);
      if (method !== 'get') {
        r.set('Cookie', cookies).set('X-CSRF-Token', csrfToken);
      }
      if (body !== undefined) r.send(body);
      return r;
    };

    return {
      id: row.id,
      publicId: row.public_id,
      publicNumber: String(row.public_number),
      username: row.username,
      accessToken,
      cookies,
      csrfToken,
      req,
    };
  }

  async function createTournament(
    organizerId: string,
    opts?: {
      status?: 'draft' | 'open' | 'in_progress' | 'finished';
      name?: string;
      description?: string | null;
      members?: string[];
    },
  ) {
    const id = randomUUID();
    tournamentIds.push(id);
    const code = randomBytes(24).toString('base64url').slice(0, 32);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO fcmatch.tournaments
         (id, organizer_id, name, description, format, max_participants, advance_mode, status, invite_code)
         VALUES ($1, $2, $3, $4, 'league', 8, 'free', $5, $6)`,
        [
          id,
          organizerId,
          opts?.name ?? 'Torneo Etapa 2',
          opts?.description === undefined
            ? 'Descripción inicial del torneo'
            : opts.description,
          opts?.status ?? 'open',
          code,
        ],
      );
      await client.query(
        `INSERT INTO fcmatch.tournament_members (tournament_id, user_id, is_participant, is_collaborator)
         VALUES ($1, $2, true, false)`,
        [id, organizerId],
      );
      for (const memberId of opts?.members ?? []) {
        await client.query(
          `INSERT INTO fcmatch.tournament_members (tournament_id, user_id, is_participant, is_collaborator)
           VALUES ($1, $2, true, false)`,
          [id, memberId],
        );
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    return id;
  }

  async function cleanup() {
    if (tournamentIds.length) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(
          'DELETE FROM fcmatch.safety_reports WHERE tournament_id = ANY($1::uuid[])',
          [tournamentIds],
        );
        await client.query(
          'DELETE FROM fcmatch.tournament_invitations WHERE tournament_id = ANY($1::uuid[])',
          [tournamentIds],
        );
        await client.query(
          `DELETE FROM fcmatch.evidence_files
           WHERE report_id IN (
             SELECT r.id FROM fcmatch.match_reports r
             JOIN fcmatch.matches m ON m.id = r.match_id
             WHERE m.tournament_id = ANY($1::uuid[])
           )`,
          [tournamentIds],
        );
        await client.query(
          `DELETE FROM fcmatch.match_reports
           WHERE match_id IN (
             SELECT id FROM fcmatch.matches WHERE tournament_id = ANY($1::uuid[])
           )`,
          [tournamentIds],
        );
        await client.query(
          'DELETE FROM fcmatch.matches WHERE tournament_id = ANY($1::uuid[])',
          [tournamentIds],
        );
        await client.query(
          `DELETE FROM fcmatch.ties
           WHERE round_id IN (
             SELECT r.id FROM fcmatch.rounds r
             JOIN fcmatch.stages s ON s.id = r.stage_id
             WHERE s.tournament_id = ANY($1::uuid[])
           )`,
          [tournamentIds],
        );
        await client.query(
          `DELETE FROM fcmatch.rounds
           WHERE stage_id IN (
             SELECT id FROM fcmatch.stages WHERE tournament_id = ANY($1::uuid[])
           )`,
          [tournamentIds],
        );
        await client.query(
          'DELETE FROM fcmatch.stages WHERE tournament_id = ANY($1::uuid[])',
          [tournamentIds],
        );
        await client.query(
          'DELETE FROM fcmatch.tournament_members WHERE tournament_id = ANY($1::uuid[])',
          [tournamentIds],
        );
        await client.query(
          'DELETE FROM fcmatch.tournaments WHERE id = ANY($1::uuid[])',
          [tournamentIds],
        );
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    }
    if (userIds.length) {
      await pool.query(
        'DELETE FROM fcmatch.safety_reports WHERE reporter_user_id = ANY($1::uuid[]) OR reported_user_id = ANY($1::uuid[])',
        [userIds],
      );
      await pool.query(
        'DELETE FROM fcmatch.tournament_invitations WHERE inviter_user_id = ANY($1::uuid[]) OR invitee_user_id = ANY($1::uuid[])',
        [userIds],
      );
      await pool.query(
        'DELETE FROM fcmatch.user_blocks WHERE blocker_id = ANY($1::uuid[]) OR blocked_id = ANY($1::uuid[])',
        [userIds],
      );
      await pool.query(
        'DELETE FROM fcmatch.friendships WHERE user_low_id = ANY($1::uuid[]) OR user_high_id = ANY($1::uuid[])',
        [userIds],
      );
      await pool.query(
        'DELETE FROM fcmatch.friend_requests WHERE sender_id = ANY($1::uuid[]) OR recipient_id = ANY($1::uuid[])',
        [userIds],
      );
      await pool.query(
        'DELETE FROM fcmatch.notifications WHERE user_id = ANY($1::uuid[])',
        [userIds],
      );
      await pool.query(
        'DELETE FROM fcmatch.sessions WHERE user_id = ANY($1::uuid[])',
        [userIds],
      );
      await pool.query('DELETE FROM fcmatch.users WHERE id = ANY($1::uuid[])', [
        userIds,
      ]);
    }
  }

  return { app, config, createUser, createTournament, cleanup };
}

test('RF-08 completo: solicitudes, cruzadas sin autoaceptar, cooldowns, aceptación, eliminación y avisos exactos', async () => {
  const fx = await createFixture();
  try {
    const alice = await fx.createUser('e2alice');
    const bob = await fx.createUser('e2bob');
    const carol = await fx.createUser('e2carol');

    // CSRF obligatorio en mutación y Content-Type JSON.
    await request(fx.app)
      .post('/api/v1/friends/requests')
      .set('Origin', fx.config.webOrigin)
      .set('Authorization', `Bearer ${alice.accessToken}`)
      .send({ targetPublicId: bob.publicId })
      .expect(403);

    // Auto-solicitud rechazada con 422.
    await alice
      .req('post', '/friends/requests', { targetPublicId: alice.publicId })
      .expect(422);

    // Alice envía solicitud a Bob por PublicNumber (8 dígitos).
    const sent = await alice
      .req('post', '/friends/requests', { targetPublicId: bob.publicNumber })
      .expect(201);
    assert.match(sent.headers['cache-control'] ?? '', /no-store/);
    assert.equal(sent.headers['referrer-policy'], 'no-referrer');
    assert.equal(sent.body.direction, 'sent');
    assert.equal(sent.body.status, 'pending');
    assert.equal(sent.body.counterpart.publicId, bob.publicId);
    const reqId = sent.body.id as string;

    // Aviso transaccional friend_request creado para Bob.
    const bobNotifs1 = await bob.req('get', '/notifications').expect(200);
    assert.equal(bobNotifs1.body.items.length, 1);
    assert.equal(bobNotifs1.body.items[0].type, 'friend_request');
    assert.deepEqual(bobNotifs1.body.items[0].target, {
      kind: 'friend_request',
      id: reqId,
    });

    // Duplicado saliente -> 409 FRIEND_REQUEST_PENDING.
    const dupOut = await alice
      .req('post', '/friends/requests', { targetPublicId: bob.publicId })
      .expect(409);
    assert.equal(dupOut.body.error.code, 'FRIEND_REQUEST_PENDING');

    // Solicitud cruzada B->A -> 409 INCOMING_FRIEND_REQUEST_EXISTS (nunca autoacepta).
    const cross = await bob
      .req('post', '/friends/requests', { targetPublicId: alice.publicId })
      .expect(409);
    assert.equal(cross.body.error.code, 'INCOMING_FRIEND_REQUEST_EXISTS');

    // Tercero no puede consultar el detalle de la solicitud.
    await carol.req('get', `/friends/requests/${reqId}`).expect(404);

    // Emisor no puede aceptar ni rechazar; destinatario no puede cancelar.
    await alice
      .req('post', `/friends/requests/${reqId}/accept`, {})
      .expect(403);
    await alice
      .req('post', `/friends/requests/${reqId}/reject`, {})
      .expect(403);
    await bob.req('post', `/friends/requests/${reqId}/cancel`, {}).expect(403);

    // Alice cancela su solicitud -> 200, cero avisos a Bob, cooldown 10 min activo.
    const cancelled = await alice
      .req('post', `/friends/requests/${reqId}/cancel`, {})
      .expect(200);
    assert.equal(cancelled.body.status, 'cancelled');
    assert.ok(cancelled.body.respondedAt);

    const coolCancel = await alice
      .req('post', '/friends/requests', { targetPublicId: bob.publicId })
      .expect(409);
    assert.equal(coolCancel.body.error.code, 'COOLDOWN_ACTIVE');
    assert.ok(coolCancel.body.error.details[0]?.cooldownUntil);

    // El perfil público refleja relationship.canSendRequest = false y cooldownUntil.
    const bobProfileFromAlice = await alice
      .req('get', `/users/${bob.publicId}`)
      .expect(200);
    assert.equal(bobProfileFromAlice.body.relationship.status, 'none');
    assert.equal(bobProfileFromAlice.body.relationship.canSendRequest, false);
    assert.ok(bobProfileFromAlice.body.relationship.cooldownUntil);

    // Bob sí puede enviar solicitud a Alice (el cooldown de cancelación es solo para el emisor).
    const bobToAlice = await bob
      .req('post', '/friends/requests', { targetPublicId: alice.publicId })
      .expect(201);
    const reqId2 = bobToAlice.body.id as string;

    // Alice rechaza -> 0 avisos a Bob, cooldown 24h activo para Bob -> Alice.
    const rejected = await alice
      .req('post', `/friends/requests/${reqId2}/reject`, {})
      .expect(200);
    assert.equal(rejected.body.status, 'rejected');
    const bobNotifsAfterReject = await bob
      .req('get', '/notifications')
      .expect(200);
    assert.equal(bobNotifsAfterReject.body.items.length, 1);

    const coolReject = await bob
      .req('post', '/friends/requests', { targetPublicId: alice.publicId })
      .expect(409);
    assert.equal(coolReject.body.error.code, 'COOLDOWN_ACTIVE');

    // Carol envía solicitud a Alice y Alice acepta -> amistad activa + aviso friend_request_accepted para Carol.
    const carolToAlice = await carol
      .req('post', '/friends/requests', { targetPublicId: alice.publicId })
      .expect(201);
    const accepted = await alice
      .req('post', `/friends/requests/${carolToAlice.body.id}/accept`, {})
      .expect(200);
    assert.equal(accepted.body.status, 'accepted');

    const carolNotifs = await carol.req('get', '/notifications').expect(200);
    assert.equal(carolNotifs.body.items.length, 1);
    assert.equal(carolNotifs.body.items[0].type, 'friend_request_accepted');

    // GET /friends paginado devuelve la amistad en ambos lados.
    const aliceFriends = await alice.req('get', '/friends').expect(200);
    assert.equal(aliceFriends.body.total, 1);
    assert.equal(aliceFriends.body.limit, 4);
    assert.equal(aliceFriends.body.items[0].user.publicId, carol.publicId);

    // Volver a enviar solicitud cuando ya son amigos -> 409 ALREADY_FRIENDS.
    const already = await carol
      .req('post', '/friends/requests', { targetPublicId: alice.publicId })
      .expect(409);
    assert.equal(already.body.error.code, 'ALREADY_FRIENDS');

    // Eliminar amistad -> 204, cero avisos a Carol, 404 si se repite.
    await alice.req('delete', `/friends/${carol.publicId}`).expect(204);
    await alice.req('delete', `/friends/${carol.publicId}`).expect(404);
    const carolNotifsAfterRemove = await carol
      .req('get', '/notifications')
      .expect(200);
    assert.equal(carolNotifsAfterRemove.body.items.length, 1);
  } finally {
    await fx.cleanup();
  }
});

test('Bloqueo bilateral atómico, coordinación con torneos, VisibilityPolicy productiva y desbloqueo sin restauración', async () => {
  const fx = await createFixture();
  try {
    const tokenPrefix = `blk${randomUUID().replaceAll('-', '').slice(0, 6)}`;
    const alice = await fx.createUser(tokenPrefix);
    const bob = await fx.createUser(tokenPrefix);
    const carol = await fx.createUser(tokenPrefix);
    const tournamentId = await fx.createTournament(alice.id, {
      members: [bob.id, carol.id],
    });

    // Establecer amistad Alice <-> Bob y una invitación de torneo pendiente entre ambos.
    const fr = await alice
      .req('post', '/friends/requests', { targetPublicId: bob.publicId })
      .expect(201);
    await bob
      .req('post', `/friends/requests/${fr.body.id}/accept`, {})
      .expect(200);
    const inv = await pool.query<{ id: string }>(
      `INSERT INTO fcmatch.tournament_invitations (tournament_id, inviter_user_id, invitee_user_id)
       VALUES ($1, $2, $3) RETURNING id`,
      [tournamentId, alice.id, bob.id],
    );
    const bobNotifsBeforeBlock = (
      await bob.req('get', '/notifications').expect(200)
    ).body.items.length;

    // Alice bloquea a Bob -> 201 sin avatar/liga, elimina amistad, invalida invitación pendiente, cero avisos.
    const blocked = await alice
      .req('post', '/blocks', { targetPublicId: bob.publicId })
      .expect(201);
    assert.equal(blocked.body.blocked.publicId, bob.publicId);
    assert.equal(blocked.body.blocked.avatar, undefined);
    assert.equal(blocked.body.blocked.leagueName, undefined);

    // Bloqueo repetido por Alice -> 409 BLOCKED_RELATIONSHIP.
    const dupBlock = await alice
      .req('post', '/blocks', { targetPublicId: bob.publicId })
      .expect(409);
    assert.equal(dupBlock.body.error.code, 'BLOCKED_RELATIONSHIP');

    // Cero avisos generados a Bob por bloqueo.
    const bobNotifsAfterBlock = (
      await bob.req('get', '/notifications').expect(200)
    ).body.items.length;
    assert.equal(bobNotifsAfterBlock, bobNotifsBeforeBlock);

    // Amistad eliminada e invitación invalidada con reason='blocked'.
    const friendsAfter = await alice.req('get', '/friends').expect(200);
    assert.equal(friendsAfter.body.total, 0);
    const invState = await pool.query<{
      status: string;
      invalidation_reason: string | null;
    }>(
      `SELECT status, invalidation_reason FROM fcmatch.tournament_invitations WHERE id = $1`,
      [inv.rows[0]!.id],
    );
    assert.deepEqual(invState.rows[0], {
      status: 'invalidated',
      invalidation_reason: 'blocked',
    });

    // GET /blocks devuelve lista paginada sin avatar.
    const blocksList = await alice.req('get', '/blocks').expect(200);
    assert.equal(blocksList.body.total, 1);
    assert.equal(blocksList.body.items[0].publicId, bob.publicId);
    assert.equal(blocksList.body.items[0].avatar, undefined);

    // VisibilityPolicy productiva: ocultamiento bilateral en GET /users y 403 PROFILE_UNAVAILABLE en GET /users/:publicId.
    const searchFromAlice = await alice
      .req('get', `/users?query=${tokenPrefix}`)
      .expect(200);
    assert.ok(
      !(searchFromAlice.body.items as { publicId: string }[]).some(
        (u) => u.publicId === bob.publicId,
      ),
    );
    const searchFromBob = await bob
      .req('get', `/users?query=${tokenPrefix}`)
      .expect(200);
    assert.ok(
      !(searchFromBob.body.items as { publicId: string }[]).some(
        (u) => u.publicId === alice.publicId,
      ),
    );

    const aliceSeesBob = await alice
      .req('get', `/users/${bob.publicId}`)
      .expect(403);
    assert.equal(aliceSeesBob.body.error.code, 'PROFILE_UNAVAILABLE');
    const bobSeesAlice = await bob
      .req('get', `/users/${alice.publicId}`)
      .expect(403);
    assert.equal(bobSeesAlice.body.error.code, 'PROFILE_UNAVAILABLE');

    // En GET /tournaments/:id/members, Bob aparece conservando su membresía pero con avatarSuppressed=true.
    const members = await alice
      .req('get', `/tournaments/${tournamentId}/members`)
      .expect(200);
    const bobMember = (
      members.body.items as { publicId: string; avatarSuppressed?: boolean }[]
    ).find((m) => m.publicId === bob.publicId);
    const carolMember = (
      members.body.items as { publicId: string; avatarSuppressed?: boolean }[]
    ).find((m) => m.publicId === carol.publicId);
    assert.equal(bobMember?.avatarSuppressed, true);
    assert.equal(carolMember?.avatarSuppressed, undefined);

    // Solicitud de amistad bloqueada en ambos sentidos con mensaje neutro.
    const blockedReq = await bob
      .req('post', '/friends/requests', { targetPublicId: alice.publicId })
      .expect(409);
    assert.equal(blockedReq.body.error.code, 'BLOCKED_RELATIONSHIP');

    // Bob bloquea independientemente a Alice (201); Alice desbloquea a Bob (204) -> bloqueo B->A sigue activo y nada se restaura.
    await bob
      .req('post', '/blocks', { targetPublicId: alice.publicId })
      .expect(201);
    await alice.req('delete', `/blocks/${bob.publicId}`).expect(204);
    assert.equal((await alice.req('get', '/blocks').expect(200)).body.total, 0);
    assert.equal((await bob.req('get', '/blocks').expect(200)).body.total, 1);
    await alice.req('get', `/users/${bob.publicId}`).expect(403);

    // Cuando Bob también desbloquea, perfiles vuelven a ser accesibles pero amistad e invitación NO se restauran.
    await bob.req('delete', `/blocks/${alice.publicId}`).expect(204);
    await alice.req('get', `/users/${bob.publicId}`).expect(200);
    assert.equal(
      (await alice.req('get', '/friends').expect(200)).body.total,
      0,
    );
  } finally {
    await fx.cleanup();
  }
});

test('Denuncias seguras (POST /reports): 6 objetivos, permisos de evidencia, deduplicación sin cuota, cambio de versión y límites', async () => {
  const fx = await createFixture({
    safetyReports: { maxPerHour: 2, maxPerDay: 5 },
  });
  try {
    const reporter = await fx.createUser('e2rep');
    const offender = await fx.createUser('e2off', {
      avatarKey: `avatars/${randomBytes(16).toString('hex')}.webp`,
    });
    const noAvatar = await fx.createUser('e2noav', { avatarKey: null });
    const outsider = await fx.createUser('e2out');

    const openTournamentId = await fx.createTournament(offender.id, {
      status: 'open',
      name: 'Torneo Ofensivo Inicial',
      description: 'Descripción ofensiva',
      members: [reporter.id],
    });
    const draftTournamentId = await fx.createTournament(offender.id, {
      status: 'draft',
      name: 'Borrador Privado',
    });

    // Crear partido y evidencia sintética en BD para validar permisos de match_evidence.
    const stageId = randomUUID();
    const roundId = randomUUID();
    const tieId = randomUUID();
    const matchId = randomUUID();
    const reportId = randomUUID();
    const evidenceId = randomUUID();
    await pool.query(
      `INSERT INTO fcmatch.stages (id, tournament_id, kind)
       VALUES ($1, $2, 'knockout')`,
      [stageId, openTournamentId],
    );
    await pool.query(
      `INSERT INTO fcmatch.rounds (id, stage_id, number)
       VALUES ($1, $2, 1)`,
      [roundId, stageId],
    );
    await pool.query(
      `INSERT INTO fcmatch.ties (id, round_id, position, home_id, away_id, status)
       VALUES ($1, $2, 1, $3, $4, 'playing')`,
      [tieId, roundId, offender.id, reporter.id],
    );
    await pool.query(
      `INSERT INTO fcmatch.matches
       (id, tournament_id, tie_id, home_id, away_id, status, leg)
       VALUES ($1, $2, $3, $4, $5, 'reported', 1)`,
      [matchId, openTournamentId, tieId, offender.id, reporter.id],
    );
    await pool.query(
      `INSERT INTO fcmatch.match_reports
       (id, match_id, reporter_id, home_score, away_score, auto_confirm_at)
       VALUES ($1, $2, $3, 2, 1, clock_timestamp() + interval '24 hours')`,
      [reportId, matchId, offender.id],
    );
    await pool.query(
      `INSERT INTO fcmatch.evidence_files
       (id, report_id, object_key, content_type, size)
       VALUES ($1, $2, $3, 'image/webp', 1234)`,
      [evidenceId, reportId, `evidences/${randomUUID()}.webp`],
    );

    // Autodenuncia -> 422; avatar ausente -> 404; borrador ajeno -> 404.
    await reporter
      .req('post', '/reports', {
        targetType: 'user',
        targetId: reporter.publicId,
        category: 'spam_or_other',
      })
      .expect(422);
    await reporter
      .req('post', '/reports', {
        targetType: 'avatar',
        targetId: noAvatar.publicId,
        category: 'violence_or_offensive',
      })
      .expect(404);
    await reporter
      .req('post', '/reports', {
        targetType: 'tournament_name',
        targetId: draftTournamentId,
        category: 'spam_or_other',
      })
      .expect(404);

    // Tercero sin acceso al partido NO puede denunciar evidencia privada -> 403 FORBIDDEN.
    await outsider
      .req('post', '/reports', {
        targetType: 'match_evidence',
        targetId: evidenceId,
        category: 'violence_or_offensive',
      })
      .expect(403);

    // Quien subió la evidencia no puede denunciar su propia evidencia -> 422.
    await offender
      .req('post', '/reports', {
        targetType: 'match_evidence',
        targetId: evidenceId,
        category: 'spam_or_other',
      })
      .expect(422);

    // Denuncia #1 (avatar) -> 201 SafetyReportReceipt.
    const r1 = await reporter
      .req('post', '/reports', {
        targetType: 'avatar',
        targetId: offender.publicNumber,
        category: 'harassment_discrimination_threats',
        detail: '  Imagen ofensiva  ',
      })
      .expect(201);
    assert.equal(r1.body.status, 'received');
    assert.ok(r1.body.id);

    // Repetir exactamente misma versión -> 409 REPORT_ALREADY_SUBMITTED y NO consume cuota.
    for (let i = 0; i < 3; i++) {
      const dup = await reporter
        .req('post', '/reports', {
          targetType: 'avatar',
          targetId: offender.publicId,
          category: 'spam_or_other',
        })
        .expect(409);
      assert.equal(dup.body.error.code, 'REPORT_ALREADY_SUBMITTED');
    }

    // Denuncia #2 (match_evidence autorizada) sigue permitida porque los duplicados no consumieron cuota (2/2 por hora).
    const r2 = await reporter
      .req('post', '/reports', {
        targetType: 'match_evidence',
        targetId: evidenceId,
        category: 'sexual_or_child_safety',
      })
      .expect(201);
    assert.equal(r2.body.status, 'received');

    // Denuncia #3 en la misma hora excede cuota configurable (2/h) -> 429 RATE_LIMITED con Retry-After.
    const limited = await reporter
      .req('post', '/reports', {
        targetType: 'tournament_name',
        targetId: openTournamentId,
        category: 'impersonation_or_privacy',
      })
      .expect(429);
    assert.equal(limited.body.error.code, 'RATE_LIMITED');
    assert.ok(Number(limited.headers['retry-after']) > 0);

    // Outsider denuncia tournament_name -> 201; al cambiar el nombre del torneo, cambia content_version y permite nueva denuncia.
    await outsider
      .req('post', '/reports', {
        targetType: 'tournament_name',
        targetId: openTournamentId,
        category: 'violence_or_offensive',
      })
      .expect(201);
    await outsider
      .req('post', '/reports', {
        targetType: 'tournament_name',
        targetId: openTournamentId,
        category: 'violence_or_offensive',
      })
      .expect(409);
    await pool.query(
      `UPDATE fcmatch.tournaments SET name = 'Torneo Ofensivo Editado' WHERE id = $1`,
      [openTournamentId],
    );
    await outsider
      .req('post', '/reports', {
        targetType: 'tournament_name',
        targetId: openTournamentId,
        category: 'violence_or_offensive',
      })
      .expect(201);

    // Ninguna denuncia genera notificaciones al denunciado.
    const offenderNotifs = await offender
      .req('get', '/notifications')
      .expect(200);
    assert.equal(offenderNotifs.body.items.length, 0);
  } finally {
    await fx.cleanup();
  }
});

test('Antiabuso de solicitudes de amistad: maxPendingSent y maxPerHour con 429 RATE_LIMITED', async () => {
  const fx = await createFixture({
    friendRequests: {
      maxPerHour: 2,
      maxPerDay: 5,
      maxPendingSent: 2,
      rejectCooldownMinutes: 1440,
      cancelCooldownMinutes: 10,
    },
  });
  try {
    const sender = await fx.createUser('e2rate');
    const t1 = await fx.createUser('e2rt1');
    const t2 = await fx.createUser('e2rt2');
    const t3 = await fx.createUser('e2rt3');

    await sender
      .req('post', '/friends/requests', { targetPublicId: t1.publicId })
      .expect(201);
    await sender
      .req('post', '/friends/requests', { targetPublicId: t2.publicId })
      .expect(201);
    const limited = await sender
      .req('post', '/friends/requests', { targetPublicId: t3.publicId })
      .expect(429);
    assert.equal(limited.body.error.code, 'RATE_LIMITED');
    assert.ok(Number(limited.headers['retry-after']) > 0);
  } finally {
    await fx.cleanup();
  }
});

test('Concurrencia real PostgreSQL: solicitudes cruzadas, bloqueos simultáneos y aceptar vs bloquear sin deadlocks 40P01', async () => {
  const fx = await createFixture();
  try {
    // 1. Solicitudes cruzadas simultáneas A->B y B->A: 1 éxito (201) + 1 conflicto (409 INCOMING_FRIEND_REQUEST_EXISTS), 0 deadlocks.
    const a1 = await fx.createUser('e2ca1');
    const b1 = await fx.createUser('e2cb1');
    const [resA1, resB1] = await Promise.all([
      a1.req('post', '/friends/requests', { targetPublicId: b1.publicId }),
      b1.req('post', '/friends/requests', { targetPublicId: a1.publicId }),
    ]);
    const crossStatuses = [resA1.status, resB1.status].sort((x, y) => x - y);
    assert.deepEqual(crossStatuses, [201, 409]);
    const loser = resA1.status === 409 ? resA1 : resB1;
    assert.equal(loser.body.error.code, 'INCOMING_FRIEND_REQUEST_EXISTS');

    // 2. Bloqueo simultáneo A->B y B->A: ambos 201 sin deadlocks, amistad eliminada.
    const a2 = await fx.createUser('e2ca2');
    const b2 = await fx.createUser('e2cb2');
    const fr2 = await a2
      .req('post', '/friends/requests', { targetPublicId: b2.publicId })
      .expect(201);
    await b2
      .req('post', `/friends/requests/${fr2.body.id}/accept`, {})
      .expect(200);
    const [blkA2, blkB2] = await Promise.all([
      a2.req('post', '/blocks', { targetPublicId: b2.publicId }),
      b2.req('post', '/blocks', { targetPublicId: a2.publicId }),
    ]);
    assert.equal(blkA2.status, 201);
    assert.equal(blkB2.status, 201);
    assert.equal((await a2.req('get', '/friends').expect(200)).body.total, 0);

    // 3. Aceptar solicitud (B) vs bloquear (A->B) simultáneamente: 0 deadlocks, nunca queda amistad activa tras bloqueo.
    const a3 = await fx.createUser('e2ca3');
    const b3 = await fx.createUser('e2cb3');
    const fr3 = await a3
      .req('post', '/friends/requests', { targetPublicId: b3.publicId })
      .expect(201);
    const [accRes, blkRes] = await Promise.all([
      b3.req('post', `/friends/requests/${fr3.body.id}/accept`, {}),
      a3.req('post', '/blocks', { targetPublicId: b3.publicId }),
    ]);
    assert.equal(blkRes.status, 201);
    assert.ok([200, 409].includes(accRes.status));
    assert.equal((await a3.req('get', '/friends').expect(200)).body.total, 0);
    assert.equal((await b3.req('get', '/friends').expect(200)).body.total, 0);
  } finally {
    await fx.cleanup();
  }
});
