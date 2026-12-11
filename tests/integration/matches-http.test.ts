import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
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
let jpeg: Buffer;

before(async () => {
  assert.ok(base.TEST_DATABASE_URL);
  const database = new URL(base.TEST_DATABASE_URL);
  assert.ok(['127.0.0.1', 'localhost'].includes(database.hostname));
  assert.ok(database.pathname.endsWith('_test'));
  assert.ok(!['5550', '5433'].includes(database.port));
  assert.notEqual(database.pathname, new URL(base.DATABASE_URL).pathname);
  assert.ok(
    ['127.0.0.1', 'localhost'].includes(new URL(base.S3_ENDPOINT).hostname),
  );
  assert.notEqual(new URL(base.S3_ENDPOINT).port, '31333');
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
  jpeg = await sharp(randomBytes(64 * 64 * 3), {
    raw: { width: 64, height: 64, channels: 3 },
  })
    .jpeg()
    .toBuffer();
});
after(async () => {
  storage?.close();
  if (pool) await pool.end();
});

type Match = {
  id: string;
  status: string;
  leg: number;
  homePublicId: string;
  awayPublicId: string;
};
function privateFree(value: unknown) {
  assert.doesNotMatch(
    JSON.stringify(value),
    /"(?:email|password_hash|passwordHash|refresh_token_hash|inviteCode|invite_code|evidence|objectKey|object_key|report|dispute|reason|autoConfirmAt|csrfFamily|url)"/,
  );
}

async function fixture() {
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
    throw new Error('Fixture HTTP no debe enviar correo');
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
  const passwordHash = await passwords.hash('Fixture sintética HTTP Fase 5');
  async function user() {
    const id = randomUUID();
    const inserted = await pool.query<{ public_id: string }>(
      `INSERT INTO fcmatch.users(id,email,username,password_hash,email_verified_at)
       VALUES($1,$2,$3,$4,CURRENT_TIMESTAMP) RETURNING public_id`,
      [
        id,
        `${id}@fcmatch.test`,
        `http_${id.replaceAll('-', '').slice(0, 24)}`,
        passwordHash,
      ],
    );
    const family = randomUUID(),
      refresh = randomBytes(32).toString('base64url');
    await pool.query(
      `INSERT INTO fcmatch.sessions(id,family_id,user_id,refresh_token_hash,client_context,client_origin,device,expires_at)
       VALUES($1,$1,$2,$3,'web',$4,'Fixture HTTP Fase 5',CURRENT_TIMESTAMP + interval '1 day')`,
      [family, id, tokenDigest(refresh), config.webOrigin],
    );
    const bootstrap = await request(app)
      .get('/api/v1/auth/csrf')
      .set('Origin', config.webOrigin)
      .set('Cookie', `fcmatch_refresh_web=${refresh}`)
      .expect('Cache-Control', 'no-store')
      .expect(200);
    const jar = new Map([['fcmatch_refresh_web', refresh]]);
    for (const cookie of (bootstrap.headers['set-cookie'] ??
      []) as unknown as string[]) {
      const first = cookie.split(';')[0]!,
        equal = first.indexOf('=');
      const name = first.slice(0, equal),
        value = first.slice(equal + 1);
      if (value) jar.set(name, value);
      else jar.delete(name);
    }
    const cookies = [...jar]
      .map(([name, value]) => `${name}=${value}`)
      .join('; ');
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
    function req(
      method: 'get' | 'post' | 'patch' | 'put',
      path: string,
      csrf = true,
    ) {
      const agent = request(app);
      const result = agent[method](`/api/v1${path}`)
        .set('Origin', config.webOrigin)
        .set('Authorization', `Bearer ${accessToken}`)
        .set('Cookie', cookies)
        .expect('Cache-Control', 'no-store');
      if (csrf) result.set('X-CSRF-Token', bootstrap.body.csrfToken);
      return result;
    }
    return { id, publicId: inserted.rows[0]!.public_id, req };
  }
  const owner = await user(),
    players = [];
  for (let i = 0; i < 8; i++) players.push(await user());
  const created = await owner
    .req('post', '/tournaments')
    .send({
      name: `HTTP Fase 5 ${randomUUID()}`,
      format: 'knockout',
      maxParticipants: 8,
      startDate: '2099-01-01T00:00:00.000Z',
    })
    .expect(201);
  const tournament = created.body as { id: string; inviteCode: string };
  const path = `/tournaments/${tournament.id}`,
    memberIds: string[] = [];
  for (const player of players) {
    const joined = await player
      .req('post', `${path}/join`)
      .send({ code: tournament.inviteCode })
      .expect(200);
    assert.equal(joined.body.outcome, 'joined');
    memberIds.push(joined.body.member.id);
  }
  await owner
    .req('put', `${path}/seeding`)
    .send({ mode: 'manual', memberIds })
    .expect(200);
  await owner.req('post', `${path}/start`).send({}).expect(200);
  async function list() {
    const response = await owner
      .req('get', `${path}/matches`)
      .query({ limit: 50 })
      .expect(200);
    return response.body.items as Match[];
  }
  async function finish() {
    // Persist synthetic UUID history: immutable matches/audit are NEVER deleted or bypassed.
    // Finish through the API before cleanup so evidence retention follows the real lifecycle.
    for (let i = 0; i < 30; i++) {
      const rows = await list();
      const next = rows.find((m) =>
        ['pending', 'reported', 'disputed'].includes(m.status),
      );
      if (!next) break;
      await owner
        .req(
          next.status === 'disputed' ? 'post' : 'put',
          `/matches/${next.id}/${next.status === 'disputed' ? 'resolve' : 'result'}`,
        )
        .send({
          homeScore: next.leg === 2 ? 0 : 4,
          awayScore: next.leg === 2 ? 1 : 0,
        })
        .expect(200);
    }
    const final = await owner.req('get', path).expect(200);
    assert.equal(final.body.status, 'finished');
    await matches.cleanupEvidence();
  }
  return { app, owner, players, tournament, path, list, finish, matches };
}

