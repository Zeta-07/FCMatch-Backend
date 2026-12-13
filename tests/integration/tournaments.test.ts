import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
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
import {
  RegistrationService,
  tokenDigest,
} from '../../src/modules/users/service/registration.js';
import { SessionsService } from '../../src/modules/users/service/sessions.js';
import {
  AccessTokens,
  type BrowserContext,
} from '../../src/modules/users/service/access-token.js';
import { createPasswordCrypto } from '../../src/modules/users/service/password.js';
import { TournamentsRepository } from '../../src/modules/tournaments/repository/tournaments.js';
import { TournamentsService } from '../../src/modules/tournaments/service/tournaments.js';
import { MatchesService } from '../../src/modules/matches/service/matches.js';
import { MatchesRepository } from '../../src/modules/matches/repository/matches.js';
import { NotificationsRepository } from '../../src/modules/notifications/repository/notifications.js';
import { NotificationsService } from '../../src/modules/notifications/service/notifications.js';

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

const complete = {
  name: 'Liga de prueba',
  description: 'Fixture Fase 4',
  format: 'league',
  maxParticipants: 8,
  advanceMode: 'free',
  startDate: '2099-01-01T00:00:00.000Z',
} as const;

async function fixture(competition = false) {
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
    throw new Error('Fixture Fase 4 no debe enviar correo');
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
  const service = new TournamentsService(
    new TournamentsRepository(pool),
    sessions,
  );
  const matches = competition
    ? new MatchesService(new MatchesRepository(pool), sessions, service, null)
    : undefined;
  if (matches) service.configureCompetition(matches);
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
      tournaments: service,
      notifications,
      ...(matches ? { matches } : {}),
    },
  );
  const userIds: string[] = [];
  const passwordHash = await passwords.hash('Contraseña sintética de torneos');
  async function user() {
    const id = randomUUID();
    userIds.push(id);
    await pool.query(
      `INSERT INTO fcmatch.users (id,email,username,password_hash,email_verified_at) VALUES ($1,$2,$3,$4,CURRENT_TIMESTAMP)`,
      [
        id,
        `${id}@fcmatch.test`,
        `t_${id.replaceAll('-', '').slice(0, 24)}`,
        passwordHash,
      ],
    );
    const family = randomUUID();
    const refresh = randomBytes(32).toString('base64url');
    await pool.query(
      `INSERT INTO fcmatch.sessions (id,family_id,user_id,refresh_token_hash,client_context,client_origin,device,expires_at) VALUES ($1,$1,$2,$3,'web',$4,'Fixture Fase 4',CURRENT_TIMESTAMP + interval '1 day')`,
      [family, id, tokenDigest(refresh), config.webOrigin],
    );
    const bootstrap = await request(app)
      .get('/api/v1/auth/csrf')
      .set('Origin', config.webOrigin)
      .set('Cookie', `fcmatch_refresh_web=${refresh}`)
      .expect(200);
    const jar = new Map([['fcmatch_refresh_web', refresh]]);
    for (const cookie of (bootstrap.headers['set-cookie'] ??
      []) as unknown as string[]) {
      const first = cookie.split(';')[0]!;
      const equal = first.indexOf('=');
      const name = first.slice(0, equal);
      const value = first.slice(equal + 1);
      if (value) jar.set(name, value);
      else jar.delete(name);
    }
    const cookies = [...jar]
      .map(([name, value]) => `${name}=${value}`)
      .join('; ');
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
    function req(
      method: 'get' | 'post' | 'patch' | 'put',
      path = '',
      csrf = true,
    ) {
      return api(method, `/tournaments${path}`, csrf);
    }
    function api(
      method: 'get' | 'post' | 'patch' | 'put',
      path: string,
      csrf = true,
    ) {
      const agent = request(app);
      const result = agent[method](`/api/v1${path}`)
        .set('Origin', config.webOrigin)
        .set('Authorization', `Bearer ${accessToken}`)
        .set('Cookie', cookies);
      if (csrf) result.set('X-CSRF-Token', bootstrap.body.csrfToken);
      return result;
    }
    return { id, accessToken, context, req, api };
  }
  return {
    app,
    user,
    service,
    sessions,
    async close() {
      // Transferencias solo entre usuarios de esta fixture; nunca se borran datos ajenos.
      const owned = await pool.query<{ id: string }>(
        'SELECT id FROM fcmatch.tournaments WHERE organizer_id=ANY($1::uuid[])',
        [userIds],
      );
      const ids = owned.rows.map((row) => row.id);
      if (
        (
          await pool.query(
            'SELECT 1 FROM fcmatch.stages WHERE tournament_id=ANY($1::uuid[]) LIMIT 1',
            [ids],
          )
        ).rowCount
      )
        return;
      // Audited synthetic scenarios remain exclusively in _test: never disable
      // append-only audit guards to clean a fixture.
      if (
        (
          await pool.query(
            'SELECT 1 FROM fcmatch.audit_log WHERE tournament_id=ANY($1::uuid[]) LIMIT 1',
            [ids],
          )
        ).rowCount
      )
        return;
      const cleanup = await pool.connect();
      try {
        await cleanup.query('BEGIN');
        await cleanup.query(
          'DELETE FROM fcmatch.tournament_members WHERE tournament_id=ANY($1::uuid[])',
          [ids],
        );
        await cleanup.query(
          'DELETE FROM fcmatch.tournaments WHERE id=ANY($1::uuid[])',
          [ids],
        );
        await cleanup.query('COMMIT');
      } catch (error) {
        await cleanup.query('ROLLBACK');
        throw error;
      } finally {
        cleanup.release();
      }
      await pool.query(
        'DELETE FROM fcmatch.notifications WHERE user_id=ANY($1::uuid[])',
        [userIds],
      );
      await pool.query(
        'DELETE FROM fcmatch.sessions WHERE user_id=ANY($1::uuid[])',
        [userIds],
      );
      await pool.query('DELETE FROM fcmatch.users WHERE id=ANY($1::uuid[])', [
        userIds,
      ]);
    },
  };
}
type Actor = Awaited<ReturnType<Awaited<ReturnType<typeof fixture>>['user']>>;
async function create(owner: Actor, input: object = complete) {
  const response = await owner.req('post').send(input).expect(201);
  assert.equal(typeof response.body.id, 'string');
  assert.equal(typeof response.body.inviteCode, 'string');
  assert.match(response.body.inviteCode, /^[A-Za-z0-9_-]{32}$/);
  return response.body as { id: string; inviteCode: string; status: string };
}
async function join(
  who: Actor,
  tournament: { id: string; inviteCode: string },
) {
  return who
    .req('post', `/${tournament.id}/join`)
    .send({ code: tournament.inviteCode });
}
function privateFree(value: unknown) {
  const text = JSON.stringify(value);
  assert.doesNotMatch(
    text,
    /"(?:email|password_hash|passwordHash|refresh_token_hash|inviteCode|invite_code|evidence|csrfFamily)"/,
  );
}

