import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import type { Pool, PoolClient } from 'pg';
import { runner } from 'node-pg-migrate';
import request from 'supertest';
import sharp from 'sharp';
import { createApp } from '../../src/app.js';
import { loadConfig } from '../../src/shared/config/env.js';
import { loadIdentityConfig } from '../../src/shared/config/identity.js';
import { createPool } from '../../src/shared/db/pool.js';
import { S3EvidenceStorage } from '../../src/shared/storage/evidence.js';
import { IdentityRepository } from '../../src/modules/users/repository/identity.js';
import { SessionsRepository } from '../../src/modules/users/repository/sessions.js';
import {
  RegistrationService,
  tokenDigest,
} from '../../src/modules/users/service/registration.js';
import { SessionsService } from '../../src/modules/users/service/sessions.js';
import { AccessTokens } from '../../src/modules/users/service/access-token.js';
import { createPasswordCrypto } from '../../src/modules/users/service/password.js';
import { TournamentsRepository } from '../../src/modules/tournaments/repository/tournaments.js';
import { TournamentsService } from '../../src/modules/tournaments/service/tournaments.js';
import { MatchesRepository } from '../../src/modules/matches/repository/matches.js';
import { MatchesService } from '../../src/modules/matches/service/matches.js';

const base = loadConfig();
let pool: Pool;
let storage: S3EvidenceStorage;
let png: Buffer;

before(async () => {
  assert.ok(base.TEST_DATABASE_URL);
  const database = new URL(base.TEST_DATABASE_URL);
  assert.ok(['127.0.0.1', 'localhost'].includes(database.hostname));
  assert.ok(!['5433', '5550', '5560'].includes(database.port));
  assert.ok(database.pathname.endsWith('_test'));
  assert.notEqual(database.pathname, new URL(base.DATABASE_URL).pathname);
  for (const endpoint of [
    base.S3_ENDPOINT,
    ...(process.env.S3_FILER_ENDPOINT ? [process.env.S3_FILER_ENDPOINT] : []),
  ]) {
    const storageUrl = new URL(endpoint);
    assert.ok(['127.0.0.1', 'localhost'].includes(storageUrl.hostname));
    assert.ok(!['31333', '31888'].includes(storageUrl.port));
  }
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
  const credentials = JSON.parse(
    await readFile(
      process.env.TEST_STORAGE_CREDENTIALS_FILE ??
        '.local/storage/credentials.json',
      'utf8',
    ),
  ) as { test: { accessKey: string; secretKey: string } };
  const config = loadConfig({
    ...process.env,
    STORAGE_PROVIDER: 's3-local',
    S3_BUCKET: 'fcmatch-test-avatars',
    S3_ACCESS_KEY_ID: credentials.test.accessKey,
    S3_SECRET_ACCESS_KEY: credentials.test.secretKey,
  });
  assert.match(config.S3_BUCKET, /-test-/);
  storage = new S3EvidenceStorage(config);
  pool = createPool(base.TEST_DATABASE_URL);
  png = await sharp({
    create: {
      width: 8,
      height: 8,
      channels: 3,
      background: { r: 0, g: 100, b: 50 },
    },
  })
    .png()
    .toBuffer();
});
after(async () => {
  storage?.close();
  if (pool) await pool.end();
});

type Match = {
  id: string;
  status: string;
  stage: string;
  round: number;
  leg: number;
  homePublicId: string;
  awayPublicId: string;
  homeScore: number | null;
  awayScore: number | null;
};
type Schedule = {
  rounds: { number: number; restingPublicIds: string[]; matches: Match[] }[];
};
type Standing = {
  publicId: string;
  position: number;
  played: number;
  points: number;
};

function privateFree(value: unknown) {
  assert.doesNotMatch(
    JSON.stringify(value),
    /"(?:email|password_hash|passwordHash|refresh_token_hash|inviteCode|invite_code|evidence|objectKey|object_key|report|dispute|reason|autoConfirmAt|csrfFamily|url|userId|home_id|away_id)"/,
  );
}

