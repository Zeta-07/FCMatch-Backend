import assert from 'node:assert/strict';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import type { Pool } from 'pg';
import { runner } from 'node-pg-migrate';
import request from 'supertest';
import sharp from 'sharp';
import { createApp } from '../../src/app.js';
import { loadConfig } from '../../src/shared/config/env.js';
import { loadIdentityConfig } from '../../src/shared/config/identity.js';
import { createPool } from '../../src/shared/db/pool.js';
import { S3EvidenceStorage } from '../../src/shared/storage/evidence.js';
import type {
  Bracket,
  GroupStageView,
  MatchView,
  ScheduleView,
} from '../../src/shared/api/types.gen.js';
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
    const url = new URL(endpoint);
    assert.ok(['127.0.0.1', 'localhost'].includes(url.hostname));
    assert.ok(!['31333', '31888'].includes(url.port));
  }
  // Only the isolated TEST database is migrated; no reset, down or infrastructure startup.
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

function privateFree(value: unknown) {
  assert.doesNotMatch(
    JSON.stringify(value),
    /"(?:email|password_hash|passwordHash|refresh_token_hash|inviteCode|invite_code|evidence|evidences|evidenceFiles|objectKey|object_key|report|reports|dispute|disputes|reason|autoConfirmAt|csrfFamily|url|userId|home_id|away_id)"/,
  );
}

