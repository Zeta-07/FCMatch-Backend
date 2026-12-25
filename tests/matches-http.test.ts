import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import express from 'express';
import request from 'supertest';
import type { PoolClient } from 'pg';
import { matchesRoutes } from '../src/modules/matches/routes/matches.js';
import { MatchesService } from '../src/modules/matches/service/matches.js';
import type { MatchesRepository } from '../src/modules/matches/repository/matches.js';
import type { SessionsService } from '../src/modules/users/service/sessions.js';
import type { TournamentsService } from '../src/modules/tournaments/service/tournaments.js';
import type { IdentityConfig } from '../src/shared/config/identity.js';
import { createBrowserCsrf } from '../src/shared/middleware/browser-csrf.js';
import { errorHandler } from '../src/shared/middleware/errors.js';
import { ApiError } from '../src/shared/errors/api-error.js';
import {
  editReportFields,
  matchQuery,
  matchScore,
  matchSeeding,
  matchVersion,
  reportFields,
} from '../src/modules/matches/dto/matches.js';

async function fixture(reportWork?: () => Promise<void>) {
  const config = {
    webOrigin: 'http://localhost:4200',
    mobileOrigin: 'http://localhost:8100',
    apiOrigin: 'http://localhost:3000',
    csrfSecret: randomBytes(32).toString('hex'),
    secureCookies: false,
  } as IdentityConfig;
  const calls: { method: string; args: unknown[] }[] = [];
  const methods = [
    'bracket',
    'list',
    'spectator',
    'seeding',
    'detail',
    'evidence',
    'audit',
    'confirm',
    'dispute',
    'result',
    'delegation',
    'reportAccess',
    'report',
  ];
  const service = Object.fromEntries(
    methods.map((method) => [
      method,
      async (...args: unknown[]) => {
        calls.push({ method, args });
        if (method === 'report') await reportWork?.();
        return { ok: true };
      },
    ]),
  ) as unknown as MatchesService;
  const sessions = {
    async authenticate(access: string) {
      if (access !== 'valid')
        throw new ApiError(401, 'UNAUTHENTICATED', 'Sesión no válida.');
    },
  } as unknown as SessionsService;
  const app = express(),
    csrf = createBrowserCsrf(config);
  app.get('/csrf', (req, res) => res.json(csrf.issue(req, res, randomUUID())));
  app.use(matchesRoutes(service, sessions, config));
  app.use(errorHandler);
  const server = reportWork ? app.listen(0, '127.0.0.1') : undefined;
  const bootstrap = await request(server ?? app)
    .get('/csrf')
    .set('Origin', config.webOrigin)
    .expect(200);
  const cookies = (bootstrap.headers['set-cookie'] as unknown as string[])
    .map((c) => c.split(';')[0])
    .filter((c) => c !== 'fcmatch_csrf_web=')
    .join('; ');
  const req = (method: 'get' | 'post' | 'put' | 'patch', path: string) => {
    const agent = request(server ?? app);
    return agent[method](path)
      .set('Origin', config.webOrigin)
      .set('Authorization', 'Bearer valid')
      .set('Cookie', cookies)
      .set('X-CSRF-Token', bootstrap.body.csrfToken);
  };
  return { app, req, calls, server };
}