async function fixture(
  count: number,
  mode: 'free' | 'rounds',
  options: {
    repositoryFactory?: (pool: Pool) => SessionsRepository;
    realSessions?: boolean;
  } = {},
) {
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
    throw new Error('Fixture de Liga no debe enviar correo');
  };
  const registration = new RegistrationService(
    new IdentityRepository(pool),
    passwords.hash,
    noMail,
    config.abuseSecret,
  );
  const sessions = new SessionsService(
    options.repositoryFactory?.(pool) ?? new SessionsRepository(pool),
    passwords,
    tokens,
    config.abuseSecret,
    registration,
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
    storage,
  );
  tournaments.configureCompetition(matches);
  const app = createApp(
    { ...base, CORS_ORIGINS: [config.webOrigin, config.mobileOrigin] },
    pool,
    { service: registration, config, sessions, tournaments, matches },
  );
  const password = 'Fixture sintética HTTP Liga';
  const passwordHash = await passwords.hash(password);
  async function user() {
    const id = randomUUID();
    const inserted = await pool.query<{ public_id: string }>(
      `INSERT INTO fcmatch.users(id,email,username,password_hash,email_verified_at)
       VALUES($1,$2,$3,$4,CURRENT_TIMESTAMP) RETURNING public_id`,
      [
        id,
        `${id}@fcmatch.test`,
        `liga_${id.replaceAll('-', '').slice(0, 24)}`,
        passwordHash,
      ],
    );
    const jar = new Map<string, string>();
    const header = () =>
      [...jar].map(([name, value]) => `${name}=${value}`).join('; ');
    function capture(response: request.Response) {
      for (const cookie of (response.headers['set-cookie'] ??
        []) as unknown as string[]) {
        const first = cookie.split(';')[0]!,
          equal = first.indexOf('=');
        const name = first.slice(0, equal),
          value = first.slice(equal + 1);
        if (value) jar.set(name, value);
        else jar.delete(name);
      }
    }
    let family: string, accessToken: string, csrfToken: string;
    if (options.realSessions) {
      const bootstrap = await request(app)
        .get('/api/v1/auth/csrf')
        .set('Origin', config.webOrigin)
        .expect('Cache-Control', 'no-store')
        .expect(200);
      capture(bootstrap);
      const login = await request(app)
        .post('/api/v1/auth/login')
        .set('Origin', config.webOrigin)
        .set('Cookie', header())
        .set('X-CSRF-Token', bootstrap.body.csrfToken)
        .send({ email: `${id}@fcmatch.test`, password })
        .expect('Cache-Control', 'no-store')
        .expect(200);
      capture(login);
      accessToken = login.body.accessToken;
      csrfToken = login.body.csrfToken;
      family = jar.get('fcmatch_csrf_web')!.split('.')[2]!;
      const persisted = await pool.query<{ id: string }>(
        'SELECT id FROM fcmatch.sessions WHERE user_id=$1 AND family_id=$2 AND revoked_at IS NULL',
        [id, family],
      );
      assert.equal(persisted.rows.length, 1);
    } else {
      family = randomUUID();
      const refresh = randomBytes(32).toString('base64url');
      await pool.query(
        `INSERT INTO fcmatch.sessions(id,family_id,user_id,refresh_token_hash,client_context,client_origin,device,expires_at)
        VALUES($1,$1,$2,$3,'web',$4,'Fixture HTTP Liga',CURRENT_TIMESTAMP + interval '1 day')`,
        [family, id, tokenDigest(refresh), config.webOrigin],
      );
      jar.set('fcmatch_refresh_web', refresh);
      const bootstrap = await request(app)
        .get('/api/v1/auth/csrf')
        .set('Origin', config.webOrigin)
        .set('Cookie', header())
        .expect('Cache-Control', 'no-store')
        .expect(200);
      capture(bootstrap);
      csrfToken = bootstrap.body.csrfToken;
      ({ accessToken } = await tokens.issue(
        id,
        family,
        new Date(Date.now() + 3_600_000),
        { origin: config.webOrigin, client: 'web', csrfFamily: family },
      ));
    }
    const cookies = header();
    function req(
      method: 'get' | 'post' | 'put',
      path: string,
      csrf: boolean | 'invalid' = true,
    ) {
      const agent = request(app);
      const result = agent[method](`/api/v1${path}`)
        .set('Origin', config.webOrigin)
        .set('Authorization', `Bearer ${accessToken}`)
        .set('Cookie', cookies)
        .expect('Cache-Control', 'no-store');
      if (csrf)
        result.set(
          'X-CSRF-Token',
          csrf === 'invalid' ? 'invalid-csrf' : csrfToken,
        );
      return result;
    }
    return { id, family, publicId: inserted.rows[0]!.public_id, req };
  }
  const owner = await user(),
    outsider = await user(),
    players = [];
  for (let i = 0; i < count; i++) players.push(await user());
  const created = await owner
    .req('post', '/tournaments')
    .send({
      name: `Liga HTTP ${randomUUID()}`,
      format: 'league',
      maxParticipants: count,
      advanceMode: mode,
      startDate: '2099-01-01T00:00:00.000Z',
    })
    .expect(201);
  const tournament = created.body as { id: string; inviteCode: string };
  const path = `/tournaments/${tournament.id}`;
  const memberIds: string[] = [];
  for (const player of players) {
    const joined = await player
      .req('post', `${path}/join`)
      .send({ code: tournament.inviteCode })
      .expect(200);
    assert.equal(joined.body.outcome, 'joined');
    memberIds.push(joined.body.member.id);
  }
  async function list(phase: 'regular' | 'knockout') {
    return (
      await owner
        .req('get', `${path}/matches`)
        .query({ phase, limit: 50 })
        .expect(200)
    ).body.items as Match[];
  }
  async function result(m: Match) {
    await owner
      .req('put', `/matches/${m.id}/result`)
      .send({ homeScore: m.leg === 2 ? 0 : 4, awayScore: m.leg === 2 ? 1 : 0 })
      .expect(200);
  }
  let finished = false;
  async function finish() {
    if (finished) return;
    // Only API transitions; never delete immutable matches or retained audit history.
    for (const phase of ['regular', 'knockout'] as const) {
      for (let i = 0; i < 100; i++) {
        const pending = (await list(phase)).filter((m) =>
          ['pending', 'reported'].includes(m.status),
        );
        if (!pending.length) break;
        for (const next of pending) await result(next);
      }
    }
    assert.equal(
      (await owner.req('get', path).expect(200)).body.status,
      'finished',
    );
    await matches.cleanupEvidence();
    finished = true;
  }
  return {
    app,
    owner,
    outsider,
    players,
    memberIds,
    tournament,
    path,
    list,
    result,
    finish,
  };
}