test('torneos reales: borrador pasa a abierto; propietario no ocupa plaza; vistas públicas mínimas', async () => {
  const f = await fixture();
  try {
    const owner = await f.user();
    const outsider = await f.user();
    const draft = await create(owner, {});
    assert.equal(draft.status, 'draft');
    await owner.req('patch', `/${draft.id}`).send(complete).expect(200);
    const detail = await owner.req('get', `/${draft.id}`).expect(200);
    assert.equal(detail.body.status, 'open');
    const initialMembers = (await owner.req('get', `/${draft.id}/members`)).body
      .items;
    assert.equal(initialMembers.length, 1);
    assert.equal(initialMembers[0].isParticipant, false);
    assert.equal((await outsider.req('get', `/${draft.id}`)).status, 404);
    assert.equal(
      (await outsider.req('get', `/${draft.id}/members`)).status,
      404,
    );
    for (const path of [
      `/join/${draft.inviteCode}`,
      `/spectate/${draft.inviteCode}`,
    ]) {
      const response = await request(f.app)
        .get(`/api/v1/tournaments${path}`)
        .expect(200);
      privateFree(response.body);
      assert.equal(response.headers['cache-control'], 'no-store');
    }
    assert.equal(
      (await owner.req('get', `/${draft.id}`)).body.participantCount,
      0,
      'GET público no inscribe',
    );
    assert.ok([200, 201].includes((await join(owner, draft)).status));
    assert.equal(
      (await owner.req('get', `/${draft.id}/members`)).body.items.length,
      1,
    );
  } finally {
    await f.close();
  }
});

test('torneos reales: DTO estricto, enums y límites de cada formato', async () => {
  const f = await fixture();
  try {
    const owner = await f.user();
    for (const [format, maximum] of [
      ['league', 20],
      ['knockout', 64],
      ['groups', 32],
    ] as const) {
      for (const maxParticipants of [8, maximum]) {
        const input = {
          ...complete,
          format,
          maxParticipants,
          ...(format === 'knockout' ? { advanceMode: null } : {}),
        };
        await create(owner, input);
      }
      for (const maxParticipants of [7, maximum + 1, 8.5])
        await owner
          .req('post')
          .send({ ...complete, format, maxParticipants })
          .expect(422);
    }
    for (const input of [
      { ...complete, name: '' },
      { ...complete, name: ' '.repeat(4) },
      { ...complete, name: 'x'.repeat(121) },
      { ...complete, description: 'x'.repeat(2001) },
      { ...complete, format: 'football' },
      { ...complete, advanceMode: 'scheduled' },
      { ...complete, startDate: 'invalid' },
      { ...complete, format: 'knockout', advanceMode: 'rounds' },
      { ...complete, status: 'finished' },
      { ...complete, organizerId: owner.id },
      { ...complete, inviteCode: 'chosen' },
      { ...complete, pointsForWin: 5 },
      { ...complete, matchDeadline: 24 },
      { ...complete, seedMode: 'manual' },
    ])
      await owner.req('post').send(input).expect(422);
  } finally {
    await f.close();
  }
});

test('torneos reales: lista privada paginada y miembros sin correo', async () => {
  const f = await fixture();
  try {
    const owner = await f.user();
    const player = await f.user();
    const outsider = await f.user();
    const first = await create(owner);
    const second = await create(owner);
    await join(player, first);
    const one = await owner.req('get').query({ page: 1, limit: 1 }).expect(200);
    const two = await owner.req('get').query({ page: 2, limit: 1 }).expect(200);
    assert.equal(one.body.items.length, 1);
    assert.equal(two.body.items.length, 1);
    assert.notEqual(one.body.items[0].id, two.body.items[0].id);
    assert.deepEqual(
      new Set([one.body.items[0].id, two.body.items[0].id]),
      new Set([first.id, second.id]),
    );
    assert.equal((await outsider.req('get')).body.items.length, 0);
    assert.equal((await player.req('get')).body.items.length, 1);
    const members = await player
      .req('get', `/${first.id}/members`)
      .query({ page: 1, limit: 1 })
      .expect(200);
    assert.equal(members.body.items.length, 1);
    privateFree(members.body);
    assert.equal(typeof members.body.items[0].publicNumber, 'string');
    assert.match(members.body.items[0].publicNumber, /^[0-9]+$/);
    for (const query of [
      { page: 0 },
      { limit: 0 },
      { page: 1.5 },
      { limit: 101 },
      { page: ['1', '2'] },
      { userId: outsider.id },
    ]) {
      await owner.req('get').query(query).expect(422);
      await owner.req('get', `/${first.id}/members`).query(query).expect(422);
    }
  } finally {
    await f.close();
  }
});

test('torneos reales: último cupo concurrente y duplicado no crean miembros parciales', async () => {
  const f = await fixture();
  try {
    const owner = await f.user();
    const tournament = await create(owner);
    const players: Actor[] = [];
    for (let i = 0; i < 9; i++) players.push(await f.user());
    for (const player of players.slice(0, 7))
      assert.ok([200, 201].includes((await join(player, tournament)).status));
    const race = await Promise.all(
      players.slice(7).map((player) => join(player, tournament)),
    );
    assert.ok(race.every((response) => response.status === 200));
    assert.deepEqual(race.map((r) => r.body.outcome).sort(), [
      'joined',
      'spectator',
    ]);
    const duplicate = await join(players[0]!, tournament);
    assert.equal(duplicate.status, 200);
    assert.equal(duplicate.body.outcome, 'joined');
    const members = await owner
      .req('get', `/${tournament.id}/members`)
      .expect(200);
    assert.equal(
      members.body.items.filter(
        (member: { isParticipant: boolean }) => member.isParticipant,
      ).length,
      8,
    );
    const stored = await pool.query(
      "SELECT count(*)::int AS count FROM fcmatch.tournament_members WHERE tournament_id=$1 AND is_participant AND status='active'",
      [tournament.id],
    );
    assert.equal(stored.rows[0].count, 8);
    const spectator = await request(f.app)
      .get(`/api/v1/tournaments/spectate/${tournament.inviteCode}`)
      .expect(200);
    privateFree(spectator.body);
  } finally {
    await f.close();
  }
});

