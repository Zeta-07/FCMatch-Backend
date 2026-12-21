import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { runner } from 'node-pg-migrate';
import request from 'supertest';
import type pg from 'pg';
import { createApp } from '../../src/app.js';
import { loadConfig } from '../../src/shared/config/env.js';
import { loadIdentityConfig } from '../../src/shared/config/identity.js';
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
import type {
  ViewerRelationship,
  VisibilityPolicy,
} from '../../src/modules/users/service/visibility.js';
import { NotificationsRepository } from '../../src/modules/notifications/repository/notifications.js';
import {
  NotificationsService,
  emit,
} from '../../src/modules/notifications/service/notifications.js';

const base = loadConfig();
let pool: pg.Pool;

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
});

after(async () => {
  if (pool) await pool.end();
});

function pairOf(a: string, b: string): [string, string] {
  return a < b ? [a, b] : [b, a];
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

async function createFixture() {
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
  const passwords = await createPasswordCrypto();
  const tokens = new AccessTokens(
    randomBytes(32).toString('hex'),
    config.apiOrigin,
  );
  const noMail = async () => {
    throw new Error('Fixture sintética Fase 3 no envía correo');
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
  const profilesRepo = new ProfilesRepository(pool);
  const profiles = new ProfilesService(
    profilesRepo,
    sessions,
    registration,
    null,
    config.abuseSecret,
    noMail,
  );
  const notificationsRepo = new NotificationsRepository();
  const notifications = new NotificationsService(
    notificationsRepo,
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
    },
  );
  const passwordHash = await passwords.hash(
    'Contraseña sintética Fase 3 Etapa 1',
  );
  const userIds: string[] = [];
  const tournamentIds: string[] = [];

  async function createUser(prefix: string, leagueName = 'Liga Prueba') {
    const id = randomUUID();
    userIds.push(id);
    const suffix = id.replaceAll('-', '').slice(0, 14);
    const username = `${prefix}_${suffix}`;
    const inserted = await pool.query<{
      id: string;
      public_id: string;
      public_number: string;
      username: string;
    }>(
      `INSERT INTO fcmatch.users (id, email, username, league_name, password_hash, email_verified_at)
       VALUES ($1, $2, $3, $4, $5, CURRENT_TIMESTAMP)
       RETURNING id, public_id, public_number, username`,
      [id, `${id}@fcmatch.test`, username, leagueName, passwordHash],
    );
    const row = inserted.rows[0]!;
    const family = randomUUID();
    const refresh = randomBytes(32).toString('base64url');
    await pool.query(
      `INSERT INTO fcmatch.sessions
       (id, family_id, user_id, refresh_token_hash, client_context, client_origin, device, expires_at)
       VALUES ($1, $1, $2, $3, 'web', $4, 'Fixture Fase 3', CURRENT_TIMESTAMP + interval '1 day')`,
      [family, id, tokenDigest(refresh), config.webOrigin],
    );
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
    return {
      id: row.id,
      publicId: row.public_id,
      publicNumber: row.public_number,
      username: row.username,
      accessToken,
      context,
    };
  }

  async function createTournament(organizerId: string) {
    const id = randomUUID();
    tournamentIds.push(id);
    const code = randomBytes(24).toString('base64url').slice(0, 32);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO fcmatch.tournaments
         (id, organizer_id, name, format, max_participants, advance_mode, status, invite_code)
         VALUES ($1, $2, 'Torneo Sintético Fase 3', 'league', 8, 'free', 'open', $3)`,
        [id, organizerId, code],
      );
      await client.query(
        `INSERT INTO fcmatch.tournament_members (tournament_id, user_id, is_participant, is_collaborator)
         VALUES ($1, $2, false, false)`,
        [id, organizerId],
      );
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
          'DELETE FROM fcmatch.tournament_invitations WHERE tournament_id = ANY($1::uuid[])',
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

  return {
    app,
    config,
    sessions,
    profiles,
    notifications,
    notificationsRepo,
    createUser,
    createTournament,
    cleanup,
  };
}

test('migraciones Fase 3: restricciones, unicidad parcial e inmutabilidad en tablas sociales y denuncias', async () => {
  const fx = await createFixture();
  try {
    const alice = await fx.createUser('f3alice');
    const bob = await fx.createUser('f3bob');
    const carol = await fx.createUser('f3carol');
    const tournamentId = await fx.createTournament(alice.id);
    const [lowAB, highAB] = pairOf(alice.id, bob.id);

    // 1. friend_requests: impide auto-solicitud, par no canónico y duplicado/cruce pendiente.
    await assert.rejects(
      pool.query(
        `INSERT INTO fcmatch.friend_requests (sender_id, recipient_id, pair_low_id, pair_high_id)
         VALUES ($1, $1, $1, $1)`,
        [alice.id],
      ),
      { code: '23514' },
    );
    await assert.rejects(
      pool.query(
        `INSERT INTO fcmatch.friend_requests (sender_id, recipient_id, pair_low_id, pair_high_id)
         VALUES ($1, $2, $3, $4)`,
        [alice.id, bob.id, highAB, lowAB],
      ),
      { code: '23514' },
    );
    const fr = await pool.query<{ id: string }>(
      `INSERT INTO fcmatch.friend_requests (sender_id, recipient_id, pair_low_id, pair_high_id)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [alice.id, bob.id, lowAB, highAB],
    );
    // Solicitud cruzada B->A mientras A->B sigue pending debe fallar por índice único parcial.
    await assert.rejects(
      pool.query(
        `INSERT INTO fcmatch.friend_requests (sender_id, recipient_id, pair_low_id, pair_high_id)
         VALUES ($1, $2, $3, $4)`,
        [bob.id, alice.id, lowAB, highAB],
      ),
      { code: '23505' },
    );
    // Resolver solicitud y comprobar trigger de inmutabilidad en filas terminales.
    await pool.query(
      `UPDATE fcmatch.friend_requests
       SET status = 'rejected', responded_at = CURRENT_TIMESTAMP
       WHERE id = $1`,
      [fr.rows[0]!.id],
    );
    await assert.rejects(
      pool.query(
        `UPDATE fcmatch.friend_requests SET status = 'accepted' WHERE id = $1`,
        [fr.rows[0]!.id],
      ),
      { code: '23514' },
    );
    // Tras resolver la anterior, el mismo par puede volver a crear una solicitud pending y aceptarla.
    const fr2 = await pool.query<{ id: string }>(
      `INSERT INTO fcmatch.friend_requests (sender_id, recipient_id, pair_low_id, pair_high_id)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [bob.id, alice.id, lowAB, highAB],
    );
    await pool.query(
      `UPDATE fcmatch.friend_requests
       SET status = 'accepted', responded_at = CURRENT_TIMESTAMP
       WHERE id = $1`,
      [fr2.rows[0]!.id],
    );

    // 2. friendships: par canónico, unicidad parcial active e inmutabilidad tras removed.
    await assert.rejects(
      pool.query(
        `INSERT INTO fcmatch.friendships (user_low_id, user_high_id, origin_request_id)
         VALUES ($1, $2, $3)`,
        [highAB, lowAB, fr2.rows[0]!.id],
      ),
      { code: '23514' },
    );
    const friendship = await pool.query<{ id: string }>(
      `INSERT INTO fcmatch.friendships (user_low_id, user_high_id, origin_request_id)
       VALUES ($1, $2, $3) RETURNING id`,
      [lowAB, highAB, fr2.rows[0]!.id],
    );
    await assert.rejects(
      pool.query(
        `INSERT INTO fcmatch.friendships (user_low_id, user_high_id, origin_request_id)
         VALUES ($1, $2, $3)`,
        [lowAB, highAB, fr.rows[0]!.id],
      ),
      { code: '23505' },
    );
    await pool.query(
      `UPDATE fcmatch.friendships
       SET status = 'removed', removed_at = CURRENT_TIMESTAMP, removed_by = $2
       WHERE id = $1`,
      [friendship.rows[0]!.id, alice.id],
    );
    await assert.rejects(
      pool.query(
        `UPDATE fcmatch.friendships SET status = 'active' WHERE id = $1`,
        [friendship.rows[0]!.id],
      ),
      { code: '23514' },
    );

    // 3. user_blocks: bloqueos independientes por dirección, impide autobloqueo y duplicado en misma dirección.
    await assert.rejects(
      pool.query(
        `INSERT INTO fcmatch.user_blocks (blocker_id, blocked_id) VALUES ($1, $1)`,
        [alice.id],
      ),
      { code: '23514' },
    );
    await pool.query(
      `INSERT INTO fcmatch.user_blocks (blocker_id, blocked_id) VALUES ($1, $2)`,
      [alice.id, bob.id],
    );
    await assert.rejects(
      pool.query(
        `INSERT INTO fcmatch.user_blocks (blocker_id, blocked_id) VALUES ($1, $2)`,
        [alice.id, bob.id],
      ),
      { code: '23505' },
    );
    // B -> A sí puede coexistir de forma independiente.
    await pool.query(
      `INSERT INTO fcmatch.user_blocks (blocker_id, blocked_id) VALUES ($1, $2)`,
      [bob.id, alice.id],
    );

    // 4. tournament_invitations: unicidad parcial pending e inmutabilidad terminal.
    const inv = await pool.query<{ id: string }>(
      `INSERT INTO fcmatch.tournament_invitations (tournament_id, inviter_user_id, invitee_user_id)
       VALUES ($1, $2, $3) RETURNING id`,
      [tournamentId, alice.id, carol.id],
    );
    await assert.rejects(
      pool.query(
        `INSERT INTO fcmatch.tournament_invitations (tournament_id, inviter_user_id, invitee_user_id)
         VALUES ($1, $2, $3)`,
        [tournamentId, alice.id, carol.id],
      ),
      { code: '23505' },
    );
    await pool.query(
      `UPDATE fcmatch.tournament_invitations
       SET status = 'revoked', responded_at = CURRENT_TIMESTAMP
       WHERE id = $1`,
      [inv.rows[0]!.id],
    );
    await assert.rejects(
      pool.query(
        `UPDATE fcmatch.tournament_invitations SET status = 'accepted' WHERE id = $1`,
        [inv.rows[0]!.id],
      ),
      { code: '23514' },
    );

    // 5. safety_reports: 5 categorías exactas, sin controles en detail, deduplicación por content_version e inmutabilidad.
    const version1 = sha256Hex('profile:v1');
    const version2 = sha256Hex('profile:v2');
    await assert.rejects(
      pool.query(
        `INSERT INTO fcmatch.safety_reports
         (reporter_user_id, target_type, target_id, category, content_version, context_snapshot)
         VALUES ($1, 'profile', $2, 'legacy_invalid_category', $3, '{"username":"f3bob"}'::jsonb)`,
        [alice.id, bob.id, version1],
      ),
      { code: '23514' },
    );
    await assert.rejects(
      pool.query(
        `INSERT INTO fcmatch.safety_reports
         (reporter_user_id, target_type, target_id, category, detail, content_version, context_snapshot)
         VALUES ($1, 'profile', $2, 'harassment_discrimination_threats', $3, $4, '{}'::jsonb)`,
        [alice.id, bob.id, 'Texto con control\u0007', version1],
      ),
      { code: '23514' },
    );
    const report = await pool.query<{ id: string }>(
      `INSERT INTO fcmatch.safety_reports
       (reporter_user_id, target_type, target_id, reported_user_id, category, detail, content_version, context_snapshot)
       VALUES ($1, 'profile', $2, $2, 'sexual_or_child_safety', 'Detalle descriptivo válido', $3, '{"username":"f3bob"}'::jsonb)
       RETURNING id`,
      [alice.id, bob.id, version1],
    );
    // Misma combinación (reporter, target_type, target_id, content_version) deduplicada por UNIQUE.
    await assert.rejects(
      pool.query(
        `INSERT INTO fcmatch.safety_reports
         (reporter_user_id, target_type, target_id, category, content_version, context_snapshot)
         VALUES ($1, 'profile', $2, 'spam_or_other', $3, '{"username":"f3bob"}'::jsonb)`,
        [alice.id, bob.id, version1],
      ),
      { code: '23505' },
    );
    // Un nuevo content_version del mismo objetivo sí permite nueva denuncia.
    await pool.query(
      `INSERT INTO fcmatch.safety_reports
       (reporter_user_id, target_type, target_id, category, content_version, context_snapshot)
       VALUES ($1, 'profile', $2, 'impersonation_or_privacy', $3, '{"username":"f3bob_v2"}'::jsonb)`,
      [alice.id, bob.id, version2],
    );
    // Mutar context_snapshot o metadata inmutable falla por trigger.
    await assert.rejects(
      pool.query(
        `UPDATE fcmatch.safety_reports SET context_snapshot = '{"tampered":true}'::jsonb WHERE id = $1`,
        [report.rows[0]!.id],
      ),
      { code: '23514' },
    );
    await assert.rejects(
      pool.query(
        `UPDATE fcmatch.safety_reports SET category = 'violence_or_offensive' WHERE id = $1`,
        [report.rows[0]!.id],
      ),
      { code: '23514' },
    );
  } finally {
    await fx.cleanup();
  }
});

test('migraciones Fase 3: notifications admite avisos de aceptación y valida destinos y deduplicación', async () => {
  const fx = await createFixture();
  try {
    const user = await fx.createUser('f3notif');
    const requestId = randomUUID();
    const invitationId = randomUUID();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const inserted1 = await emit(client, {
        eventKey: `friend_request:${requestId}:accepted`,
        type: 'friend_request_accepted',
        target: { kind: 'friend_request', id: requestId },
        recipientIds: [user.id],
      });
      assert.equal(inserted1, 1);
      const inserted2 = await emit(client, {
        eventKey: `tournament_invitation:${invitationId}:accepted`,
        type: 'tournament_invitation_accepted',
        target: { kind: 'tournament_invitation', id: invitationId },
        recipientIds: [user.id],
      });
      assert.equal(inserted2, 1);
      // Duplicado exacto (mismo user_id, type, event_key) debe ser idempotente (ON CONFLICT DO NOTHING).
      const duplicate = await emit(client, {
        eventKey: `friend_request:${requestId}:accepted`,
        type: 'friend_request_accepted',
        target: { kind: 'friend_request', id: requestId },
        recipientIds: [user.id],
      });
      assert.equal(duplicate, 0);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }

    const rows = await pool.query<{
      type: string;
      target: { kind: string; id: string };
    }>(
      `SELECT type, target FROM fcmatch.notifications
       WHERE user_id = $1 AND deleted_at IS NULL ORDER BY type ASC`,
      [user.id],
    );
    assert.deepEqual(rows.rows, [
      {
        type: 'friend_request_accepted',
        target: { kind: 'friend_request', id: requestId },
      },
      {
        type: 'tournament_invitation_accepted',
        target: { kind: 'tournament_invitation', id: invitationId },
      },
    ]);

    // Destino incompatible rechazado también a nivel PostgreSQL CHECK.
    await assert.rejects(
      pool.query(
        `INSERT INTO fcmatch.notifications (user_id, type, target, event_key)
         VALUES ($1, 'friend_request_accepted', $2::jsonb, 'bad-key')`,
        [
          user.id,
          JSON.stringify({ kind: 'tournament_invitation', id: invitationId }),
        ],
      ),
      { code: '23514' },
    );
  } finally {
    await fx.cleanup();
  }
});

test('concurrencia real PostgreSQL: SessionsService.authorizedWithUsers bloquea en orden determinista sin deadlocks 40P01', async () => {
  const fx = await createFixture();
  try {
    const userA = await fx.createUser('f3conca');
    const userB = await fx.createUser('f3concb');
    const [lowId, highId] = pairOf(userA.id, userB.id);
    const rounds = 12;
    const tasks: Promise<{
      actor: string;
      lockedKeys: string[];
    }>[] = [];

    for (let i = 0; i < rounds; i++) {
      // A -> B y B -> A lanzados simultáneamente sobre conexiones reales del pool.
      tasks.push(
        fx.sessions.authorizedWithUsers(
          userA.accessToken,
          userA.context,
          [userB.id],
          async (client, actor, _root, lockedById) => {
            // Pequeña espera controlada dentro de la TX para maximizar solapamiento de locks.
            await new Promise((resolve) => setTimeout(resolve, 10));
            await client.query(`SELECT id FROM fcmatch.users WHERE id = $1`, [
              userB.id,
            ]);
            return {
              actor: actor.id,
              lockedKeys: [...lockedById.keys()],
            };
          },
        ),
      );
      tasks.push(
        fx.sessions.authorizedWithUsers(
          userB.accessToken,
          userB.context,
          [userA.id],
          async (client, actor, _root, lockedById) => {
            await new Promise((resolve) => setTimeout(resolve, 10));
            await client.query(`SELECT id FROM fcmatch.users WHERE id = $1`, [
              userA.id,
            ]);
            return {
              actor: actor.id,
              lockedKeys: [...lockedById.keys()],
            };
          },
        ),
      );
    }

    const settled = await Promise.allSettled(tasks);
    const deadlocks = settled.filter(
      (item) =>
        item.status === 'rejected' &&
        (item.reason as { code?: string })?.code === '40P01',
    );
    assert.equal(
      deadlocks.length,
      0,
      `Se produjeron ${deadlocks.length} deadlocks 40P01`,
    );
    const failures = settled.filter((item) => item.status === 'rejected');
    assert.equal(failures.length, 0);

    for (const item of settled) {
      assert.equal(item.status, 'fulfilled');
      assert.deepEqual(item.value.lockedKeys, [lowId, highId]);
    }
  } finally {
    await fx.cleanup();
  }
});

test('VisibilityPolicy en ProfilesService: ocultamiento bilateral en búsqueda y 403 PROFILE_UNAVAILABLE sin filtrar dirección', async () => {
  const fx = await createFixture();
  try {
    const tokenPrefix = `vpol${randomUUID().replaceAll('-', '').slice(0, 6)}`;
    const alice = await fx.createUser(tokenPrefix, 'Liga Alpha');
    const bob = await fx.createUser(tokenPrefix, 'Liga Beta');
    const carol = await fx.createUser(tokenPrefix, 'Liga Gamma');

    // Política de prueba conectada a fcmatch.user_blocks y fcmatch.friendships reales.
    const pgVisibility: VisibilityPolicy = {
      async isBlockedBetween(client, viewerUserId, targetUserId) {
        if (viewerUserId === targetUserId) return false;
        const result = await client.query<{ blocked: boolean }>(
          `SELECT EXISTS (
             SELECT 1 FROM fcmatch.user_blocks
             WHERE (blocker_id = $1 AND blocked_id = $2)
                OR (blocker_id = $2 AND blocked_id = $1)
           ) AS blocked`,
          [viewerUserId, targetUserId],
        );
        return result.rows[0]?.blocked ?? false;
      },
      async blockedUserIds(client, viewerUserId) {
        const result = await client.query<{ other_id: string }>(
          `SELECT CASE WHEN blocker_id = $1 THEN blocked_id ELSE blocker_id END AS other_id
           FROM fcmatch.user_blocks
           WHERE blocker_id = $1 OR blocked_id = $1`,
          [viewerUserId],
        );
        return result.rows.map((row) => row.other_id);
      },
      async relationships(client, viewerUserId, targetUserIds) {
        const result = new Map<string, ViewerRelationship>();
        if (!targetUserIds.length) return result;
        const friends = await client.query<{ other_id: string }>(
          `SELECT CASE WHEN user_low_id = $1 THEN user_high_id ELSE user_low_id END AS other_id
           FROM fcmatch.friendships
           WHERE status = 'active'
             AND ((user_low_id = $1 AND user_high_id = ANY($2::uuid[]))
               OR (user_high_id = $1 AND user_low_id = ANY($2::uuid[])))`,
          [viewerUserId, targetUserIds],
        );
        const friendSet = new Set(friends.rows.map((row) => row.other_id));
        for (const id of targetUserIds) {
          if (id === viewerUserId) {
            result.set(id, {
              status: 'self',
              requestId: null,
              canSendRequest: false,
              cooldownUntil: null,
            });
          } else if (friendSet.has(id)) {
            result.set(id, {
              status: 'friends',
              requestId: null,
              canSendRequest: false,
              cooldownUntil: null,
            });
          } else {
            result.set(id, {
              status: 'none',
              requestId: null,
              canSendRequest: true,
              cooldownUntil: null,
            });
          }
        }
        return result;
      },
    };
    fx.profiles.setVisibilityPolicy(pgVisibility);

    // Alice y Carol son amigas; Alice bloquea a Bob.
    const [lowAC, highAC] = pairOf(alice.id, carol.id);
    const acReq = await pool.query<{ id: string }>(
      `INSERT INTO fcmatch.friend_requests (sender_id, recipient_id, pair_low_id, pair_high_id, status, responded_at)
       VALUES ($1, $2, $3, $4, 'accepted', CURRENT_TIMESTAMP) RETURNING id`,
      [alice.id, carol.id, lowAC, highAC],
    );
    await pool.query(
      `INSERT INTO fcmatch.friendships (user_low_id, user_high_id, origin_request_id)
       VALUES ($1, $2, $3)`,
      [lowAC, highAC, acReq.rows[0]!.id],
    );
    await pool.query(
      `INSERT INTO fcmatch.user_blocks (blocker_id, blocked_id) VALUES ($1, $2)`,
      [alice.id, bob.id],
    );

    // 1. Búsqueda de Alice por prefijo común excluye a Bob y devuelve relationship='friends' para Carol.
    const searchAlice = await request(fx.app)
      .get('/api/v1/users')
      .query({ query: tokenPrefix })
      .set('Origin', fx.config.webOrigin)
      .set('Authorization', `Bearer ${alice.accessToken}`)
      .expect(200);
    assert.match(searchAlice.headers['cache-control'] ?? '', /no-store/);
    assert.equal(searchAlice.headers['referrer-policy'], 'no-referrer');
    const aliceIds = (searchAlice.body.items as { publicId: string }[]).map(
      (item) => item.publicId,
    );
    assert.ok(!aliceIds.includes(bob.publicId), 'Alice no debe ver a Bob');
    const carolItem = (
      searchAlice.body.items as {
        publicId: string;
        relationship?: ViewerRelationship;
      }[]
    ).find((item) => item.publicId === carol.publicId);
    assert.deepEqual(carolItem?.relationship, {
      status: 'friends',
      requestId: null,
      canSendRequest: false,
      cooldownUntil: null,
    });

    // 2. Búsqueda de Bob (el bloqueado) tampoco ve a Alice ni por nombre ni por número público.
    const searchBob = await request(fx.app)
      .get('/api/v1/users')
      .query({ query: tokenPrefix })
      .set('Origin', fx.config.webOrigin)
      .set('Authorization', `Bearer ${bob.accessToken}`)
      .expect(200);
    const bobIds = (searchBob.body.items as { publicId: string }[]).map(
      (item) => item.publicId,
    );
    assert.ok(!bobIds.includes(alice.publicId), 'Bob no debe ver a Alice');
    assert.ok(bobIds.includes(carol.publicId), 'Bob sí debe ver a Carol');

    const searchBobNumber = await request(fx.app)
      .get('/api/v1/users')
      .query({ publicNumber: alice.publicNumber })
      .set('Origin', fx.config.webOrigin)
      .set('Authorization', `Bearer ${bob.accessToken}`)
      .expect(200);
    assert.deepEqual(searchBobNumber.body.items, []);

    // 3. GET /users/:publicId con bloqueo bilateral devuelve 403 PROFILE_UNAVAILABLE en ambos sentidos.
    const aliceViewsBob = await request(fx.app)
      .get(`/api/v1/users/${bob.publicId}`)
      .set('Origin', fx.config.webOrigin)
      .set('Authorization', `Bearer ${alice.accessToken}`)
      .expect(403);
    assert.equal(aliceViewsBob.body.error.code, 'PROFILE_UNAVAILABLE');
    assert.equal(
      aliceViewsBob.body.error.message,
      'Este perfil no está disponible.',
    );

    const bobViewsAlice = await request(fx.app)
      .get(`/api/v1/users/${alice.publicId}`)
      .set('Origin', fx.config.webOrigin)
      .set('Authorization', `Bearer ${bob.accessToken}`)
      .expect(403);
    assert.equal(bobViewsAlice.body.error.code, 'PROFILE_UNAVAILABLE');
    assert.equal(
      bobViewsAlice.body.error.message,
      'Este perfil no está disponible.',
    );

    // 4. GET /users/:publicId con Bearer válido sin bloqueo incluye relationship.
    const aliceViewsCarol = await request(fx.app)
      .get(`/api/v1/users/${carol.publicId}`)
      .set('Origin', fx.config.webOrigin)
      .set('Authorization', `Bearer ${alice.accessToken}`)
      .expect(200);
    assert.deepEqual(aliceViewsCarol.body.relationship, {
      status: 'friends',
      requestId: null,
      canSendRequest: false,
      cooldownUntil: null,
    });

    // 5. GET /users/:publicId anónimo conserva retrocompatibilidad (200 sin relationship).
    const anonymousView = await request(fx.app)
      .get(`/api/v1/users/${bob.publicId}`)
      .expect(200);
    assert.equal(anonymousView.body.publicId, bob.publicId);
    assert.equal(anonymousView.body.relationship, undefined);

    // 6. GET /users/:publicId con Authorization inválido devuelve 401 UNAUTHENTICATED.
    const invalidAuth = await request(fx.app)
      .get(`/api/v1/users/${bob.publicId}`)
      .set('Origin', fx.config.webOrigin)
      .set('Authorization', 'Bearer token-invalido')
      .expect(401);
    assert.equal(invalidAuth.body.error.code, 'UNAUTHENTICATED');
  } finally {
    await fx.cleanup();
  }
});