for (const count of [8, 9])
  for (const mode of ['free', 'rounds'] as const) {
    test(`HTTP Liga ${count}/${mode}: calendario, privacidad, clasificación y campeón`, async () => {
      const f = await fixture(count, mode);
      await f.owner.req('post', `${f.path}/start`, false).send({}).expect(403);
      await f.owner
        .req('post', `${f.path}/start`, 'invalid')
        .send({})
        .expect(403);
      await f.outsider.req('post', `${f.path}/start`).send({}).expect(403);
      await f.owner.req('post', `${f.path}/start`).send({}).expect(200);
      try {
        const publicPath = `/api/v1/tournaments/spectate/${f.tournament.inviteCode}`;
        async function publicGet(section: string) {
          const response = await request(f.app)
            .get(`${publicPath}/${section}`)
            .expect('Cache-Control', 'no-store')
            .expect(200);
          privateFree(response.body);
          return response.body;
        }
        for (const section of ['standings', 'schedule']) {
          await request(f.app).get(`/api/v1${f.path}/${section}`).expect(401);
          await f.outsider.req('get', `${f.path}/${section}`).expect(404);
          privateFree(
            (await f.players[0]!.req('get', `${f.path}/${section}`).expect(200))
              .body,
          );
        }
        const schedule = (
          await f.owner.req('get', `${f.path}/schedule`).expect(200)
        ).body as Schedule;
        assert.equal(schedule.rounds.length, count === 8 ? 7 : 9);
        const all = schedule.rounds.flatMap((r) => r.matches);
        assert.equal(all.length, (count * (count - 1)) / 2);
        assert.equal(
          new Set(
            all.map((m) => [m.homePublicId, m.awayPublicId].sort().join(':')),
          ).size,
          all.length,
        );
        for (const round of schedule.rounds) {
          assert.equal(round.matches.length, 4);
          assert.equal(round.restingPublicIds.length, count % 2);
          assert.equal(
            new Set([
              ...round.matches.flatMap((m) => [m.homePublicId, m.awayPublicId]),
              ...round.restingPublicIds,
            ]).size,
            count,
          );
        }
        if (count === 9)
          assert.equal(
            new Set(schedule.rounds.flatMap((r) => r.restingPublicIds)).size,
            9,
          );
        const publicSchedule = (await publicGet('schedule')) as Schedule;
        assert.equal(publicSchedule.rounds.flatMap((r) => r.matches).length, 0);
        assert.equal((await publicGet('standings')).rows.length, count);
        assert.equal((await f.list('knockout')).length, 0);
        for (const round of [20]) {
          const response = await f.owner
            .req('get', `${f.path}/matches`)
            .query({ phase: 'regular', round })
            .expect(200);
          assert.equal(response.body.total, 0);
        }
        for (const query of count === 8
          ? [{ phase: 'groups' }, { round: 21 }, { round: 0 }]
          : []) {
          await f.owner
            .req('get', `${f.path}/matches`)
            .query(query)
            .expect(422);
          await request(f.app)
            .get(`${publicPath}/matches`)
            .query(query)
            .expect(422);
        }
        const initial = await f.list('regular'),
          first = initial.find((m) => m.status === 'pending')!;
        assert.ok(first);
        const matchPath = `/matches/${first.id}`;
        await f.owner
          .req('put', `${matchPath}/result`, false)
          .send({ homeScore: 4, awayScore: 0 })
          .expect(403);
        await f.owner
          .req('put', `${matchPath}/result`, 'invalid')
          .send({ homeScore: 4, awayScore: 0 })
          .expect(403);
        await f.outsider
          .req('put', `${matchPath}/result`)
          .send({ homeScore: 4, awayScore: 0 })
          .expect(403);
        await f.players[0]!.req('put', `${matchPath}/result`)
          .send({ homeScore: 4, awayScore: 0 })
          .expect(403);
        if (count === 8 && mode === 'free') {
          const reporter = f.players.find(
            (p) => p.publicId === first.homePublicId,
          )!;
          const rival = f.players.find(
            (p) => p.publicId === first.awayPublicId,
          )!;
          const report = await reporter
            .req('post', `${matchPath}/report`)
            .field('homeScore', '4')
            .field('awayScore', '0')
            .attach('evidence', png, {
              filename: 'league.png',
              contentType: 'image/png',
            })
            .expect(200);
          assert.equal(report.body.version, 1);
          assert.equal(
            ((await publicGet('schedule')) as Schedule).rounds.flatMap(
              (r) => r.matches,
            ).length,
            0,
          );
          assert.equal((await publicGet('matches')).total, 0);
          const evidence = await rival
            .req('get', `${matchPath}/evidence`)
            .expect(200);
          assert.equal(evidence.body.items.length, 1);
          await rival
            .req('post', `${matchPath}/confirm`, false)
            .send({ version: 1 })
            .expect(403);
          await rival
            .req('post', `${matchPath}/confirm`)
            .send({ version: 1 })
            .expect(200);
        } else await f.result(first);
        await f.owner
          .req('put', `${matchPath}/result`)
          .send({ homeScore: 9, awayScore: 0 })
          .expect(409);
        await assert.rejects(
          pool.query('UPDATE fcmatch.matches SET home_score=99 WHERE id=$1', [
            first.id,
          ]),
        );
        const audit = (
          await f.owner.req('get', `${matchPath}/audit`).expect(200)
        ).body;
        assert.ok(audit.items.length > 0);
        const actions = audit.items.map(
          (item: { action: string }) => item.action,
        );
        for (const action of count === 8 && mode === 'free'
          ? ['reported', 'confirmed']
          : ['direct_result'])
          assert.ok(actions.includes(action), `Falta auditoría ${action}`);
        const afterFirst = await f.list('regular');
        if (mode === 'rounds')
          assert.ok(
            afterFirst
              .filter((m) => m.round > 1)
              .every((m) => m.status === 'blocked'),
          );
        const table = await publicGet('standings');
        assert.equal(
          table.rows.reduce((n: number, r: Standing) => n + r.points, 0),
          3,
        );
        assert.equal(
          ((await publicGet('schedule')) as Schedule).rounds.flatMap(
            (r) => r.matches,
          ).length,
          1,
        );
        for (let completed = 1; completed < all.length;) {
          const pending = (await f.list('regular')).filter(
            (m) => m.status === 'pending',
          );
          assert.ok(
            pending.length,
            `Falta partido habilitado regular ${completed}`,
          );
          for (const next of pending) {
            await f.result(next);
            completed++;
          }
        }
        const standings = (
          await f.owner.req('get', `${f.path}/standings`).expect(200)
        ).body;
        assert.equal(standings.qualificationSlots, 4);
        assert.equal(standings.qualifiedPublicIds.length, 4);
        assert.deepEqual(
          standings.qualifiedPublicIds,
          standings.rows.slice(0, 4).map((r: Standing) => r.publicId),
        );
        assert.ok(
          standings.rows.every((r: Standing) => r.played === count - 1),
        );
        const bracket = (
          await f.owner.req('get', `${f.path}/bracket`).expect(200)
        ).body;
        assert.equal(bracket.rounds.length, 2);
        const seeds = standings.qualifiedPublicIds as string[];
        const pairs = bracket.rounds[0].ties.map(
          (t: { homePublicId: string; awayPublicId: string }) =>
            [t.homePublicId, t.awayPublicId].sort().join(':'),
        );
        assert.deepEqual(
          new Set(pairs),
          new Set([
            [seeds[0], seeds[3]].sort().join(':'),
            [seeds[1], seeds[2]].sort().join(':'),
          ]),
        );
        assert.equal(
          (await f.owner.req('get', f.path).expect(200)).body.status,
          'in_progress',
        );
        await f.finish();
        assert.equal((await f.list('knockout')).length, 6);
        const finalBracket = (
          await f.owner.req('get', `${f.path}/bracket`).expect(200)
        ).body;
        assert.ok(seeds.includes(finalBracket.championPublicId));
        assert.ok(seeds.includes(finalBracket.runnerUpPublicId));
        assert.notEqual(
          finalBracket.championPublicId,
          finalBracket.runnerUpPublicId,
        );
        assert.equal(finalBracket.completionReason, 'final_resolved');
        assert.deepEqual(
          (await f.owner.req('get', `${f.path}/standings`).expect(200)).body,
          { ...standings, completionReason: 'final_resolved' },
        );
        assert.equal(
          (await publicGet('standings')).completionReason,
          'final_resolved',
        );
        assert.equal(
          (await publicGet('bracket')).completionReason,
          'final_resolved',
        );
        assert.deepEqual(
          (await f.owner.req('get', `${matchPath}/audit`).expect(200)).body,
          audit,
        );
        assert.deepEqual(
          (await f.owner.req('get', `${matchPath}/evidence`).expect(200)).body
            .items,
          [],
        );
        const published = await publicGet('matches?phase=regular&limit=50');
        assert.equal(published.total, all.length);
        assert.ok(
          published.items.every(
            (m: Match) => m.status === 'confirmed' && m.stage === 'regular',
          ),
        );
        await pool.query(
          'UPDATE fcmatch.sessions SET revoked_at=CURRENT_TIMESTAMP WHERE id=$1',
          [f.players[0]!.family],
        );
        for (const section of ['standings', 'schedule'])
          await f.players[0]!.req('get', `${f.path}/${section}`).expect(401);
      } finally {
        await f.finish();
      }
    });
  }