test('torneos reales: bajar capacidad y join simultáneos mantienen invariante', async () => {
  const f = await fixture();
  try {
    const owner = await f.user();
    const tournament = await create(owner, { ...complete, maxParticipants: 9 });
    const players: Actor[] = [];
    for (let i = 0; i < 9; i++) players.push(await f.user());
    for (const player of players.slice(0, 8)) await join(player, tournament);
    const race = await Promise.all([
      owner.req('patch', `/${tournament.id}`).send({ maxParticipants: 8 }),
      join(players[8]!, tournament),
    ]);
    assert.ok([200, 409].includes(race[0]!.status));
    assert.equal(race[1]!.status, 200);
    assert.equal(
      race[1]!.body.outcome,
      race[0]!.status === 200 ? 'spectator' : 'joined',
    );
    const state = await pool.query(
      `SELECT t.max_participants,count(m.id)::int AS count FROM fcmatch.tournaments t LEFT JOIN fcmatch.tournament_members m ON m.tournament_id=t.id AND m.is_participant AND m.status='active' WHERE t.id=$1 GROUP BY t.id`,
      [tournament.id],
    );
    assert.ok(state.rows[0].count <= state.rows[0].max_participants);
    if (state.rows[0].count === 8)
      await owner
        .req('patch', `/${tournament.id}`)
        .send({ maxParticipants: 9 })
        .expect(200);
    await join(players[8]!, tournament);
    await owner
      .req('patch', `/${tournament.id}`)
      .send({ maxParticipants: 8 })
      .expect(409);
  } finally {
    await f.close();
  }
});

async function memberId(owner: Actor, tournamentId: string, userId: string) {
  const response = await owner
    .req('get', `/${tournamentId}/members`)
    .query({ limit: 50 })
    .expect(200);
  // El ID de cuenta privado no forma parte de la proyección pública; resuelve solo en la fixture.
  const row = await pool.query<{ id: string }>(
    'SELECT id FROM fcmatch.tournament_members WHERE tournament_id=$1 AND user_id=$2',
    [tournamentId, userId],
  );
  assert.ok(
    response.body.items.some(
      (member: { id: string }) => member.id === row.rows[0]?.id,
    ),
  );
  return row.rows[0]!.id;
}

for (const format of ['league', 'groups', 'knockout'] as const)
  test(`A3 HTTP ${format}: borrador completo privado, publicación explícita e inicio validado`, async () => {
    const f = await fixture(true);
    try {
      const owner = await f.user(),
        player = await f.user();
      const t = await create(owner, {
        ...complete,
        format,
        advanceMode: format === 'knockout' ? null : 'free',
        publication: 'draft',
      });
      const path = `/${t.id}`;
      assert.equal(t.status, 'draft');
      assert.equal((await owner.req('get', path)).body.name, complete.name);
      assert.equal(
        (
          await pool.query(
            'SELECT publication_mode FROM fcmatch.tournaments WHERE id=$1',
            [t.id],
          )
        ).rows[0].publication_mode,
        'explicit',
      );
      await request(f.app)
        .get(`/api/v1/tournaments/join/${t.inviteCode}`)
        .expect(404);
      await request(f.app)
        .get(`/api/v1/tournaments/spectate/${t.inviteCode}`)
        .expect(404);
      await owner.req('post', `${path}/start`).send({}).expect(409);
      assert.equal((await join(player, t)).status, 409);
      await player.req('get', path).expect(404);
      await player.req('patch', path).send({ publication: 'open' }).expect(403);
      await owner
        .req('patch', path, false)
        .send({ publication: 'open' })
        .expect(403);
      await owner
        .req('patch', path)
        .send({ name: 'Edición sin publicar' })
        .expect(200);
      assert.equal((await owner.req('get', path)).body.status, 'draft');
      assert.equal(
        (
          await pool.query(
            'SELECT count(*)::int AS n FROM fcmatch.matches WHERE tournament_id=$1',
            [t.id],
          )
        ).rows[0].n,
        0,
      );
      const opened = await owner
        .req('patch', path)
        .send({ publication: 'open' })
        .expect(200);
      assert.equal(opened.body.status, 'open');
      assert.equal(opened.body.participantCount, 0);
      await owner.req('patch', path).send({ publication: 'draft' }).expect(409);
      assert.equal((await join(player, t)).status, 200);
      await owner.req('post', `${path}/start`).send({}).expect(422);
      for (let n = 1; n < 8; n++)
        assert.equal((await join(await f.user(), t)).status, 200);
      await owner.req('post', `${path}/start`).send({}).expect(200);
      await owner.req('patch', path).send({ publication: 'open' }).expect(409);
      assert.ok(
        (
          await pool.query(
            'SELECT 1 FROM fcmatch.matches WHERE tournament_id=$1',
            [t.id],
          )
        ).rowCount,
      );
    } finally {
      await f.close();
    }
  });

test('A3 HTTP: publicación incompleta o inválida no abre ni modifica el borrador', async () => {
  const f = await fixture();
  try {
    const owner = await f.user();
    await owner.req('post').send({ publication: 'open' }).expect(422);
    for (const publication of [null, true, 'published', 'cancelled'])
      await owner
        .req('post')
        .send({ ...complete, publication })
        .expect(422);
    const t = await create(owner, { publication: 'draft' });
    await owner
      .req('patch', `/${t.id}`)
      .send({ publication: 'open' })
      .expect(422);
    assert.equal((await owner.req('get', `/${t.id}`)).body.status, 'draft');
    await owner.req('patch', `/${t.id}`).send(complete).expect(200);
    assert.equal((await owner.req('get', `/${t.id}`)).body.status, 'draft');
  } finally {
    await f.close();
  }
});

test('A3 HTTP: publicación y edición incompleta concurrentes conservan la validación', async () => {
  const f = await fixture();
  try {
    const owner = await f.user();
    const t = await create(owner, { ...complete, publication: 'draft' }),
      path = `/${t.id}`;
    const [publish, clear] = await Promise.all([
      owner.req('patch', path).send({ publication: 'open' }),
      owner.req('patch', path).send({ name: null }),
    ]);
    const current = (await owner.req('get', path)).body;
    if (publish.status === 200) {
      assert.equal(clear.status, 409);
      assert.equal(current.status, 'open');
      assert.equal(current.name, complete.name);
    } else {
      assert.equal(publish.status, 422);
      assert.equal(clear.status, 200);
      assert.equal(current.status, 'draft');
      assert.equal(current.name, null);
    }
    assert.equal(current.participantCount, 0);
    assert.equal(
      (
        await pool.query(
          'SELECT publication_mode FROM fcmatch.tournaments WHERE id=$1',
          [t.id],
        )
      ).rows[0].publication_mode,
      'explicit',
    );
  } finally {
    await f.close();
  }
});

