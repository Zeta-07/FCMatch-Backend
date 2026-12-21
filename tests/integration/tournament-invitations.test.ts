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
import { TournamentInvitationsRepository } from '../../src/modules/tournaments/repository/invitations.js';
import { TournamentInvitationsService } from '../../src/modules/tournaments/service/invitations.js';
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
  const defaults = loadSocialLimitsConfig({});
  const limits: SocialLimitsConfig = {
    friendRequests: {
      ...defaults.friendRequests,
      ...(limitsOverride?.friendRequests ?? {}),
    },
    tournamentInvitations: {
      ...defaults.tournamentInvitations,
      ...(limitsOverride?.tournamentInvitations ?? {}),
    },
    safetyReports: {
      ...defaults.safetyReports,
      ...(limitsOverride?.safetyReports ?? {}),
    },
  };
  const passwords = await createPasswordCrypto();
  const tokens = new AccessTokens(
    randomBytes(32).toString('hex'),
    config.apiOrigin,
  );
  const noMail = async () => {
    throw new Error('Fixture Etapa 3 no envía correo');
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
  const tournamentsRepo = new TournamentsRepository(pool);
  const tournaments = new TournamentsService(tournamentsRepo, sessions);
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
  const invitations = new TournamentInvitationsService(
    new TournamentInvitationsRepository(pool),
    tournamentsRepo,
    sessions,
    friends,
    null,
    limits,
  );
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
      invitations,
      matches,
      friends,
      safety,
    },
  );
  const passwordHash = await passwords.hash('Contraseña sintética Etapa 3');
  const userIds: string[] = [];
  const tournamentIds: string[] = [];

  async function createUser(prefix: string) {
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
      `INSERT INTO fcmatch.users (id, email, username, league_name, password_hash, email_verified_at)
       VALUES ($1, $2, $3, 'Liga RF09', $4, CURRENT_TIMESTAMP)
       RETURNING id, public_id, public_number, username`,
      [id, `${id}@fcmatch.test`, username, passwordHash],
    );
    const row = inserted.rows[0]!;
    const family = randomUUID();
    const refresh = randomBytes(32).toString('base64url');
    await pool.query(
      `INSERT INTO fcmatch.sessions
       (id, family_id, user_id, refresh_token_hash, client_context, client_origin, device, expires_at)
       VALUES ($1, $1, $2, $3, 'web', $4, 'Fixture Etapa 3', CURRENT_TIMESTAMP + interval '1 day')`,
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
      method: 'get' | 'post' | 'put' | 'patch' | 'delete',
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
      req,
    };
  }

  async function makeFriends(
    a: Awaited<ReturnType<typeof createUser>>,
    b: Awaited<ReturnType<typeof createUser>>,
  ) {
    const sent = await a
      .req('post', '/friends/requests', { targetPublicId: b.publicId })
      .expect(201);
    await b
      .req('post', `/friends/requests/${sent.body.id}/accept`, {})
      .expect(200);
  }

  async function createOpenTournament(
    organizer: Awaited<ReturnType<typeof createUser>>,
    opts?: {
      maxParticipants?: number;
      organizerParticipates?: boolean;
      status?: 'draft' | 'open';
    },
  ) {
    const id = randomUUID();
    tournamentIds.push(id);
    const inviteCode = randomBytes(24).toString('base64url').slice(0, 32);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO fcmatch.tournaments
         (id, organizer_id, name, format, max_participants, advance_mode, status, invite_code)
         VALUES ($1, $2, 'Torneo RF-09', 'league', $3, 'free', $4, $5)`,
        [
          id,
          organizer.id,
          opts?.maxParticipants ?? 8,
          opts?.status ?? 'open',
          inviteCode,
        ],
      );
      await client.query(
        `INSERT INTO fcmatch.tournament_members (tournament_id, user_id, is_participant, is_collaborator)
         VALUES ($1, $2, $3, false)`,
        [id, organizer.id, opts?.organizerParticipates ?? false],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    return { id, inviteCode };
  }

  async function cleanup() {
    if (tournamentIds.length) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(
          `ALTER TABLE fcmatch.audit_log DISABLE TRIGGER USER`,
        );
        await client.query(
          `DELETE FROM fcmatch.audit_log WHERE tournament_id = ANY($1::uuid[])`,
          [tournamentIds],
        );
        await client.query(`ALTER TABLE fcmatch.audit_log ENABLE TRIGGER USER`);
        await client.query(
          'DELETE FROM fcmatch.tournament_invitations WHERE tournament_id = ANY($1::uuid[])',
          [tournamentIds],
        );
        await client.query(
          `DELETE FROM fcmatch.league_rests WHERE round_id IN (
             SELECT r.id FROM fcmatch.rounds r
             JOIN fcmatch.stages s ON s.id = r.stage_id
             WHERE s.tournament_id = ANY($1::uuid[])
           )`,
          [tournamentIds],
        );
        await client.query(
          `ALTER TABLE fcmatch.league_state DISABLE TRIGGER USER`,
        );
        await client.query(
          'DELETE FROM fcmatch.league_state WHERE tournament_id = ANY($1::uuid[])',
          [tournamentIds],
        );
        await client.query(
          `ALTER TABLE fcmatch.league_state ENABLE TRIGGER USER`,
        );
        await client.query(
          'DELETE FROM fcmatch.matches WHERE tournament_id = ANY($1::uuid[])',
          [tournamentIds],
        );
        await client.query(
          `DELETE FROM fcmatch.ties WHERE round_id IN (
             SELECT r.id FROM fcmatch.rounds r
             JOIN fcmatch.stages s ON s.id = r.stage_id
             WHERE s.tournament_id = ANY($1::uuid[])
           )`,
          [tournamentIds],
        );
        await client.query(
          `DELETE FROM fcmatch.rounds WHERE stage_id IN (
             SELECT id FROM fcmatch.stages WHERE tournament_id = ANY($1::uuid[])
           )`,
          [tournamentIds],
        );
        await client.query(
          'DELETE FROM fcmatch.stages WHERE tournament_id = ANY($1::uuid[])',
          [tournamentIds],
        );
        await client.query(
          `ALTER TABLE fcmatch.member_participation_history DISABLE TRIGGER USER`,
        );
        await client.query(
          `DELETE FROM fcmatch.member_participation_history
           WHERE member_id IN (
             SELECT id FROM fcmatch.tournament_members WHERE tournament_id = ANY($1::uuid[])
           )`,
          [tournamentIds],
        );
        await client.query(
          `ALTER TABLE fcmatch.member_participation_history ENABLE TRIGGER USER`,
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

  return { app, createUser, makeFriends, createOpenTournament, cleanup };
}

test('RF-09 ciclo completo: elegibles, permisos de organizador, invitar, rechazar/revocar con cooldown y aceptar con aviso', async () => {
  const fx = await createFixture();
  try {
    const owner = await fx.createUser('rf9own');
    const collab = await fx.createUser('rf9col');
    const friend1 = await fx.createUser('rf9fr1');
    const friend2 = await fx.createUser('rf9fr2');
    const stranger = await fx.createUser('rf9str');

    await fx.makeFriends(owner, collab);
    await fx.makeFriends(owner, friend1);
    await fx.makeFriends(owner, friend2);

    const { id: tournamentId, inviteCode } =
      await fx.createOpenTournament(owner);
    // Collab se une y se asigna como colaborador.
    const joinedCollab = await collab
      .req('post', `/tournaments/${tournamentId}/join`, { code: inviteCode })
      .expect(200);
    await owner
      .req(
        'put',
        `/tournaments/${tournamentId}/members/${joinedCollab.body.member.id}/collaborator`,
        { enabled: true },
      )
      .expect(200);

    // Colaborador NO puede gestionar invitaciones ni ver elegibles (403 FORBIDDEN).
    await collab
      .req('get', `/tournaments/${tournamentId}/invitations/eligible-friends`)
      .expect(403);
    await collab
      .req('get', `/tournaments/${tournamentId}/invitations`)
      .expect(403);
    await collab
      .req('post', `/tournaments/${tournamentId}/invitations`, {
        targetPublicId: friend1.publicId,
      })
      .expect(403);

    // No amigo rechazado con 409 INVITATION_UNAVAILABLE.
    const nonFriend = await owner
      .req('post', `/tournaments/${tournamentId}/invitations`, {
        targetPublicId: stranger.publicId,
      })
      .expect(409);
    assert.equal(nonFriend.body.error.code, 'INVITATION_UNAVAILABLE');

    // Selector eligible-friends muestra amigos con estado exacto (collab=already_member, friend1/2=eligible).
    const eligible1 = await owner
      .req('get', `/tournaments/${tournamentId}/invitations/eligible-friends`)
      .expect(200);
    assert.equal(eligible1.body.tournamentOpen, true);
    assert.equal(eligible1.body.tournamentFull, false);
    assert.equal(eligible1.body.total, 3);
    const states1 = new Map(
      (
        eligible1.body.items as {
          user: { publicId: string };
          state: string;
        }[]
      ).map((item) => [item.user.publicId, item.state]),
    );
    assert.equal(states1.get(collab.publicId), 'already_member');
    assert.equal(states1.get(friend1.publicId), 'eligible');
    assert.equal(states1.get(friend2.publicId), 'eligible');

    // Búsqueda por PublicNumber en eligible-friends.
    const searchNum = await owner
      .req(
        'get',
        `/tournaments/${tournamentId}/invitations/eligible-friends?query=${friend1.publicNumber}`,
      )
      .expect(200);
    assert.equal(searchNum.body.total, 1);
    assert.equal(searchNum.body.items[0].user.publicId, friend1.publicId);

    // Owner invita a friend1 (por PublicNumber) y a friend2 (por UUID).
    const inv1 = await owner
      .req('post', `/tournaments/${tournamentId}/invitations`, {
        targetPublicId: friend1.publicNumber,
      })
      .expect(201);
    assert.equal(inv1.body.status, 'pending');
    assert.equal(inv1.body.canAccept, true);
    assert.equal(inv1.body.alreadyMember, false);

    // Notificación tournament_invitation recibida por friend1.
    const fr1Notifs = await friend1.req('get', '/notifications').expect(200);
    assert.ok(
      (fr1Notifs.body.items as { type: string }[]).some(
        (n) => n.type === 'tournament_invitation',
      ),
    );

    // Tercero no puede consultar detalle de la invitación.
    await stranger.req('get', `/invitations/${inv1.body.id}`).expect(404);

    // friend1 rechaza -> 200, cero avisos al owner, activa cooldown 24h.
    const ownerNotifsBeforeReject = (
      await owner.req('get', '/notifications').expect(200)
    ).body.items.length;
    const rej = await friend1
      .req('post', `/invitations/${inv1.body.id}/reject`, {})
      .expect(200);
    assert.equal(rej.body.status, 'rejected');
    assert.equal(
      (await owner.req('get', '/notifications').expect(200)).body.items.length,
      ownerNotifsBeforeReject,
    );
    const cool1 = await owner
      .req('post', `/tournaments/${tournamentId}/invitations`, {
        targetPublicId: friend1.publicId,
      })
      .expect(409);
    assert.equal(cool1.body.error.code, 'COOLDOWN_ACTIVE');

    // friend2 recibe invitación, owner la revoca -> 0 avisos nuevos y cooldown 24h.
    const inv2 = await owner
      .req('post', `/tournaments/${tournamentId}/invitations`, {
        targetPublicId: friend2.publicId,
      })
      .expect(201);
    const rev = await owner
      .req(
        'post',
        `/tournaments/${tournamentId}/invitations/${inv2.body.id}/revoke`,
        {},
      )
      .expect(200);
    assert.equal(rev.body.status, 'revoked');
    const cool2 = await owner
      .req('post', `/tournaments/${tournamentId}/invitations`, {
        targetPublicId: friend2.publicId,
      })
      .expect(409);
    assert.equal(cool2.body.error.code, 'COOLDOWN_ACTIVE');

    // Nuevo amigo friend3 acepta invitación -> outcome='joined', se incorpora en misma TX y avisa al owner.
    const friend3 = await fx.createUser('rf9fr3');
    await fx.makeFriends(owner, friend3);
    const inv3 = await owner
      .req('post', `/tournaments/${tournamentId}/invitations`, {
        targetPublicId: friend3.publicId,
      })
      .expect(201);

    const receivedList = await friend3
      .req('get', '/invitations?status=pending')
      .expect(200);
    assert.equal(receivedList.body.total, 1);
    assert.equal(receivedList.body.items[0].id, inv3.body.id);

    const accepted = await friend3
      .req('post', `/invitations/${inv3.body.id}/accept`, {})
      .expect(200);
    assert.equal(accepted.body.outcome, 'joined');
    assert.equal(accepted.body.invitation.status, 'accepted');
    assert.equal(accepted.body.tournament.participantCount, 2);

    const ownerNotifsAfterAccept = await owner
      .req('get', '/notifications')
      .expect(200);
    assert.ok(
      (
        ownerNotifsAfterAccept.body.items as {
          type: string;
          target: { kind: string; id: string };
        }[]
      ).some(
        (n) =>
          n.type === 'tournament_invitation_accepted' &&
          n.target.id === inv3.body.id,
      ),
    );
  } finally {
    await fx.cleanup();
  }
});

test('RF-09 ya participa por código (aceptación idempotente sin duplicar) y torneo lleno mantiene pending', async () => {
  const fx = await createFixture();
  try {
    const owner = await fx.createUser('rf9idown');
    const inviteeA = await fx.createUser('rf9ida');
    const inviteeB = await fx.createUser('rf9idb');
    await fx.makeFriends(owner, inviteeA);
    await fx.makeFriends(owner, inviteeB);

    const { id: tournamentId, inviteCode } = await fx.createOpenTournament(
      owner,
      { maxParticipants: 8, organizerParticipates: true },
    );

    // Enviar invitación a inviteeA e inviteeB.
    const invA = await owner
      .req('post', `/tournaments/${tournamentId}/invitations`, {
        targetPublicId: inviteeA.publicId,
      })
      .expect(201);
    const invB = await owner
      .req('post', `/tournaments/${tournamentId}/invitations`, {
        targetPublicId: inviteeB.publicId,
      })
      .expect(201);

    // inviteeA se une por código -> NO autoacepta invitación ni emite aviso de aceptación.
    const ownerNotifsBeforeJoin = (
      await owner.req('get', '/notifications').expect(200)
    ).body.items.length;
    await inviteeA
      .req('post', `/tournaments/${tournamentId}/join`, { code: inviteCode })
      .expect(200);
    const detailA = await inviteeA
      .req('get', `/invitations/${invA.body.id}`)
      .expect(200);
    assert.equal(detailA.body.status, 'pending');
    assert.equal(detailA.body.alreadyMember, true);
    assert.equal(detailA.body.canAccept, true);
    assert.equal(
      (await owner.req('get', '/notifications').expect(200)).body.items.length,
      ownerNotifsBeforeJoin,
    );

    // Llenar las 6 plazas restantes (total 8/8).
    for (let i = 0; i < 6; i++) {
      const p = await fx.createUser(`rf9p${i}`);
      await p
        .req('post', `/tournaments/${tournamentId}/join`, { code: inviteCode })
        .expect(200);
    }

    // inviteeA (que ya participa) acepta incluso con torneo 8/8 -> outcome='already_member', sin duplicar plaza, avisa 1 vez al owner.
    const accA = await inviteeA
      .req('post', `/invitations/${invA.body.id}/accept`, {})
      .expect(200);
    assert.equal(accA.body.outcome, 'already_member');
    assert.equal(accA.body.tournament.participantCount, 8);
    assert.equal(accA.body.invitation.status, 'accepted');

    // inviteeB (no participa) intenta aceptar con torneo 8/8 -> 409 TOURNAMENT_FULL y la invitación SIGUE pending.
    const fullB = await inviteeB
      .req('post', `/invitations/${invB.body.id}/accept`, {})
      .expect(409);
    assert.equal(fullB.body.error.code, 'TOURNAMENT_FULL');
    const detailB = await inviteeB
      .req('get', `/invitations/${invB.body.id}`)
      .expect(200);
    assert.equal(detailB.body.status, 'pending');
    assert.equal(detailB.body.canAccept, false);
  } finally {
    await fx.cleanup();
  }
});

test('RF-09 transferencia, bloqueos post-transferencia, invalidación en start/cancel y límite antiabuso', async () => {
  const fx = await createFixture({
    tournamentInvitations: {
      maxPerHour: 3,
      maxPerDay: 10,
      cooldownMinutes: 1440,
    },
  });
  try {
    const alice = await fx.createUser('rf9trA');
    const carol = await fx.createUser('rf9trC');
    const dave = await fx.createUser('rf9trD');
    const eve = await fx.createUser('rf9trE');
    const frank = await fx.createUser('rf9trF');

    await fx.makeFriends(alice, dave);
    await fx.makeFriends(alice, eve);
    await fx.makeFriends(alice, frank);

    // Carol bloquea a Eve antes de la transferencia.
    await carol
      .req('post', '/blocks', { targetPublicId: eve.publicId })
      .expect(201);

    const { id: t1, inviteCode: c1 } = await fx.createOpenTournament(alice, {
      maxParticipants: 8,
    });
    const carolJoined = await carol
      .req('post', `/tournaments/${t1}/join`, { code: c1 })
      .expect(200);

    // Alice envía 3 invitaciones (alcanza límite configurable 3/h).
    const invDave = await alice
      .req('post', `/tournaments/${t1}/invitations`, {
        targetPublicId: dave.publicId,
      })
      .expect(201);
    const invEve = await alice
      .req('post', `/tournaments/${t1}/invitations`, {
        targetPublicId: eve.publicId,
      })
      .expect(201);
    const invFrank = await alice
      .req('post', `/tournaments/${t1}/invitations`, {
        targetPublicId: frank.publicId,
      })
      .expect(201);

    // 4ª invitación en la misma hora -> 429 RATE_LIMITED con Retry-After.
    const extraFriend = await fx.createUser('rf9trX');
    await fx.makeFriends(alice, extraFriend);
    const rateLimited = await alice
      .req('post', `/tournaments/${t1}/invitations`, {
        targetPublicId: extraFriend.publicId,
      })
      .expect(429);
    assert.equal(rateLimited.body.error.code, 'RATE_LIMITED');
    assert.ok(Number(rateLimited.headers['retry-after']) > 0);

    // Alice transfiere el torneo a Carol -> invEve se invalida por bloqueo con Carol; invDave e invFrank siguen pending.
    await alice
      .req('post', `/tournaments/${t1}/transfer`, {
        memberId: carolJoined.body.member.id,
        confirm: true,
      })
      .expect(200);

    const eveStatus = await pool.query<{
      status: string;
      invalidation_reason: string | null;
    }>(
      `SELECT status, invalidation_reason FROM fcmatch.tournament_invitations WHERE id = $1`,
      [invEve.body.id],
    );
    assert.deepEqual(eveStatus.rows[0], {
      status: 'invalidated',
      invalidation_reason: 'blocked',
    });

    // Carol (nueva organizadora) bloquea a Frank DESPUÉS de la transferencia -> invFrank también se invalida!
    await carol
      .req('post', '/blocks', { targetPublicId: frank.publicId })
      .expect(201);
    const frankStatus = await pool.query<{
      status: string;
      invalidation_reason: string | null;
    }>(
      `SELECT status, invalidation_reason FROM fcmatch.tournament_invitations WHERE id = $1`,
      [invFrank.body.id],
    );
    assert.deepEqual(frankStatus.rows[0], {
      status: 'invalidated',
      invalidation_reason: 'blocked',
    });

    // Dave acepta tras transferencia -> aviso tournament_invitation_accepted va SOLO a Carol (NO a Alice).
    const aliceNotifsBefore = (
      await alice.req('get', '/notifications').expect(200)
    ).body.items.length;
    await dave
      .req('post', `/invitations/${invDave.body.id}/accept`, {})
      .expect(200);
    const carolNotifs = await carol.req('get', '/notifications').expect(200);
    assert.ok(
      (
        carolNotifs.body.items as {
          type: string;
          target: { id: string };
        }[]
      ).some(
        (n) =>
          n.type === 'tournament_invitation_accepted' &&
          n.target.id === invDave.body.id,
      ),
    );
    assert.equal(
      (await alice.req('get', '/notifications').expect(200)).body.items.length,
      aliceNotifsBefore,
    );

    // Cancelar torneo invalida invitaciones pendientes con tournament_cancelled.
    const invCancelTarget = await fx.createUser('rf9can');
    await fx.makeFriends(carol, invCancelTarget);
    const invCan = await carol
      .req('post', `/tournaments/${t1}/invitations`, {
        targetPublicId: invCancelTarget.publicId,
      })
      .expect(201);
    await carol
      .req('post', `/tournaments/${t1}/cancel`, { confirm: true })
      .expect(200);
    const cancelRow = await pool.query<{
      status: string;
      invalidation_reason: string | null;
    }>(
      `SELECT status, invalidation_reason FROM fcmatch.tournament_invitations WHERE id = $1`,
      [invCan.body.id],
    );
    assert.deepEqual(cancelRow.rows[0], {
      status: 'invalidated',
      invalidation_reason: 'tournament_cancelled',
    });

    // Iniciar torneo (8 participantes en liga) invalida invitaciones pendientes con tournament_closed y conserva motor deportivo.
    const { id: t2, inviteCode: c2 } = await fx.createOpenTournament(carol, {
      maxParticipants: 9,
      organizerParticipates: true,
    });
    for (let i = 0; i < 7; i++) {
      const p = await fx.createUser(`rf9st${i}`);
      await p.req('post', `/tournaments/${t2}/join`, { code: c2 }).expect(200);
    }
    const lateFriend = await fx.createUser('rf9late');
    await fx.makeFriends(carol, lateFriend);
    const invLate = await carol
      .req('post', `/tournaments/${t2}/invitations`, {
        targetPublicId: lateFriend.publicId,
      })
      .expect(201);
    const started = await carol
      .req('post', `/tournaments/${t2}/start`, {})
      .expect(200);
    assert.equal(started.body.status, 'in_progress');
    const startRow = await pool.query<{
      status: string;
      invalidation_reason: string | null;
    }>(
      `SELECT status, invalidation_reason FROM fcmatch.tournament_invitations WHERE id = $1`,
      [invLate.body.id],
    );
    assert.deepEqual(startRow.rows[0], {
      status: 'invalidated',
      invalidation_reason: 'tournament_closed',
    });
  } finally {
    await fx.cleanup();
  }
});

test('Concurrencia real PostgreSQL: última plaza entre dos invitaciones y entre invitación vs código sin deadlocks 40P01', async () => {
  const fx = await createFixture();
  try {
    // Escenario A: 7/8 ocupadas, 2 amigos aceptan simultáneamente -> 1 entra (200 joined), 1 recibe 409 TOURNAMENT_FULL (sigue pending), total 8.
    const ownerA = await fx.createUser('rf9caO');
    const fA1 = await fx.createUser('rf9ca1');
    const fA2 = await fx.createUser('rf9ca2');
    await fx.makeFriends(ownerA, fA1);
    await fx.makeFriends(ownerA, fA2);

    const { id: tA, inviteCode: codeA } = await fx.createOpenTournament(
      ownerA,
      { maxParticipants: 8, organizerParticipates: true },
    );
    for (let i = 0; i < 6; i++) {
      const p = await fx.createUser(`rf9pa${i}`);
      await p
        .req('post', `/tournaments/${tA}/join`, { code: codeA })
        .expect(200);
    }
    const invA1 = await ownerA
      .req('post', `/tournaments/${tA}/invitations`, {
        targetPublicId: fA1.publicId,
      })
      .expect(201);
    const invA2 = await ownerA
      .req('post', `/tournaments/${tA}/invitations`, {
        targetPublicId: fA2.publicId,
      })
      .expect(201);

    const [resA1, resA2] = await Promise.all([
      fA1.req('post', `/invitations/${invA1.body.id}/accept`, {}),
      fA2.req('post', `/invitations/${invA2.body.id}/accept`, {}),
    ]);
    const statusesA = [resA1.status, resA2.status].sort((x, y) => x - y);
    assert.deepEqual(statusesA, [200, 409]);
    const winnerA = resA1.status === 200 ? resA1 : resA2;
    const loserA = resA1.status === 409 ? resA1 : resA2;
    assert.equal(winnerA.body.outcome, 'joined');
    assert.equal(winnerA.body.tournament.participantCount, 8);
    assert.equal(loserA.body.error.code, 'TOURNAMENT_FULL');

    const countA = await pool.query<{ total: number }>(
      `SELECT count(*)::int AS total FROM fcmatch.tournament_members
       WHERE tournament_id = $1 AND is_participant AND status = 'active'`,
      [tA],
    );
    assert.equal(countA.rows[0]?.total, 8);

    // Escenario B: 7/8 ocupadas, invitación (fB1) vs código (uB2) simultáneamente -> nunca > 8, 0 deadlocks.
    const ownerB = await fx.createUser('rf9cbO');
    const fB1 = await fx.createUser('rf9cb1');
    const uB2 = await fx.createUser('rf9cb2');
    await fx.makeFriends(ownerB, fB1);
    const { id: tB, inviteCode: codeB } = await fx.createOpenTournament(
      ownerB,
      { maxParticipants: 8, organizerParticipates: true },
    );
    for (let i = 0; i < 6; i++) {
      const p = await fx.createUser(`rf9pb${i}`);
      await p
        .req('post', `/tournaments/${tB}/join`, { code: codeB })
        .expect(200);
    }
    const invB1 = await ownerB
      .req('post', `/tournaments/${tB}/invitations`, {
        targetPublicId: fB1.publicId,
      })
      .expect(201);

    const [resInv, resJoin] = await Promise.all([
      fB1.req('post', `/invitations/${invB1.body.id}/accept`, {}),
      uB2.req('post', `/tournaments/${tB}/join`, { code: codeB }),
    ]);
    assert.equal(resJoin.status, 200);
    if (resInv.status === 200) {
      assert.equal(resInv.body.outcome, 'joined');
      assert.equal(resJoin.body.outcome, 'spectator');
    } else {
      assert.equal(resInv.status, 409);
      assert.equal(resInv.body.error.code, 'TOURNAMENT_FULL');
      assert.equal(resJoin.body.outcome, 'joined');
    }
    const countB = await pool.query<{ total: number }>(
      `SELECT count(*)::int AS total FROM fcmatch.tournament_members
       WHERE tournament_id = $1 AND is_participant AND status = 'active'`,
      [tB],
    );
    assert.equal(countB.rows[0]?.total, 8);
  } finally {
    await fx.cleanup();
  }
});