async function fixture(count: number, mode: 'free' | 'rounds' = 'rounds') {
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
    throw new Error('Fixture de grupos no debe enviar correo');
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
  let requests = 0;
  function http(method: 'get' | 'post' | 'put', path: string) {
    assert.ok(
      ++requests <= 120,
      'Cada escenario debe respetar el límite global real',
    );
    const agent = request(app);
    return agent[method](`/api/v1${path}`).expect('Cache-Control', 'no-store');
  }
  const passwordHash = await passwords.hash('Fixture sintética HTTP grupos');
  async function user() {
    const id = randomUUID(),
      family = randomUUID(),
      refresh = randomBytes(32).toString('base64url');
    const inserted = await pool.query<{ public_id: string }>(
      `INSERT INTO fcmatch.users(id,email,username,password_hash,email_verified_at) VALUES($1,$2,$3,$4,CURRENT_TIMESTAMP) RETURNING public_id`,
      [
        id,
        `${id}@fcmatch.test`,
        `grp_${id.replaceAll('-', '').slice(0, 24)}`,
        passwordHash,
      ],
    );
    // Real persisted refresh family and real signed JWT, as in league-http.test.ts.
    // No auth mocks, fake contexts, limiter resets or spoofed HTTP addresses.
    await pool.query(
      `INSERT INTO fcmatch.sessions(id,family_id,user_id,refresh_token_hash,client_context,client_origin,device,expires_at) VALUES($1,$1,$2,$3,'web',$4,'Fixture HTTP grupos',CURRENT_TIMESTAMP + interval '1 day')`,
      [family, id, tokenDigest(refresh), config.webOrigin],
    );
    const context = {
      origin: config.webOrigin,
      client: 'web' as const,
      csrfFamily: family,
    };
    const { accessToken } = await tokens.issue(
      id,
      family,
      new Date(Date.now() + 3_600_000),
      context,
    );
    await sessions.authenticate(accessToken, context);
    let csrfToken = '',
      cookies = `fcmatch_refresh_web=${refresh}`;
    async function connect() {
      if (csrfToken) return;
      const response = await http('get', '/auth/csrf')
        .set('Origin', config.webOrigin)
        .set('Cookie', cookies)
        .expect(200);
      csrfToken = response.body.csrfToken;
      const set = response.headers['set-cookie'] as unknown as string[];
      const jar = new Map([['fcmatch_refresh_web', refresh]]);
      for (const cookie of set) {
        const first = cookie.split(';')[0]!;
        const equal = first.indexOf('=');
        const name = first.slice(0, equal),
          value = first.slice(equal + 1);
        if (value) jar.set(name, value);
        else jar.delete(name);
      }
      cookies = [...jar].map(([name, value]) => `${name}=${value}`).join('; ');
    }
    function req(
      method: 'get' | 'post' | 'put',
      path: string,
      csrf: boolean | 'invalid' = true,
    ) {
      assert.ok(csrfToken, 'Conectar CSRF antes de usar HTTP autenticado');
      const result = http(method, path)
        .set('Origin', config.webOrigin)
        .set('Authorization', `Bearer ${accessToken}`)
        .set('Cookie', cookies);
      if (csrf)
        result.set(
          'X-CSRF-Token',
          csrf === 'invalid' ? 'invalid-csrf' : csrfToken,
        );
      return result;
    }
    return {
      id,
      family,
      publicId: inserted.rows[0]!.public_id,
      accessToken,
      context,
      connect,
      req,
    };
  }
  const owner = await user(),
    outsider = await user();
  await owner.connect();
  await outsider.connect();
  const players = [];
  for (let i = 0; i < count; i++) players.push(await user());
  const created = await owner
    .req('post', '/tournaments')
    .send({
      name: `Grupos HTTP ${randomUUID()}`,
      format: 'groups',
      maxParticipants: count,
      advanceMode: mode,
      startDate: '2099-01-01T00:00:00.000Z',
    })
    .expect(201);
  const tournament = created.body as { id: string; inviteCode: string };
  const path = `/tournaments/${tournament.id}`,
    publicPath = `/tournaments/spectate/${tournament.inviteCode}`;
  const memberIds: string[] = [];
  // Service setup exercises real authorization/transactions without spending HTTP budget on 32 joins.
  for (const player of players) {
    const joined = await tournaments.join(
      player.accessToken,
      player.context,
      tournament.id,
      { code: tournament.inviteCode },
    );
    assert.equal(joined.outcome, 'joined');
    assert.ok('member' in joined && joined.member);
    memberIds.push(joined.member.id);
  }
  async function groups() {
    return (await owner.req('get', `${path}/groups`).expect(200))
      .body as GroupStageView;
  }
  async function publicGet(section: string) {
    const response = await http('get', `${publicPath}/${section}`).expect(200);
    privateFree(response.body);
    return response.body;
  }
  async function list(phase: 'regular' | 'knockout') {
    const response = await owner
      .req('get', `${path}/matches`)
      .query({ phase, limit: 50 })
      .expect(200);
    assert.ok(response.body.total <= 50);
    return response.body.items as MatchView[];
  }
  async function result(match: MatchView) {
    await owner
      .req('put', `/matches/${match.id}/result`)
      .send({
        homeScore: match.leg === 2 ? 0 : 4,
        awayScore: match.leg === 2 ? 1 : 0,
      })
      .expect(200);
  }
  async function play(phase: 'regular' | 'knockout') {
    for (let round = 0; round < 20; round++) {
      const pending = (await list(phase)).filter((m) => m.status === 'pending');
      if (!pending.length) return;
      for (const match of pending) await result(match);
    }
    assert.fail('La fase debe resolverse sin bucles ni empates globales');
  }
  async function finish(withWo = false) {
    await play('knockout');
    const bracket = (await owner.req('get', `${path}/bracket`).expect(200))
      .body as Bracket;
    assert.equal(
      (await owner.req('get', path).expect(200)).body.status,
      'finished',
    );
    assert.equal(bracket.completionReason, 'final_resolved');
    assert.ok(bracket.championPublicId);
    assert.ok(bracket.runnerUpPublicId);
    assert.notEqual(bracket.championPublicId, bracket.runnerUpPublicId);
    const games = await list('knockout');
    assert.ok(
      games.every(
        (m) =>
          m.groupId === null &&
          (m.status === 'confirmed' || (withWo && m.status === 'wo')),
      ),
    );
    if (withWo)
      assert.ok(
        games.some((m) => m.status === 'wo'),
        'La baja posterior al cuadro conserva W.O., sin inventar confirmados',
      );
    const final = games.filter(
      (m) => m.round === Math.max(...games.map((m) => m.round)),
    );
    assert.deepEqual(final.map((m) => m.leg).sort(), [1, 2]);
    await matches.cleanupEvidence();
    return bracket;
  }
  return {
    owner,
    outsider,
    players,
    memberIds,
    tournament,
    path,
    publicPath,
    http,
    groups,
    publicGet,
    list,
    result,
    play,
    finish,
    requests: () => requests,
  };
}