test('HTTP Liga: retiros dejan un único elegible, campeón sin KO y motivo público/privado', async () => {
  const f = await fixture(8, 'rounds');
  await f.owner.req('post', `${f.path}/start`).send({}).expect(200);
  try {
    const survivor = f.players[0]!;
    for (let index = 1; index < f.players.length; index++) {
      await f.players[index]!.req(
        'post',
        `${f.path}/members/${f.memberIds[index]}/removal`,
      )
        .send({ reason: 'withdrawn', confirm: true })
        .expect(200);
    }
    assert.equal(
      (await f.owner.req('get', f.path).expect(200)).body.status,
      'finished',
    );
    assert.deepEqual(await f.list('knockout'), []);
    for (const section of ['standings', 'bracket']) {
      const privateView = (
        await survivor.req('get', `${f.path}/${section}`).expect(200)
      ).body;
      const publicView = (
        await request(f.app)
          .get(
            `/api/v1/tournaments/spectate/${f.tournament.inviteCode}/${section}`,
          )
          .expect('Cache-Control', 'no-store')
          .expect(200)
      ).body;
      privateFree(privateView);
      privateFree(publicView);
      assert.equal(privateView.completionReason, 'sole_eligible_player');
      assert.deepEqual(publicView, privateView);
      if (section === 'standings') {
        assert.deepEqual(privateView.qualifiedPublicIds, [survivor.publicId]);
        assert.equal(privateView.rows.length, 1);
        assert.equal(privateView.rows[0].publicId, survivor.publicId);
        assert.equal(privateView.rows[0].played, 0);
        assert.equal(privateView.rows[0].points, 0);
      } else {
        assert.deepEqual(privateView.rounds, []);
        assert.equal(privateView.championPublicId, survivor.publicId);
        assert.equal(privateView.runnerUpPublicId, null);
      }
    }
    const schedule = (
      await request(f.app)
        .get(`/api/v1/tournaments/spectate/${f.tournament.inviteCode}/schedule`)
        .expect(200)
    ).body as Schedule;
    assert.deepEqual(
      schedule.rounds.flatMap((round) => round.matches),
      [],
    );
  } finally {
    await f.finish();
  }
});