test('A3 HTTP: MATCH_BLOCKED distingue acciones, no bloquea consultas ni oculta permisos', async () => {
  const f = await fixture(true);
  try {
    const owner = await f.user(),
      players = [];
    const t = await create(owner, {
      ...complete,
      format: 'knockout',
      advanceMode: null,
    });
    for (let n = 0; n < 8; n++) {
      const actor = await f.user();
      players.push(actor);
      await join(actor, t);
    }
    await owner.req('post', `/${t.id}/start`).send({}).expect(200);
    const blocked = (
      await pool.query(
        "SELECT * FROM fcmatch.matches WHERE tournament_id=$1 AND status='blocked' ORDER BY leg LIMIT 1",
        [t.id],
      )
    ).rows[0];
    const actor = players.find((p) => p.id === blocked.home_id)!;
    const unrelated = players.find(
      (p) => p.id !== blocked.home_id && p.id !== blocked.away_id,
    )!;
    const path = `/matches/${blocked.id}`;
    const result = await actor
      .api('post', `${path}/report`)
      .send({})
      .expect(409);
    assert.equal(result.body.error.code, 'MATCH_BLOCKED');
    assert.match(result.body.error.message, /bloqueado.*previos/u);
    assert.deepEqual(result.body.error.details, []);
    assert.equal(
      (await actor.api('patch', `${path}/report`).send({}).expect(409)).body
        .error.code,
      'MATCH_BLOCKED',
    );
    assert.equal(
      (
        await actor
          .api('post', `${path}/confirm`)
          .send({ version: 999 })
          .expect(409)
      ).body.error.code,
      'MATCH_BLOCKED',
    );
    assert.equal(
      (
        await actor
          .api('post', `${path}/dispute`)
          .send({ version: 999, reason: 'No corresponde' })
          .expect(409)
      ).body.error.code,
      'MATCH_BLOCKED',
    );
    assert.equal(
      (
        await owner
          .api('put', `${path}/result`)
          .send({ homeScore: 1, awayScore: 0 })
          .expect(409)
      ).body.error.code,
      'MATCH_BLOCKED',
    );
    await unrelated
      .api('post', `${path}/confirm`)
      .send({ version: 1 })
      .expect(403);
    assert.equal(
      (await actor.api('get', path).expect(200)).body.status,
      'blocked',
    );
    await owner.api('get', `${path}/audit`).expect(200);
    const pending = (
      await pool.query(
        "SELECT * FROM fcmatch.matches WHERE tournament_id=$1 AND status='pending' LIMIT 1",
        [t.id],
      )
    ).rows[0];
    const pendingActor = players.find((p) => p.id === pending.home_id)!;
    assert.equal(
      (
        await pendingActor
          .api('post', `/matches/${pending.id}/confirm`)
          .send({ version: 999 })
          .expect(409)
      ).body.error.code,
      'MATCH_STATE_CONFLICT',
    );
    assert.equal(
      (
        await pool.query(
          'SELECT count(*)::int AS n FROM fcmatch.match_reports WHERE match_id=$1',
          [blocked.id],
        )
      ).rows[0].n,
      0,
    );
    assert.equal(
      (
        await pool.query(
          'SELECT count(*)::int AS n FROM fcmatch.audit_log WHERE match_id=$1',
          [blocked.id],
        )
      ).rows[0].n,
      0,
    );
  } finally {
    await f.close();
  }
});

test('bajas A2 HTTP: explicación obligatoria y dos expulsiones concurrentes no duplican auditoría ni aviso', async () => {
  const f = await fixture();
  try {
    const owner = await f.user(),
      player = await f.user(),
      other = await f.user();
    const tournament = await create(owner),
      path = `/${tournament.id}`;
    await join(player, tournament);
    await join(other, tournament);
    const id = await memberId(owner, tournament.id, player.id);
    for (const explanation of [
      undefined,
      '',
      '   ',
      'x'.repeat(501),
      24,
      'motivo\u0000oculto',
    ]) {
      await owner
        .req('post', `${path}/members/${id}/removal`)
        .send({ reason: 'expelled', confirm: true, explanation })
        .expect(422);
    }
    await owner
      .req('post', `${path}/members/${id}/removal`)
      .send({ reason: 'expelled', confirm: false, explanation: 'Explicación' })
      .expect(422);
    await other
      .req('post', `${path}/members/${id}/removal`)
      .send({ reason: 'expelled', confirm: true, explanation: 'Sin permiso' })
      .expect(403);
    const responses = await Promise.all(
      [1, 2].map(() =>
        owner.req('post', `${path}/members/${id}/removal`).send({
          reason: 'expelled',
          confirm: true,
          explanation: '  Incumplimiento privado  ',
        }),
      ),
    );
    assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409]);
    const audits = (
      await pool.query(
        "SELECT * FROM fcmatch.audit_log WHERE tournament_id=$1 AND action='tournament_member_removed'",
        [tournament.id],
      )
    ).rows;
    assert.equal(audits.length, 1);
    assert.equal(audits[0].actor_id, owner.id);
    assert.equal(audits[0].data.explanation, 'Incumplimiento privado');
    const notices = (
      await pool.query(
        "SELECT * FROM fcmatch.notifications WHERE type='participation_expelled' AND event_key=$1",
        [`member-removal:${audits[0].id}`],
      )
    ).rows;
    assert.equal(notices.length, 1);
    assert.equal(notices[0].user_id, player.id);
    const noticePath = `${path}/removal-notices/${notices[0].id}`;
    await request(f.app).get(`/api/v1/tournaments${noticePath}`).expect(401);
    const notice = await player.req('get', noticePath).expect(200);
    assert.equal(notice.headers['cache-control'], 'no-store');
    assert.equal(notice.body.reason, 'expelled');
    assert.equal(notice.body.audience, 'self');
    assert.equal(notice.body.explanation, 'Incumplimiento privado');
    await owner.req('get', noticePath).expect(404);
    await other.req('get', noticePath).expect(404);
    await player.req('get', `${path}/removal-notices/no-uuid`).expect(422);
    assert.deepEqual(notices[0].target, {
      kind: 'tournament',
      id: tournament.id,
      section: 'overview',
    });
    const view = (await owner.req('get', `${path}/members`)).body;
    assert.doesNotMatch(JSON.stringify(view), /Incumplimiento|explanation/);
    assert.equal(
      view.items.find((m: { id: string }) => m.id === id).participationStatus,
      'expelled',
    );
    // Same maximum length accepted after trimming, without leaking it in response.
    const otherId = await memberId(owner, tournament.id, other.id);
    const boundary = await owner
      .req('post', `${path}/members/${otherId}/removal`)
      .send({ reason: 'expelled', confirm: true, explanation: 'x'.repeat(500) })
      .expect(200);
    assert.ok(!('explanation' in boundary.body));
  } finally {
    await f.close();
  }
});