test('partidos DTO: rechaza asignación masiva, scores inválidos y versiones ausentes', () => {
  assert(matchScore.safeParse({ homeScore: 0, awayScore: 999 }).success);
  for (const value of [
    { homeScore: -1, awayScore: 0 },
    { homeScore: 1.5, awayScore: 0 },
    { homeScore: 1, awayScore: '0' },
    { homeScore: 1, awayScore: 1000 },
    { homeScore: 1, awayScore: 0, status: 'confirmed' },
  ])
    assert(!matchScore.safeParse(value).success);
  for (const value of [
    {},
    { version: 0 },
    { version: '1' },
    { version: 1, actorId: randomUUID() },
  ])
    assert(!matchVersion.safeParse(value).success);
  assert(!matchSeeding.safeParse({ mode: 'random', memberIds: [] }).success);
  assert(
    !reportFields.safeParse({ homeScore: '1', awayScore: '2', version: '1' })
      .success,
  );
  assert(
    !editReportFields.safeParse({ homeScore: '1', awayScore: '2' }).success,
  );
  assert(!matchQuery.safeParse({ page: '0' }).success);
  assert(!matchQuery.safeParse({ secret: 'x' }).success);
});
test('partidos HTTP: exige CSRF y sesión antes de procesar multipart', async () => {
  const f = await fixture(),
    id = randomUUID();
  await request(f.app)
    .post(`/matches/${id}/report`)
    .set('Origin', 'http://localhost:4200')
    .attach('evidence', Buffer.from('untrusted'), 'x.png')
    .expect(403);
  await f
    .req('post', `/matches/${id}/report`)
    .set('Authorization', 'Bearer invalid')
    .attach('evidence', Buffer.from('untrusted'), 'x.png')
    .expect(401);
  assert.deepEqual(f.calls, []);
});
test(
  'partidos HTTP: desconectar no libera cupos mientras continúan reportes',
  { timeout: 10000 },
  async (t) => {
    let enter!: () => void;
    let release!: () => void;
    let count = 0;
    const entered = new Promise<void>((resolve) => {
      enter = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const f = await fixture(async () => {
      if (++count === 4) enter();
      await gate;
    });
    t.after(() => {
      release();
      f.server?.closeAllConnections();
      f.server?.close();
    });
    const path = `/matches/${randomUUID()}/report`;
    const pending = Array.from({ length: 4 }, () =>
      f
        .req('post', path)
        .field('homeScore', '1')
        .field('awayScore', '0')
        .attach('evidence', Buffer.from('fixture'), 'x.png'),
    );
    for (const req of pending) req.end(() => {});
    try {
      await entered;
      for (const req of pending) req.abort();
      await f
        .req('post', path)
        .field('homeScore', '1')
        .field('awayScore', '0')
        .attach('evidence', Buffer.from('fixture'), 'x.png')
        .expect(503);
      assert.equal(count, 4);
    } finally {
      release();
    }
  },
);
test('partidos HTTP: multipart válido, versión PATCH obligatoria y sin campos extra', async () => {
  const f = await fixture(),
    id = randomUUID(),
    path = `/matches/${id}/report`;
  await f
    .req('post', path)
    .field('homeScore', '2')
    .field('awayScore', '1')
    .attach('evidence', Buffer.from('fixture'), 'x.png')
    .expect(200);
  assert.deepEqual(
    f.calls.map((c) => c.method),
    ['reportAccess', 'report'],
  );
  assert.deepEqual(f.calls[1]!.args[3], { homeScore: 2, awayScore: 1 });
  f.calls.length = 0;
  await f
    .req('patch', path)
    .field('homeScore', '2')
    .field('awayScore', '1')
    .attach('evidence', Buffer.from('fixture'), 'x.png')
    .expect(422);
  assert.deepEqual(
    f.calls.map((c) => c.method),
    ['reportAccess'],
  );
  await f
    .req('patch', path)
    .field('homeScore', '2')
    .field('awayScore', '1')
    .field('version', '3')
    .attach('evidence', Buffer.from('fixture'), 'x.png')
    .expect(200);
  assert.equal(f.calls.at(-1)!.args[5], 3);
  await f
    .req('post', path)
    .field('homeScore', '2')
    .field('awayScore', '1')
    .field('actor', 'other')
    .attach('evidence', Buffer.from('fixture'), 'x.png')
    .expect(422);
});
test('partidos HTTP: limita archivos, campos duplicados y tamaño antes del servicio', async () => {
  const f = await fixture(),
    path = `/matches/${randomUUID()}/report`;
  await f
    .req('post', path)
    .field('homeScore', '0')
    .field('awayScore', '0')
    .attach('other', Buffer.from('x'), 'x.png')
    .expect(422);
  await f
    .req('post', path)
    .field('homeScore', '0')
    .field('awayScore', '0')
    .attach('evidence', Buffer.from('x'), '1.png')
    .attach('evidence', Buffer.from('x'), '2.png')
    .expect(422);
  await f
    .req('post', path)
    .field('homeScore', '0')
    .field('homeScore', '1')
    .field('awayScore', '0')
    .attach('evidence', Buffer.from('x'), '1.png')
    .expect(422);
  await f
    .req('post', path)
    .field('homeScore', '0')
    .field('awayScore', '0')
    .attach('evidence', Buffer.alloc(5242881), '1.png')
    .expect(413);
  assert(!f.calls.some((c) => c.method === 'report'));
});
test('partidos HTTP: GET públicos por capability; filtros y mutaciones son estrictos', async () => {
  const f = await fixture(),
    id = randomUUID(),
    code = randomBytes(24).toString('base64url');
  await request(f.app).get(`/tournaments/spectate/${code}/bracket`).expect(200);
  await f
    .req('get', `/tournaments/${id}/matches?round=2&status=confirmed&limit=5`)
    .expect(200);
  assert.equal(f.calls.at(-1)!.method, 'list');
  await f.req('get', `/tournaments/${id}/matches?limit=51`).expect(422);
  await f
    .req('post', `/matches/${id}/confirm`)
    .send({ version: 1, actor: 'x' })
    .expect(422);
  await f
    .req('post', `/matches/${id}/confirm`)
    .send({ version: 1 })
    .expect(200);
  assert.equal(f.calls.at(-1)!.method, 'confirm');
  await f
    .req('put', `/matches/${id}/result`)
    .type('text')
    .send('x')
    .expect(415);
});

test('partidos HTTP: limitación de cargas conserva error JSON uniforme en español', async () => {
  const f = await fixture(),
    path = `/matches/${randomUUID()}/report`;
  for (let i = 0; i < 30; i++)
    await request(f.app)
      .post(path)
      .set('Origin', 'http://localhost:4200')
      .expect(403);
  const limited = await request(f.app)
    .post(path)
    .set('Origin', 'http://localhost:4200')
    .expect(429);
  assert.equal(limited.body.error.code, 'RATE_LIMITED');
  assert.deepEqual(limited.body.error.details, []);
  assert.equal(limited.headers['retry-after'], '900');
});

test('partidos servicio: cruce eliminatorio sin vuelta falla con 500 INTERNAL_ERROR sin ocultar la inconsistencia', async () => {
  const tournamentId = randomUUID(),
    tieId = randomUUID(),
    roundId = randomUUID(),
    matchId = randomUUID(),
    organizerId = randomUUID(),
    homeId = randomUUID(),
    awayId = randomUUID();
  let setTieCalls = 0,
    finishCalls = 0;
  const currentMatch = {
    id: matchId,
    tournament_id: tournamentId,
    tie_id: tieId,
    regular_round_id: null,
    round_number: 1,
    stage_kind: 'knockout' as const,
    group_id: null,
    leg: 1,
    home_id: homeId,
    away_id: awayId,
    status: 'reported' as 'reported' | 'confirmed',
    home_score: null as number | null,
    away_score: null as number | null,
    confirmed_at: null as Date | null,
  };
  const repo = {
    async match() {
      return currentMatch;
    },
    async participants() {
      return [
        {
          user_id: organizerId,
          public_id: '10000001',
          username: 'Organizador',
          is_collaborator: false,
          is_participant: false,
          status: 'active' as const,
        },
        {
          user_id: homeId,
          public_id: '10000002',
          username: 'Local',
          is_collaborator: false,
          is_participant: true,
          status: 'active' as const,
        },
        {
          user_id: awayId,
          public_id: '10000003',
          username: 'Visitante',
          is_collaborator: false,
          is_participant: true,
          status: 'active' as const,
        },
      ];
    },
    async confirm(
      _c: PoolClient,
      _id: string,
      score: { homeScore: number; awayScore: number },
    ) {
      currentMatch.status = 'confirmed';
      currentMatch.home_score = score.homeScore;
      currentMatch.away_score = score.awayScore;
    },
    async audit() {},
    async ties() {
      return [
        {
          id: tieId,
          round_id: roundId,
          number: 1,
          position: 1,
          home_id: homeId,
          away_id: awayId,
          home_source: null,
          away_source: null,
          status: 'playing' as const,
          winner_id: null,
        },
      ];
    },
    async matches() {
      return [currentMatch];
    },
    async setTie() {
      setTieCalls++;
    },
    async finish() {
      finishCalls++;
    },
  } as unknown as MatchesRepository;
  const fakeClient = {
    async query() {
      return { rows: [], rowCount: 0 };
    },
  } as unknown as PoolClient;
  const sessions = {
    async authorized(
      _access: string,
      _ctx: unknown,
      work: (c: PoolClient, u: { id: string }) => Promise<unknown>,
    ) {
      return work(fakeClient, { id: organizerId });
    },
  } as unknown as SessionsService;
  const tournaments = {
    async competitionContext() {
      return {
        id: tournamentId,
        format: 'knockout' as const,
        status: 'in_progress' as const,
        organizer_id: organizerId,
        max_participants: 8,
        advance_mode: null,
        completion_reason: null,
      };
    },
  } as unknown as TournamentsService;
  const service = new MatchesService(repo, sessions, tournaments, null);
  await assert.rejects(
    () =>
      service.result(
        'valid',
        { client: 'web', origin: 'http://localhost:4200', csrfFamily: 'web' },
        matchId,
        { homeScore: 2, awayScore: 1 },
      ),
    (error: unknown) =>
      error instanceof ApiError &&
      error.status === 500 &&
      error.code === 'INTERNAL_ERROR',
  );
  assert.equal(setTieCalls, 0);
  assert.equal(finishCalls, 0);
});