for (const disputed of [false, true]) {
  test(`HTTP real + PG + S3: reporte/edit/${disputed ? 'disputa/resolución ajena' : 'confirmación rival'}/campeón/cleanup`, async () => {
    const f = await fixture();
    try {
      const bracket = await f.owner.req('get', `${f.path}/bracket`).expect(200);
      assert.equal(bracket.body.rounds.length, 3);
      const rows = await f.list();
      assert.equal(rows.length, 8);
      const match = rows.find((m) => m.status === 'pending')!;
      assert.ok(match);
      const reporter = f.players.find(
        (p) => p.publicId === match.homePublicId,
      )!;
      const rival = f.players.find((p) => p.publicId === match.awayPublicId)!;
      const unrelated = f.players.find((p) => p !== reporter && p !== rival)!;
      const reportPath = `/matches/${match.id}`;
      await reporter
        .req('post', `${reportPath}/report`, false)
        .field('homeScore', '2')
        .field('awayScore', '0')
        .attach('evidence', png, {
          filename: 'result.png',
          contentType: 'image/png',
        })
        .expect(403);
      const first = await reporter
        .req('post', `${reportPath}/report`)
        .field('homeScore', '2')
        .field('awayScore', '0')
        .attach('evidence', png, {
          filename: 'result.png',
          contentType: 'image/png',
        })
        .expect(200);
      assert.equal(first.body.version, 1);
      const edited = await reporter
        .req('patch', `${reportPath}/report`)
        .field('homeScore', '3')
        .field('awayScore', '1')
        .field('version', '1')
        .attach('evidence', jpeg, {
          filename: 'edited.jpg',
          contentType: 'image/jpeg',
        })
        .expect(200);
      assert.equal(edited.body.version, 2);
      assert.ok(
        Date.parse(edited.body.autoConfirmAt) >
          Date.parse(first.body.autoConfirmAt),
      );
      assert.ok(
        Math.abs(
          Date.parse(edited.body.autoConfirmAt) - Date.now() - 86_400_000,
        ) < 10_000,
      );
      await rival
        .req('post', `${reportPath}/confirm`)
        .send({ version: 1 })
        .expect(409);
      await reporter
        .req('post', `${reportPath}/confirm`)
        .send({ version: 2 })
        .expect(403);
      const evidence = await rival
        .req('get', `${reportPath}/evidence`)
        .expect(200);
      assert.equal(evidence.body.items.length, 1);
      const signed = new URL(evidence.body.items[0].url);
      assert.equal(signed.port, new URL(base.S3_ENDPOINT).port);
      assert.equal(signed.searchParams.get('X-Amz-Expires'), '60');
      const downloaded = await fetch(signed);
      assert.equal(downloaded.status, 200);
      const downloadedBytes = Buffer.from(await downloaded.arrayBuffer());
      assert.equal(evidence.body.items[0].size, downloadedBytes.length);
      assert.equal((await sharp(downloadedBytes).metadata()).format, 'webp');
      assert.equal(downloaded.headers.get('content-type'), 'image/webp');
      assert.equal(evidence.body.items[0].contentType, 'image/webp');
      assert.match(signed.pathname, /\.webp$/);
      const unsigned = new URL(signed);
      unsigned.search = '';
      const denied = await fetch(unsigned);
      assert.equal(denied.status, 403);
      await denied.body?.cancel();
      await unrelated.req('get', `${reportPath}/evidence`).expect(403);
      privateFree((await unrelated.req('get', reportPath).expect(200)).body);
      if (disputed) {
        await rival
          .req('post', `${reportPath}/dispute`)
          .send({ version: 2, reason: 'Marcador sintético en revisión' })
          .expect(200);
        await reporter
          .req('post', `${reportPath}/resolve`)
          .send({ homeScore: 3, awayScore: 1 })
          .expect(403);
        await f.owner
          .req('post', `${reportPath}/resolve`)
          .send({ homeScore: 3, awayScore: 1 })
          .expect(200);
      } else {
        await rival
          .req('post', `${reportPath}/confirm`)
          .send({ version: 2 })
          .expect(200);
      }
      const confirmed = await rival.req('get', reportPath).expect(200);
      assert.equal(confirmed.body.status, 'confirmed');
      assert.equal(confirmed.body.homeScore, 3);
      assert.equal(confirmed.body.awayScore, 1);
      await f.owner
        .req('put', `${reportPath}/result`)
        .send({ homeScore: 9, awayScore: 0 })
        .expect(409);
      await reporter
        .req('put', `${reportPath}/result`)
        .send({ homeScore: 9, awayScore: 0 })
        .expect(403);
      for (const section of ['bracket', 'matches']) {
        const spectator = await request(f.app)
          .get(
            `/api/v1/tournaments/spectate/${f.tournament.inviteCode}/${section}`,
          )
          .expect('Cache-Control', 'no-store')
          .expect(200);
        privateFree(spectator.body);
        if (section === 'matches')
          assert.ok(
            spectator.body.items.every((m: Match) => m.status === 'confirmed'),
          );
      }
      const audit = await f.owner.req('get', `${reportPath}/audit`).expect(200);
      const actions = audit.body.items.map(
        (item: { action: string }) => item.action,
      );
      for (const action of [
        'reported',
        'report_edited',
        ...(disputed ? ['disputed', 'resolved'] : ['confirmed']),
      ])
        assert.ok(actions.includes(action), `Falta auditoría ${action}`);
      const keys = await pool.query<{ object_key: string }>(
        `SELECT e.object_key FROM fcmatch.evidence_files e JOIN fcmatch.match_reports r ON r.id=e.report_id WHERE r.match_id=$1`,
        [match.id],
      );
      assert.equal(keys.rows.length, 2);
      await f.finish();
      await f.matches.cleanupEvidence();
      for (const { object_key: key } of keys.rows) {
        const absent = await fetch((await storage.signedUrl(key)).url);
        assert.equal(absent.status, 404);
        await absent.body?.cancel();
      }
      assert.deepEqual(
        (await rival.req('get', `${reportPath}/evidence`).expect(200)).body
          .items,
        [],
      );
      assert.deepEqual(
        (await f.owner.req('get', `${reportPath}/audit`).expect(200)).body,
        audit.body,
      );
      const finalBracket = await f.owner
        .req('get', `${f.path}/bracket`)
        .expect(200);
      assert.equal(typeof finalBracket.body.championPublicId, 'string');
    } finally {
      // On assertion failures also finish only this fixture; never delete retained in-progress evidence.
      await f.finish();
    }
  });
}