test('torneos reales: participación explícita del organizador retirado sin partidos y cupo liberado', async () => {
  const f = await fixture();
  try {
    const owner = await f.user();
    const tournament = await create(owner);
    const path = `/${tournament.id}`;
    const id = await memberId(owner, tournament.id, owner.id);
    const initial = (await owner.req('get', `${path}/members`)).body.items[0];
    assert.equal(initial.participationStatus, 'none');
    assert.equal((await join(owner, tournament)).status, 200);
    const withdrawn = await owner
      .req('post', `${path}/members/${id}/removal`)
      .send({ reason: 'withdrawn', confirm: true })
      .expect(200);
    assert.equal(withdrawn.body.participationStatus, 'withdrawn');
    assert.equal(withdrawn.body.isOrganizer, true);
    assert.equal(withdrawn.body.isParticipant, false);
    assert.equal(withdrawn.body.status, 'active');
    await owner
      .req('post', `${path}/members/${id}/removal`)
      .send({ reason: 'withdrawn', confirm: true })
      .expect(409);
    assert.equal((await owner.req('get', path)).body.participantCount, 0);
    const persisted = (
      await owner.req('get', `${path}/members`)
    ).body.items.find((m: { id: string }) => m.id === id);
    assert.equal(persisted.participationStatus, 'withdrawn');
    assert.equal(
      (
        await pool.query(
          'SELECT count(*)::int AS n FROM fcmatch.matches WHERE tournament_id=$1',
          [tournament.id],
        )
      ).rows[0].n,
      0,
    );
    await owner
      .req('patch', path)
      .send({ name: 'Gestiona después de retirarse' })
      .expect(200);
    assert.equal((await join(owner, tournament)).status, 200);
    const history = await pool.query(
      'SELECT participation_status FROM fcmatch.member_participation_history WHERE member_id=$1 ORDER BY id',
      [id],
    );
    assert.deepEqual(
      history.rows.map((r) => r.participation_status),
      ['none', 'active', 'withdrawn', 'active'],
    );
  } finally {
    await f.close();
  }
});

test('torneos reales: nueva asignación exige jugador activo y no reactiva ni elimina historia', async () => {
  const f = await fixture();
  try {
    const owner = await f.user(),
      player = await f.user(),
      outsider = await f.user();
    const tournament = await create(owner),
      path = `/${tournament.id}`;
    assert.equal((await join(player, tournament)).status, 200);
    const id = await memberId(owner, tournament.id, player.id);
    // Historical non-playing member, independent from tournament ownership.
    const nonplayer = (
      await pool.query(
        'INSERT INTO fcmatch.tournament_members(tournament_id,user_id) VALUES($1,$2) RETURNING id',
        [tournament.id, outsider.id],
      )
    ).rows[0].id;
    await owner
      .req('put', `${path}/members/${nonplayer}/collaborator`)
      .send({ enabled: true })
      .expect(409);
    await assert.rejects(
      pool.query(
        'UPDATE fcmatch.tournament_members SET is_collaborator=true WHERE id=$1',
        [nonplayer],
      ),
      { code: '23514' },
    );
    const notEnrolled = await f.user();
    await assert.rejects(
      pool.query(
        'INSERT INTO fcmatch.tournament_members(tournament_id,user_id,is_collaborator) VALUES($1,$2,true)',
        [tournament.id, notEnrolled.id],
      ),
      { code: '23514' },
    );
    assert.equal(
      (
        await pool.query(
          'SELECT count(*)::int AS n FROM fcmatch.tournament_members WHERE tournament_id=$1 AND user_id=$2',
          [tournament.id, notEnrolled.id],
        )
      ).rows[0].n,
      0,
    );
    await owner
      .req('put', `${path}/members/${id}/collaborator`)
      .send({ enabled: true })
      .expect(200);
    await player
      .req('post', `${path}/members/${id}/removal`)
      .send({ reason: 'withdrawn', confirm: true })
      .expect(200);
    await owner
      .req('put', `${path}/members/${id}/collaborator`)
      .send({ enabled: false })
      .expect(200);
    await owner
      .req('put', `${path}/members/${id}/collaborator`)
      .send({ enabled: true })
      .expect(409);
    await assert.rejects(
      pool.query(
        'UPDATE fcmatch.tournament_members SET is_collaborator=true WHERE id=$1',
        [id],
      ),
      { code: '23514' },
    );
    const member = (await owner.req('get', `${path}/members`)).body.items.find(
      (m: { id: string }) => m.id === id,
    );
    assert.equal(member.participationStatus, 'withdrawn');
    assert.equal(member.isCollaborator, false);
    assert.equal(member.status, 'active');
    assert.equal((await owner.req('get', path)).body.participantCount, 0);
    assert.equal(
      (
        await pool.query(
          'SELECT count(*)::int AS n FROM fcmatch.member_participation_history WHERE member_id=$1',
          [id],
        )
      ).rows[0].n,
      2,
    );
    // Client/SQL cannot overwrite a participation snapshot independently.
    await pool.query(
      "UPDATE fcmatch.tournament_members SET participation_status='active' WHERE id=$1",
      [id],
    );
    assert.equal(
      (
        await pool.query(
          'SELECT participation_status FROM fcmatch.tournament_members WHERE id=$1',
          [id],
        )
      ).rows[0].participation_status,
      'withdrawn',
    );
  } finally {
    await f.close();
  }
});