for (const [count, mode] of [
  [8, 'free'],
  [10, 'rounds'],
  [13, 'rounds'],
  [32, 'rounds'],
] as const) {
  test(`HTTP grupos ${count}/${mode}: calendario global, cierre revisable, siembra y final real`, async (t) => {
    const f = await fixture(count, mode);
    const initial = await f.groups();
    assert.equal(initial.version, 0);
    assert.equal(initial.status, 'unprepared');
    assert.deepEqual(initial.groups, []);
    // Starting with no prior distribution is the sole automatic draw path.
    await f.owner.req('post', `${f.path}/start`).send({}).expect(200);
    const active = await f.groups();
    assert.equal(active.status, 'regular');
    assert.equal(active.needsRedistribution, false);
    const sizes = active.groups.map((g) => g.participantPublicIds.length);
    assert.equal(sizes.length, Math.ceil(count / 4));
    assert.ok(sizes.every((n) => n === 3 || n === 4));
    assert.ok(Math.max(...sizes) - Math.min(...sizes) <= 1);
    if (count === 10) assert.deepEqual([...sizes].sort(), [3, 3, 4]);
    assert.equal(
      new Set(active.groups.flatMap((g) => g.participantPublicIds)).size,
      count,
    );
    const schedule = (
      await f.owner.req('get', `${f.path}/schedule`).expect(200)
    ).body as ScheduleView;
    assert.deepEqual(
      schedule.rounds.map((r) => r.number),
      [1, 2, 3],
    );
    const games = schedule.rounds.flatMap((r) => r.matches);
    assert.equal(
      games.length,
      sizes.reduce((n, size) => n + (size * (size - 1)) / 2, 0),
    );
    assert.equal(
      new Set(
        games.map((m) => [m.homePublicId, m.awayPublicId].sort().join(':')),
      ).size,
      games.length,
    );
    for (const round of schedule.rounds) {
      assert.equal(
        round.restingPublicIds.length,
        sizes.filter((n) => n === 3).length,
      );
      assert.equal(
        new Set([
          ...round.matches.flatMap((m) => [m.homePublicId, m.awayPublicId]),
          ...round.restingPublicIds,
        ]).size,
        count,
      );
    }
    for (const match of games) {
      const group = active.groups.find((g) => g.id === match.groupId);
      assert.ok(group?.participantPublicIds.includes(match.homePublicId));
      assert.ok(group?.participantPublicIds.includes(match.awayPublicId));
    }
    if (mode === 'rounds')
      assert.ok(
        games.filter((m) => m.round > 1).every((m) => m.status === 'blocked'),
      );
    const group = active.groups[0]!;
    const filtered = await f.owner
      .req('get', `${f.path}/matches`)
      .query({ group: group.id, phase: 'regular', limit: 50 })
      .expect(200);
    assert.equal(filtered.body.total, (sizes[0]! * (sizes[0]! - 1)) / 2);
    assert.ok(
      (filtered.body.items as MatchView[]).every((m) => m.groupId === group.id),
    );
    const noKnockout = await f.owner
      .req('get', `${f.path}/matches`)
      .query({ group: group.id, phase: 'knockout' })
      .expect(200);
    assert.equal(noKnockout.body.total, 0);
    assert.deepEqual(
      ((await f.publicGet('schedule')) as ScheduleView).rounds.flatMap(
        (r) => r.matches,
      ),
      [],
    );
    await f.owner
      .req('post', `${f.path}/groups/validate-seeding`)
      .send({ version: active.version, confirm: true })
      .expect(409);

    if (count === 8) {
      const first = games.find((m) => m.status === 'pending')!;
      const reporter = f.players.find(
        (p) => p.publicId === first.homePublicId,
      )!;
      const rival = f.players.find((p) => p.publicId === first.awayPublicId)!;
      await reporter.connect();
      await rival.connect();
      const report = await reporter
        .req('post', `/matches/${first.id}/report`)
        .field('homeScore', '4')
        .field('awayScore', '0')
        .attach('evidence', png, {
          filename: 'groups.png',
          contentType: 'image/png',
        })
        .expect(200);
      const evidence = await rival
        .req('get', `/matches/${first.id}/evidence`)
        .expect(200);
      assert.equal(evidence.body.items.length, 1);
      assert.equal((await f.publicGet('matches')).total, 0);
      await rival
        .req('post', `/matches/${first.id}/confirm`)
        .send({ version: report.body.version })
        .expect(200);
    } else {
      await f.result(games.find((m) => m.status === 'pending')!);
      assert.ok(
        (await f.list('regular'))
          .filter((m) => m.round > 1)
          .every((m) => m.status === 'blocked'),
        'Una jornada global espera también a los demás grupos',
      );
    }
    await f.play('regular');
    const closed = await f.groups();
    assert.equal(closed.status, 'knockout');
    assert.ok(closed.closedAt);
    assert.ok(closed.validatedAt);
    assert.equal(closed.qualificationSlots, active.groups.length * 2);
    assert.equal(
      closed.bracketSlots,
      2 ** Math.ceil(Math.log2(active.groups.length * 2)),
    );
    assert.equal(closed.seeding!.qualifiers.length, closed.qualificationSlots);
    for (const group of closed.groups) {
      assert.ok(
        group.rows.every(
          (r) => r.played === group.participantPublicIds.length - 1,
        ),
      );
      assert.deepEqual(
        new Set(
          closed
            .seeding!.qualifiers.filter((q) => q.groupId === group.id)
            .map((q) => q.publicId),
        ),
        new Set(group.rows.slice(0, 2).map((r) => r.publicId)),
      );
    }
    // Independent exact-ratio ordering oracle; never call the production ranking engine.
    const lot = closed.lottery!;
    const digest = (id: string) =>
      createHash('sha256').update(`${lot.seed}:${id}`).digest('hex');
    const expected = [...closed.seeding!.qualifiers].sort((a, b) => {
      if (a.position !== b.position) return a.position - b.position;
      for (const key of ['points', 'goalDifference', 'goalsFor'] as const) {
        const diff = b[key] * (a.played || 1) - a[key] * (b.played || 1);
        if (diff) return diff;
      }
      return digest(a.publicId).localeCompare(digest(b.publicId));
    });
    assert.deepEqual(
      closed.seeding!.qualifiers.map((q) => q.publicId),
      expected.map((q) => q.publicId),
    );
    assert.equal(closed.seeding!.sameGroupPairs, 0);
    // Six qualifiers in eight slots give two first-place byes: the remaining
    // first-place player cannot face all three runners-up, so one 2nd/2nd is required.
    assert.equal(closed.seeding!.samePositionPairs, count === 10 ? 1 : 0);
    const byes = closed.seeding!.firstRound.filter(
      (pair) => !pair.homePublicId || !pair.awayPublicId,
    );
    assert.equal(
      byes.length,
      closed.bracketSlots! - closed.qualificationSlots!,
    );
    assert.ok(
      byes.every((pair) =>
        closed.seeding!.qualifiers.some(
          (q) =>
            q.position === 1 &&
            q.publicId === (pair.homePublicId ?? pair.awayPublicId),
        ),
      ),
    );
    assert.deepEqual(
      await f.groups(),
      closed,
      'Lectura no vuelve a sortear ni cambia plan',
    );
    assert.deepEqual(await f.publicGet('groups'), closed);
    assert.ok((await f.list('knockout')).length > 0);
    assert.ok((await f.publicGet('bracket')).rounds.length > 0);
    const validated = await f.owner
      .req('post', `${f.path}/groups/validate-seeding`)
      .send({ version: closed.version, confirm: true })
      .expect(200);
    assert.equal(validated.body.status, 'knockout');
    assert.ok(validated.body.validatedAt);
    assert.deepEqual(validated.body.seeding, closed.seeding);
    await f.owner
      .req('post', `${f.path}/groups/validate-seeding`)
      .send({ version: closed.version, confirm: true })
      .expect(200);
    const bracket = (await f.owner.req('get', `${f.path}/bracket`).expect(200))
      .body as Bracket;
    assert.deepEqual(
      bracket.rounds[0]!.ties.map(({ homePublicId, awayPublicId }) => ({
        homePublicId,
        awayPublicId,
      })),
      closed.seeding!.firstRound,
    );
    await f.finish();
    assert.equal(
      (await f.publicGet('groups')).completionReason,
      'final_resolved',
    );
    t.diagnostic(
      `${f.requests()}/120 solicitudes HTTP, servicios/PG/S3 reales`,
    );
  });
}