test(
  'HTTP Liga concurrente: resultado y retiro con sesiones reales no forman deadlock FK',
  { timeout: 30_000 },
  async (t) => {
    function signal() {
      let resolve!: () => void;
      const promise = new Promise<void>((done) => {
        resolve = done;
      });
      return { promise, resolve };
    }
    const playerLocked = signal();
    const ownerLocked = signal();
    const releasePlayer = signal();
    let ownerId: string | undefined, playerId: string | undefined;
    let ownerPid: number | undefined, playerPid: number | undefined;
    const pgCodes: string[] = [];
    const authCalls = new Map<string, number>();
    class BarrierSessionsRepository extends SessionsRepository {
      override async transaction<T>(
        work: (client: PoolClient) => Promise<T>,
      ): Promise<T> {
        try {
          return await super.transaction(work);
        } catch (error) {
          if (
            ownerId &&
            error &&
            typeof error === 'object' &&
            'code' in error &&
            typeof error.code === 'string'
          )
            pgCodes.push(error.code);
          throw error;
        }
      }
      override async lockedUser(client: PoolClient, id: string) {
        const user = await super.lockedUser(client, id);
        if (id === playerId || id === ownerId) {
          const call = (authCalls.get(id) ?? 0) + 1;
          authCalls.set(id, call);
          // The route authenticates once in a short preflight transaction.
          // Pause only the service's second authorization, whose transaction
          // also acquires the tournament lock and writes domain notifications.
          if (call !== 2) return user;
          const pid = (
            await client.query<{ pid: number }>(
              'SELECT pg_backend_pid() AS pid',
            )
          ).rows[0]!.pid;
          if (id === playerId) {
            playerPid = pid;
            playerLocked.resolve();
            await releasePlayer.promise;
          } else {
            ownerPid = pid;
            ownerLocked.resolve();
          }
        }
        return user;
      }
    }
    const f = await fixture(8, 'rounds', {
      realSessions: true,
      repositoryFactory: (database) => new BarrierSessionsRepository(database),
    });
    await f.owner.req('post', `${f.path}/start`).send({}).expect(200);
    let withdrawal: Promise<request.Response> | undefined;
    let result: Promise<request.Response> | undefined;
    try {
      const match = (await f.list('regular')).find(
        (m) => m.status === 'pending',
      )!;
      assert.ok(match);
      const playerIndex = f.players.findIndex(
        (p) => p.publicId === match.homePublicId,
      );
      const player = f.players[playerIndex]!;
      ownerId = f.owner.id;
      playerId = player.id;
      withdrawal = player
        .req('post', `${f.path}/members/${f.memberIds[playerIndex]}/removal`)
        .send({ reason: 'withdrawn', confirm: true })
        .then((response) => response);
      await Promise.race([
        playerLocked.promise,
        withdrawal.then(() => {
          throw new Error('El retiro terminó antes de la barrera lockedUser');
        }),
      ]);
      let ownerCompleted = false;
      result = f.owner
        .req('put', `/matches/${match.id}/result`)
        .send({ homeScore: 4, awayScore: 0 })
        .then((response) => {
          ownerCompleted = true;
          return response;
        });
      await Promise.race([
        ownerLocked.promise,
        result.then(() => {
          throw new Error(
            'El resultado terminó antes de la barrera lockedUser',
          );
        }),
      ]);
      assert.notEqual(
        ownerPid,
        playerPid,
        'Las mutaciones deben usar conexiones distintas',
      );
      // Hold the player's real auth transaction before it requests the tournament lock.
      // With FOR UPDATE the owner then waits on that user's notification FK; with
      // FOR NO KEY UPDATE the FK proceeds and the owner's whole mutation commits.
      // Observe the actual wait graph, not an assumed delay or a synthetic session.
      let waitingOnPlayer = false;
      const deadline = Date.now() + 2_000;
      while (!ownerCompleted && !waitingOnPlayer && Date.now() < deadline) {
        const observed = await pool.query<{ waiting: boolean }>(
          'SELECT $2::integer = ANY(pg_blocking_pids($1::integer)) AS waiting',
          [ownerPid, playerPid],
        );
        waitingOnPlayer = observed.rows[0]!.waiting;
      }
      assert.ok(
        ownerCompleted || waitingOnPlayer,
        'No se observó ni commit ni espera FK del propietario',
      );
      releasePlayer.resolve();
      const [removed, recorded] = await Promise.all([withdrawal, result]);
      const diagnostic = `retiro HTTP ${removed.status}, resultado HTTP ${recorded.status}, SQLSTATE ${pgCodes.join(',') || 'ninguno'}, espera FK ${waitingOnPlayer}`;
      t.diagnostic(diagnostic);
      assert.equal(removed.status, 200, diagnostic);
      assert.ok([200, 409].includes(recorded.status), diagnostic);
      assert.deepEqual(pgCodes, [], diagnostic);
      ownerId = undefined;
      playerId = undefined;
      const persisted = (
        await f.owner.req('get', `/matches/${match.id}`).expect(200)
      ).body;
      assert.equal(
        persisted.status,
        recorded.status === 200 ? 'confirmed' : 'cancelled',
      );
      assert.equal(persisted.homeScore, recorded.status === 200 ? 4 : null);
      assert.equal(persisted.awayScore, recorded.status === 200 ? 0 : null);
      const standings = (
        await f.owner.req('get', `${f.path}/standings`).expect(200)
      ).body;
      assert.equal(standings.rows.length, 7);
      assert.ok(
        standings.rows.every(
          (row: Standing) =>
            row.publicId !== player.publicId &&
            row.played === 0 &&
            row.points === 0,
        ),
      );
      const notifications = await pool.query<{
        user_id: string;
        count: string;
      }>(
        `SELECT user_id, count(*) AS count FROM fcmatch.notifications
       WHERE type='result_confirmed' AND event_key=$1 AND target=$2::jsonb GROUP BY user_id`,
        [
          `confirmed:${match.id}`,
          JSON.stringify({ kind: 'match', id: match.id }),
        ],
      );
      assert.equal(notifications.rows.length, recorded.status === 200 ? 3 : 0);
      assert.ok(notifications.rows.every((row) => row.count === '1'));
      if (recorded.status === 200)
        assert.deepEqual(
          new Set(notifications.rows.map((row) => row.user_id)),
          new Set([
            f.owner.id,
            player.id,
            f.players.find((p) => p.publicId === match.awayPublicId)!.id,
          ]),
        );
      const audit = (
        await f.owner.req('get', `/matches/${match.id}/audit`).expect(200)
      ).body;
      assert.equal(
        audit.items.filter(
          (item: { action: string }) => item.action === 'direct_result',
        ).length,
        recorded.status === 200 ? 1 : 0,
      );
      await f.owner
        .req('put', `/matches/${match.id}/result`)
        .send({ homeScore: 9, awayScore: 0 })
        .expect(409);
      await f.finish();
      assert.deepEqual(
        (await f.owner.req('get', `/matches/${match.id}`).expect(200)).body,
        persisted,
      );
      assert.deepEqual(
        (await f.owner.req('get', `/matches/${match.id}/audit`).expect(200))
          .body,
        audit,
      );
    } finally {
      ownerId = undefined;
      playerId = undefined;
      releasePlayer.resolve();
      await Promise.allSettled([withdrawal, result]);
      await f.finish();
    }
  },
);