test('torneos reales: asignación concurrente con retiro preserva permisos sin promover retirados', async () => {
  const f = await fixture();
  try {
    const owner = await f.user(),
      player = await f.user();
    const tournament = await create(owner),
      path = `/${tournament.id}`;
    await join(player, tournament);
    const id = await memberId(owner, tournament.id, player.id);
    const [assignment, withdrawal] = await Promise.all([
      owner
        .req('put', `${path}/members/${id}/collaborator`)
        .send({ enabled: true }),
      player
        .req('post', `${path}/members/${id}/removal`)
        .send({ reason: 'withdrawn', confirm: true }),
    ]);
    assert.equal(withdrawal.status, 200);
    assert.ok([200, 409].includes(assignment.status));
    const stored = (await owner.req('get', `${path}/members`)).body.items.find(
      (m: { id: string }) => m.id === id,
    );
    assert.equal(stored.participationStatus, 'withdrawn');
    assert.equal(stored.isCollaborator, assignment.status === 200);
    assert.equal((await owner.req('get', path)).body.participantCount, 0);
    assert.deepEqual(
      (
        await pool.query(
          'SELECT participation_status FROM fcmatch.member_participation_history WHERE member_id=$1 ORDER BY id',
          [id],
        )
      ).rows.map((r) => r.participation_status),
      ['active', 'withdrawn'],
    );
  } finally {
    await f.close();
  }
});

test('torneos reales: colaborador y participante independientes, sin privilegios de organizador', async () => {
  const f = await fixture();
  try {
    const owner = await f.user();
    const player = await f.user();
    const tournament = await create(owner);
    await join(player, tournament);
    const id = await memberId(owner, tournament.id, player.id);
    const path = `/${tournament.id}`;
    await owner
      .req('put', `${path}/members/${id}/collaborator`)
      .send({ enabled: true })
      .expect(200);
    const members = (await owner.req('get', `${path}/members`)).body.items;
    const member = members.find((row: { id: string }) => row.id === id);
    assert.equal(member.isParticipant, true);
    assert.equal(member.isCollaborator, true);
    await player
      .req('post', `${path}/members/${id}/removal`)
      .send({ reason: 'withdrawn', confirm: true })
      .expect(200);
    const moderatorOnly = (
      await owner.req('get', `${path}/members`)
    ).body.items.find((row: { id: string }) => row.id === id);
    assert.equal(moderatorOnly.isParticipant, false);
    assert.equal(moderatorOnly.isCollaborator, true);
    assert.equal(moderatorOnly.status, 'active');
    assert.equal(moderatorOnly.participationStatus, 'withdrawn');
    assert.equal(
      (
        await pool.query(
          'SELECT count(*)::int AS n FROM fcmatch.matches WHERE tournament_id=$1',
          [tournament.id],
        )
      ).rows[0].n,
      0,
    );
    assert.equal((await player.req('get', path)).body.participantCount, 0);
    // Existing administrative permission is idempotent even after withdrawal.
    await owner
      .req('put', `${path}/members/${id}/collaborator`)
      .send({ enabled: true })
      .expect(200);
    assert.equal((await player.req('get', path)).status, 200);
    await player.req('patch', path).send({ name: 'No autorizado' }).expect(403);
    await player
      .req('post', `${path}/cancel`)
      .send({ confirm: true })
      .expect(403);
    await player.req('post', `${path}/start`).send({}).expect(403);
    await player
      .req('put', `${path}/members/${id}/collaborator`)
      .send({ enabled: false })
      .expect(403);
    await player
      .req('post', `${path}/transfer`)
      .send({ memberId: id, confirm: true })
      .expect(403);
    const rejoin = await join(player, tournament);
    assert.equal(rejoin.status, 200);
    assert.equal(rejoin.body.member.id, id);
    assert.equal(rejoin.body.member.isCollaborator, true);
    assert.equal(rejoin.body.member.isParticipant, true);
    assert.equal(rejoin.body.member.participationStatus, 'active');
    const history = await pool.query(
      'SELECT participation_status FROM fcmatch.member_participation_history WHERE member_id=$1 ORDER BY id',
      [id],
    );
    assert.deepEqual(
      history.rows.map((r) => r.participation_status),
      ['active', 'withdrawn', 'active'],
    );
    await owner
      .req('put', `${path}/members/${id}/collaborator`)
      .send({ enabled: false })
      .expect(200);
    const after = (await owner.req('get', `${path}/members`)).body.items.find(
      (row: { id: string }) => row.id === id,
    );
    assert.equal(after.isParticipant, true);
    assert.equal(after.isCollaborator, false);
  } finally {
    await f.close();
  }
});

test('torneos reales: transferencia exige miembro activo y revoca permisos del anterior propietario', async () => {
  const f = await fixture();
  try {
    const owner = await f.user();
    const successor = await f.user();
    const retired = await f.user();
    const tournament = await create(owner);
    const path = `/${tournament.id}`;
    await join(successor, tournament);
    await join(retired, tournament);
    const successorId = await memberId(owner, tournament.id, successor.id);
    const retiredId = await memberId(owner, tournament.id, retired.id);
    await retired
      .req('post', `${path}/members/${retiredId}/removal`)
      .send({ reason: 'withdrawn', confirm: true })
      .expect(200);
    await owner
      .req('post', `${path}/transfer`)
      .send({ memberId: retiredId, confirm: true })
      .expect(409);
    await owner
      .req('post', `${path}/transfer`)
      .send({ memberId: successorId })
      .expect(422);
    await owner
      .req('post', `${path}/transfer`)
      .send({ memberId: randomUUID(), confirm: true })
      .expect(404);
    await owner
      .req('post', `${path}/transfer`)
      .send({ memberId: successorId, confirm: true })
      .expect(200);
    await owner
      .req('patch', path)
      .send({ name: 'Propietario anterior' })
      .expect(403);
    await owner
      .req('post', `${path}/cancel`)
      .send({ confirm: true })
      .expect(403);
    await successor
      .req('patch', path)
      .send({ name: 'Nuevo propietario' })
      .expect(200);
    const beforeMember = await pool.query(
      'SELECT is_participant,is_collaborator,status FROM fcmatch.tournament_members WHERE tournament_id=$1 AND user_id=$2',
      [tournament.id, owner.id],
    );
    assert.deepEqual(beforeMember.rows[0], {
      is_participant: false,
      is_collaborator: false,
      status: 'active',
    });
    await successor
      .req('post', `${path}/cancel`)
      .send({ confirm: true })
      .expect(200);
  } finally {
    await f.close();
  }
});