test('HTTP grupos: permisos, CSRF/JSON/DTO estrictos, edición manual y roster obsoleto requieren nuevo sorteo', async (t) => {
  const f = await fixture(9);
  const player = f.players[0]!;
  await player.connect();
  const mutation = `${f.path}/groups/draw`;
  await f.http('get', `${f.path}/groups`).expect(401);
  await f.outsider.req('get', `${f.path}/groups`).expect(404);
  await f.outsider.req('post', mutation).send({ version: 0 }).expect(403);
  await player.req('post', mutation).send({ version: 0 }).expect(403);
  await player
    .req('post', `${f.path}/groups/validate-seeding`)
    .send({ version: 1, confirm: true })
    .expect(403);
  await f.owner
    .req('put', `${f.path}/members/${f.memberIds[0]}/collaborator`)
    .send({ enabled: true })
    .expect(200);
  await player.req('post', mutation).send({ version: 0 }).expect(403);
  for (const csrf of [false, 'invalid'] as const)
    await f.owner.req('post', mutation, csrf).send({ version: 0 }).expect(403);
  await f.owner
    .req('post', mutation)
    .type('text')
    .send('{"version":0}')
    .expect(415);
  for (const payload of [
    { version: -1 },
    { version: '0' },
    { version: 0, extra: true },
    {},
  ])
    await f.owner.req('post', mutation).send(payload).expect(422);
  for (const endpoint of [`${f.path}/groups`, `${f.publicPath}/groups`])
    await f
      .http('get', endpoint)
      .query({ unknown: true })
      .set('Origin', 'http://localhost:4200')
      .expect(422);
  await f.owner
    .req('post', mutation)
    .query({ unknown: true })
    .send({ version: 0 })
    .expect(422);
  const drawn = (
    await f.owner.req('post', mutation).send({ version: 0 }).expect(200)
  ).body as GroupStageView;
  assert.equal(drawn.status, 'prepared');
  await f.owner.req('post', mutation).send({ version: 0 }).expect(409);
  const groups = [0, 3, 6].map((start) => ({
    memberIds: f.memberIds.slice(start, start + 3),
  }));
  await f.owner
    .req('put', `${f.path}/groups`, false)
    .send({ version: drawn.version, groups })
    .expect(403);
  await f.owner
    .req('post', `${f.path}/groups/validate-seeding`, false)
    .send({ version: drawn.version, confirm: true })
    .expect(403);
  await player
    .req('put', `${f.path}/groups`)
    .send({ version: drawn.version, groups })
    .expect(403);
  await f.owner
    .req('put', `${f.path}/groups`)
    .send({ version: drawn.version, groups: [groups[0], groups[0], groups[2]] })
    .expect(422);
  const edited = (
    await f.owner
      .req('put', `${f.path}/groups`)
      .send({ version: drawn.version, groups })
      .expect(200)
  ).body as GroupStageView;
  assert.equal(edited.version, drawn.version + 1);
  assert.deepEqual(
    edited.groups.map((g) => new Set(g.participantPublicIds)),
    [0, 3, 6].map(
      (start) =>
        new Set(f.players.slice(start, start + 3).map((p) => p.publicId)),
    ),
  );
  await player
    .req('post', `${f.path}/members/${f.memberIds[0]}/removal`)
    .send({ reason: 'withdrawn', confirm: true })
    .expect(200);
  const stale = await f.groups();
  assert.equal(stale.needsRedistribution, true);
  await f.owner.req('post', `${f.path}/start`).send({}).expect(409);
  const redrawn = (
    await f.owner
      .req('post', mutation)
      .send({ version: stale.version })
      .expect(200)
  ).body as GroupStageView;
  assert.equal(redrawn.needsRedistribution, false);
  assert.deepEqual(
    redrawn.groups.map((g) => g.participantPublicIds.length),
    [4, 4],
  );
  await f.owner.req('post', `${f.path}/start`).send({}).expect(200);
  await f.owner
    .req('post', mutation)
    .send({ version: redrawn.version })
    .expect(409);
  for (const payload of [
    { version: 0, confirm: true },
    { version: 1, confirm: false },
    { version: 1, confirm: true, extra: true },
  ])
    await f.owner
      .req('post', `${f.path}/groups/validate-seeding`)
      .send(payload)
      .expect(422);
  await f.owner
    .req('get', `${f.path}/matches`)
    .query({ group: 'invalid' })
    .expect(422);
  await f
    .http('get', `${f.publicPath}/matches`)
    .query({ phase: 'groups' })
    .expect(422);
  await f.owner
    .req('post', `${f.path}/cancel`)
    .send({ confirm: true })
    .expect(200);
  t.diagnostic(`${f.requests()}/120 solicitudes HTTP sin resetear límites`);
});