test('torneos reales: retiro propio, expulsión/descalificación por owner y protección del organizador', async () => {
  const f = await fixture();
  try {
    const owner = await f.user();
    const a = await f.user();
    const b = await f.user();
    const c = await f.user();
    const tournament = await create(owner);
    const path = `/${tournament.id}`;
    for (const actor of [owner, a, b, c]) await join(actor, tournament);
    const ownId = await memberId(owner, tournament.id, owner.id);
    const aId = await memberId(owner, tournament.id, a.id);
    const bId = await memberId(owner, tournament.id, b.id);
    const cId = await memberId(owner, tournament.id, c.id);
    await a
      .req('post', `${path}/members/${bId}/removal`)
      .send({ reason: 'withdrawn', confirm: true })
      .expect(403);
    await a
      .req('post', `${path}/members/${aId}/removal`)
      .send({
        reason: 'expelled',
        confirm: true,
        explanation: 'Incumplimiento de normas',
      })
      .expect(403);
    await a
      .req('post', `${path}/members/${aId}/removal`)
      .send({ reason: 'withdrawn' })
      .expect(422);
    await a
      .req('post', `${path}/members/${aId}/removal`)
      .send({ reason: 'withdrawn', confirm: true })
      .expect(200);
    await owner
      .req('post', `${path}/members/${bId}/removal`)
      .send({
        reason: 'expelled',
        confirm: true,
        explanation: 'Incumplimiento de normas',
      })
      .expect(200);
    await owner
      .req('post', `${path}/members/${cId}/removal`)
      .send({ reason: 'disqualified', confirm: true })
      .expect(200);
    await owner
      .req('post', `${path}/members/${ownId}/removal`)
      .send({
        reason: 'expelled',
        confirm: true,
        explanation: 'Incumplimiento de normas',
      })
      .expect(409);
    const states = await pool.query<{ status: string }>(
      'SELECT status FROM fcmatch.tournament_members WHERE id=ANY($1::uuid[]) ORDER BY status',
      [[aId, bId, cId]],
    );
    assert.deepEqual(
      states.rows.map((row) => row.status),
      ['disqualified', 'expelled', 'withdrawn'],
    );
    const participation = (
      await owner.req('get', `${path}/members`)
    ).body.items.filter((m: { id: string }) => [aId, bId, cId].includes(m.id));
    assert.deepEqual(
      participation
        .map((m: { participationStatus: string }) => m.participationStatus)
        .sort(),
      ['disqualified', 'expelled', 'withdrawn'],
    );
    assert.equal((await owner.req('get', path)).body.participantCount, 1);
    await owner
      .req('post', `${path}/members/${ownId}/removal`)
      .send({ reason: 'withdrawn', confirm: true })
      .expect(200);
    const remaining = await pool.query(
      'SELECT status,is_participant FROM fcmatch.tournament_members WHERE id=$1',
      [ownId],
    );
    assert.equal(remaining.rows[0].status, 'active');
    assert.equal(remaining.rows[0].is_participant, false);
    const reentry = await join(a, tournament);
    assert.equal(reentry.status, 200);
    assert.equal(reentry.body.outcome, 'joined');
    for (const excluded of [b, c])
      assert.equal((await join(excluded, tournament)).status, 409);
    const afterReentry = await pool.query(
      'SELECT id,status,is_collaborator FROM fcmatch.tournament_members WHERE tournament_id=$1 AND user_id=$2',
      [tournament.id, a.id],
    );
    assert.deepEqual(afterReentry.rows[0], {
      id: aId,
      status: 'active',
      is_collaborator: false,
    });
    await owner
      .req('patch', path)
      .send({ description: 'Sigue siendo organizador' })
      .expect(200);
  } finally {
    await f.close();
  }
});

test('torneos reales: cancelación confirmada cierra inscripción; sin motor configurado no inicia competición', async () => {
  const f = await fixture();
  try {
    const owner = await f.user();
    const outsider = await f.user();
    const tournament = await create(owner, { ...complete, format: 'groups' });
    const path = `/${tournament.id}`;
    const before = await pool.query(
      'SELECT * FROM fcmatch.tournaments WHERE id=$1',
      [tournament.id],
    );
    const start = await owner.req('post', `${path}/start`).send({}).expect(409);
    assert.equal(start.body.error.code, 'COMPETITION_NOT_AVAILABLE');
    assert.deepEqual(
      (
        await pool.query('SELECT * FROM fcmatch.tournaments WHERE id=$1', [
          tournament.id,
        ])
      ).rows,
      before.rows,
    );
    for (const confirm of [undefined, false, 'true']) {
      await owner
        .req('post', `${path}/cancel`)
        .send(confirm === undefined ? {} : { confirm })
        .expect(422);
    }
    assert.equal((await owner.req('get', path)).body.status, 'open');
    await owner
      .req('post', `${path}/cancel`)
      .send({ confirm: true })
      .expect(200);
    assert.equal((await owner.req('get', path)).body.status, 'cancelled');
    await join(outsider, tournament).then((response) =>
      assert.equal(response.status, 409),
    );
    assert.equal(
      (
        await pool.query(
          'SELECT count(*)::int AS count FROM fcmatch.notifications WHERE user_id=ANY($1::uuid[])',
          [[owner.id, outsider.id]],
        )
      ).rows[0].count,
      0,
    );
    // RF-09 pertenece a otra fase; no aparece un endpoint de invitaciones parcial.
    await owner.req('post', `${path}/invitations`).send({}).expect(404);
    const notifications = await request(f.app)
      .get('/api/v1/notifications/unread-count')
      .set('Origin', owner.context.origin)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .expect(200);
    assert.deepEqual(notifications.body, { unreadCount: 0 });
  } finally {
    await f.close();
  }
});

test('torneos reales: identidad heredada, CSRF, origen, revocación y errores sanitizados', async () => {
  const f = await fixture();
  try {
    const owner = await f.user();
    const tournament = await create(owner);
    const path = `/${tournament.id}`;
    await request(f.app)
      .get('/api/v1/tournaments')
      .set('Origin', owner.context.origin)
      .expect(401);
    await request(f.app)
      .get(`/api/v1/tournaments${path}`)
      .set('Origin', owner.context.origin)
      .set('Authorization', 'Bearer invalid')
      .expect(401);
    await owner.req('get').set('Origin', 'http://example.invalid').expect(403);
    await owner.req('get').set('Origin', 'http://localhost:8100').expect(401);
    for (const [method, suffix, input] of [
      ['post', '', complete],
      ['patch', path, { name: 'CSRF' }],
      ['post', `${path}/join`, { code: tournament.inviteCode }],
      ['post', `${path}/cancel`, { confirm: true }],
      ['post', `${path}/start`, {}],
    ] as const)
      await owner.req(method, suffix, false).send(input).expect(403);
    await owner
      .req('patch', path)
      .type('text/plain')
      .send('payload')
      .expect(415);
    await owner
      .req('patch', path)
      .send({ description: 'x'.repeat(9000) })
      .expect(413);
    const invalidJson = await owner
      .req('patch', path)
      .type('application/json')
      .send('{')
      .expect(400);
    assert.equal(invalidJson.body.error.code, 'INVALID_JSON');
    await owner.req('get', '/invalid').expect(422);
    const absent = await owner.req('get', `/${randomUUID()}`).expect(404);
    assert.equal(typeof absent.body.error.code, 'string');
    assert.equal(typeof absent.body.error.message, 'string');
    assert.ok(Array.isArray(absent.body.error.details));
    assert.doesNotMatch(
      JSON.stringify(absent.body),
      /stack|SELECT|password|postgres|refresh/i,
    );
    await f.sessions.logoutAll(owner.accessToken, owner.context);
    await owner.req('get').expect(401);
    await owner.req('patch', path).send({ name: 'Revocado' }).expect(401);
    await request(f.app)
      .get(`/api/v1/tournaments/join/${tournament.inviteCode}`)
      .expect(200);
  } finally {
    await f.close();
  }
});