test('HTTP grupos: retiro tras transición automática conserva clasificados y cuadro, sin terceros', async (t) => {
  const f = await fixture(8);
  await f.owner.req('post', `${f.path}/start`).send({}).expect(200);
  await f.play('regular');
  const closed = await f.groups();
  const frozen = closed.groups.map((g) => g.rows);
  const qualifiers = closed.seeding!.qualifiers;
  // Keep exactly two original qualifiers; vacancies never promote third places.
  for (const qualifier of qualifiers.slice(2)) {
    const index = f.players.findIndex((p) => p.publicId === qualifier.publicId);
    const player = f.players[index]!;
    await player.connect();
    await player
      .req('post', `${f.path}/members/${f.memberIds[index]}/removal`)
      .send({ reason: 'withdrawn', confirm: true })
      .expect(200);
  }
  await f.owner
    .req('post', `${f.path}/groups/validate-seeding`)
    .send({ version: closed.version, confirm: true })
    .expect(200);
  const revised = await f.groups();
  assert.equal(revised.status, 'knockout');
  assert.equal(revised.version, closed.version);
  assert.deepEqual(
    revised.groups.map((g) => g.rows),
    frozen,
  );
  assert.deepEqual(
    revised.seeding!.qualifiers.map((q) => q.publicId),
    qualifiers.map((q) => q.publicId),
  );
  assert.equal(revised.seeding!.qualifiers.filter((q) => q.eligible).length, 2);
  assert.ok((await f.list('knockout')).length > 0);
  await f.owner
    .req('post', `${f.path}/groups/validate-seeding`)
    .send({ version: revised.version, confirm: true })
    .expect(200);
  const bracket = await f.finish(true);
  assert.equal(bracket.rounds.length, 2);
  assert.ok((await f.list('knockout')).length >= 2);
  assert.ok(
    qualifiers.slice(0, 2).some((q) => q.publicId === bracket.championPublicId),
  );
  t.diagnostic(`${f.requests()}/120 solicitudes HTTP`);
});