test('torneos BD: restricciones directas, capacidad y rollback multi-tabla sin datos parciales', async () => {
  const f = await fixture();
  const client = await pool.connect();
  try {
    const owner = await f.user();
    const tournament = await create(owner);
    for (const [column, value] of [
      ['format', 'invalid'],
      ['status', 'unknown'],
      ['max_participants', 7],
      ['advance_mode', 'scheduled'],
      ['badge', 'external'],
    ] as const)
      await assert.rejects(
        pool.query(`UPDATE fcmatch.tournaments SET ${column}=$2 WHERE id=$1`, [
          tournament.id,
          value,
        ]),
        { code: '23514' },
      );
    await assert.rejects(
      pool.query('UPDATE fcmatch.tournaments SET invite_code=$2 WHERE id=$1', [
        tournament.id,
        randomBytes(24).toString('base64url'),
      ]),
      { code: '23514' },
    );
    await assert.rejects(
      pool.query(
        'INSERT INTO fcmatch.tournament_members (tournament_id,user_id) VALUES ($1,$2)',
        [tournament.id, owner.id],
      ),
      { code: '23505' },
    );
    const players: Actor[] = [];
    for (let i = 0; i < 9; i++) players.push(await f.user());
    for (const player of players.slice(0, 8))
      await pool.query(
        'INSERT INTO fcmatch.tournament_members (tournament_id,user_id,is_participant) VALUES ($1,$2,true)',
        [tournament.id, player.id],
      );
    await assert.rejects(
      pool.query(
        'INSERT INTO fcmatch.tournament_members (tournament_id,user_id,is_participant) VALUES ($1,$2,true)',
        [tournament.id, players[8]!.id],
      ),
      { code: '23514' },
    );
    assert.equal(
      (
        await pool.query(
          'SELECT count(*)::int AS count FROM fcmatch.tournament_members WHERE tournament_id=$1',
          [tournament.id],
        )
      ).rows[0].count,
      9,
    );
    const rollbackId = randomUUID();
    await client.query('BEGIN');
    await client.query(
      'INSERT INTO fcmatch.tournaments (id,organizer_id,invite_code,name) VALUES ($1,$2,$3,$4)',
      [rollbackId, owner.id, randomBytes(24).toString('base64url'), 'Rollback'],
    );
    await client.query(
      'INSERT INTO fcmatch.tournament_members (tournament_id,user_id) VALUES ($1,$2)',
      [rollbackId, owner.id],
    );
    await assert.rejects(
      client.query(
        'INSERT INTO fcmatch.tournament_members (tournament_id,user_id) VALUES ($1,$2)',
        [rollbackId, owner.id],
      ),
      { code: '23505' },
    );
    await client.query('ROLLBACK');
    assert.equal(
      (
        await pool.query('SELECT id FROM fcmatch.tournaments WHERE id=$1', [
          rollbackId,
        ])
      ).rowCount,
      0,
    );
    assert.equal(
      (
        await pool.query(
          'SELECT id FROM fcmatch.tournament_members WHERE tournament_id=$1',
          [rollbackId],
        )
      ).rowCount,
      0,
    );
  } finally {
    await client.query('ROLLBACK');
    client.release();
    await f.close();
  }
});

test('torneos BD: dos conexiones compiten por el último cupo y solo una confirma', async () => {
  const f = await fixture();
  const first = await pool.connect();
  const second = await pool.connect();
  try {
    const owner = await f.user();
    const tournament = await create(owner);
    const players: Actor[] = [];
    for (let i = 0; i < 9; i++) players.push(await f.user());
    for (const actor of players.slice(0, 7))
      await pool.query(
        'INSERT INTO fcmatch.tournament_members(tournament_id,user_id,is_participant) VALUES($1,$2,true)',
        [tournament.id, actor.id],
      );
    await first.query('BEGIN');
    await second.query('BEGIN');
    await second.query("SET LOCAL lock_timeout='5s'");
    await first.query(
      'INSERT INTO fcmatch.tournament_members(tournament_id,user_id,is_participant) VALUES($1,$2,true)',
      [tournament.id, players[7]!.id],
    );
    const rejected = assert.rejects(
      second.query(
        'INSERT INTO fcmatch.tournament_members(tournament_id,user_id,is_participant) VALUES($1,$2,true)',
        [tournament.id, players[8]!.id],
      ),
      { code: '23514' },
    );
    await first.query('COMMIT');
    await rejected;
    await second.query('ROLLBACK');
    const result = await pool.query(
      "SELECT count(*)::int AS count FROM fcmatch.tournament_members WHERE tournament_id=$1 AND is_participant AND status='active'",
      [tournament.id],
    );
    assert.equal(result.rows[0].count, 8);
    await pool.query(
      'UPDATE fcmatch.tournaments SET max_participants=9 WHERE id=$1',
      [tournament.id],
    );
    await pool.query(
      'INSERT INTO fcmatch.tournament_members(tournament_id,user_id,is_participant) VALUES($1,$2,true)',
      [tournament.id, players[8]!.id],
    );
    await assert.rejects(
      pool.query(
        'UPDATE fcmatch.tournaments SET max_participants=8 WHERE id=$1',
        [tournament.id],
      ),
      { code: '23514' },
    );
    assert.equal(
      (
        await pool.query(
          'SELECT max_participants FROM fcmatch.tournaments WHERE id=$1',
          [tournament.id],
        )
      ).rows[0].max_participants,
      9,
    );
  } finally {
    await first.query('ROLLBACK');
    await second.query('ROLLBACK');
    first.release();
    second.release();
    await f.close();
  }
});
