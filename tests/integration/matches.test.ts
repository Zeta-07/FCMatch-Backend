import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import type { Pool, PoolClient } from 'pg';
import { runner } from 'node-pg-migrate';
import sharp from 'sharp';
import { loadConfig } from '../../src/shared/config/env.js';
import { createPool } from '../../src/shared/db/pool.js';
import { ApiError } from '../../src/shared/errors/api-error.js';
import type { BrowserContext } from '../../src/shared/types/browser-context.js';
import type { EvidenceStorage } from '../../src/shared/storage/evidence.js';
import type { Credentials } from '../../src/modules/users/repository/sessions.js';
import type { SessionsService } from '../../src/modules/users/service/sessions.js';
import { createPasswordCrypto } from '../../src/modules/users/service/password.js';
import { TournamentsRepository } from '../../src/modules/tournaments/repository/tournaments.js';
import { TournamentsService } from '../../src/modules/tournaments/service/tournaments.js';
import { MatchesRepository } from '../../src/modules/matches/repository/matches.js';
import { MatchesService } from '../../src/modules/matches/service/matches.js';
import type { EvidenceRow } from '../../src/modules/matches/types.js';

const base = loadConfig();
let pool: Pool;
let png: Buffer;
let passwordHash: string;
const context: BrowserContext = {
  origin: 'http://localhost:4200',
  client: 'web',
  csrfFamily: randomUUID(),
};
const score = { homeScore: 3, awayScore: 1 };
const page = { page: 1, limit: 50 };
const image = () => ({ body: png, contentType: 'image/png' });

before(async () => {
  assert.ok(base.TEST_DATABASE_URL);
  const url = new URL(base.TEST_DATABASE_URL);
  // Deliberately refuse personal/default databases, even if .env was loaded by mistake.
  assert.ok(['127.0.0.1', 'localhost'].includes(url.hostname));
  assert.ok(url.pathname.endsWith('_test'));
  assert.ok(!['5550', '5433'].includes(url.port));
  assert.notEqual(url.pathname, new URL(base.DATABASE_URL).pathname);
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
  passwordHash = await (
    await createPasswordCrypto()
  ).hash('Fixture sintética Fase 5');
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
  if (pool) await pool.end();
});

async function fixture(label = 'Eliminatoria Fase 5') {
  const client = await pool.connect();
  await client.query('BEGIN');
  const tournamentIds: string[] = [];
  let sequence = 0;
  async function transaction<T>(
    work: (c: PoolClient) => Promise<T>,
  ): Promise<T> {
    const savepoint = `match_test_${++sequence}`;
    await client.query(`SAVEPOINT ${savepoint}`);
    try {
      const result = await work(client);
      await client.query(`RELEASE SAVEPOINT ${savepoint}`);
      return result;
    } catch (error) {
      await client.query(`ROLLBACK TO SAVEPOINT ${savepoint}`);
      await client.query(`RELEASE SAVEPOINT ${savepoint}`);
      throw error;
    }
  }
  // Only the transaction boundary changes. Every repository query/constraint/trigger runs in PG.
  class RollbackMatchesRepository extends MatchesRepository {
    // Persisted orphan reservations from older suites must not be consumed by fake storage.
    override async orphanUploads(c: PoolClient) {
      return (await super.orphanUploads(c)).filter((key) => objects.has(key));
    }
    // Fake storage must never mark objects from another real-storage suite deleted.
    override async garbage(c: PoolClient) {
      return (
        await c.query<EvidenceRow>(
          `SELECT e.* FROM fcmatch.evidence_files e JOIN fcmatch.match_reports r ON r.id=e.report_id JOIN fcmatch.matches m ON m.id=r.match_id JOIN fcmatch.tournaments t ON t.id=m.tournament_id WHERE e.deleted_at IS NULL AND t.status='finished' AND t.id=ANY($1::uuid[]) ORDER BY e.created_at,e.id LIMIT 100 FOR UPDATE OF e SKIP LOCKED`,
          [tournamentIds],
        )
      ).rows;
    }
    override async due(c: PoolClient) {
      return (
        await c.query<{ id: string }>(
          `SELECT m.id FROM fcmatch.matches m JOIN fcmatch.match_reports r ON r.match_id=m.id JOIN fcmatch.tournaments t ON t.id=m.tournament_id WHERE m.status='reported' AND t.status='in_progress' AND r.auto_confirm_at<=clock_timestamp() AND t.id=ANY($1::uuid[]) ORDER BY r.auto_confirm_at,m.id LIMIT 100`,
          [tournamentIds],
        )
      ).rows;
    }
    override transaction<T>(work: (c: PoolClient) => Promise<T>) {
      return transaction(work);
    }
  }
  const sessions = {
    async authorized<T>(
      access: string,
      _context: BrowserContext,
      work: (c: PoolClient, user: Credentials) => Promise<T>,
    ) {
      return transaction(async (c) => {
        const user = (
          await c.query<Credentials>(
            'SELECT * FROM fcmatch.users WHERE id=$1 AND email_verified_at IS NOT NULL',
            [access],
          )
        ).rows[0];
        assert.ok(user, 'Actor sintético debe existir en PostgreSQL');
        return work(c, user);
      });
    },
    async authorizedWithUsers<T>(
      access: string,
      ctx: BrowserContext,
      _targetUserIds: readonly string[],
      work: (c: PoolClient, user: Credentials) => Promise<T>,
    ) {
      return (this as unknown as SessionsService).authorized(access, ctx, work);
    },
    async assertActorNotRestricted(
      _client: PoolClient,
      _userId: string,
      _message?: string,
    ) {},
    async assertTargetNotRestricted(
      _client: PoolClient,
      _targetUserId: string,
      _message?: string,
    ) {},
  } as unknown as SessionsService;
  const objects = new Map<string, { body: Buffer; contentType: string }>();
  const signed: string[] = [];
  const storage: EvidenceStorage = {
    async upload(key, body, contentType) {
      assert.match(key, /^evidence\/[a-f0-9]{64}\.webp$/);
      assert.equal((await sharp(body).metadata()).format, 'webp');
      objects.set(key, { body: Buffer.from(body), contentType });
    },
    async signedUrl(key) {
      assert.ok(objects.has(key));
      signed.push(key);
      return {
        url: `https://evidence.invalid/${key}?signature=fixture`,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      };
    },
    async delete(key) {
      objects.delete(key);
    },
  };
  const repo = new RollbackMatchesRepository(pool);
  const tournaments = new TournamentsService(
    new TournamentsRepository(pool),
    sessions,
  );
  const matches = new MatchesService(repo, sessions, tournaments, storage);
  tournaments.configureCompetition(matches);
  async function user() {
    const id = randomUUID();
    const result = await client.query<{ id: string; public_id: string }>(
      `INSERT INTO fcmatch.users(id,email,username,password_hash,email_verified_at)
       VALUES($1,$2,$3,$4,clock_timestamp()) RETURNING id,public_id`,
      [
        id,
        `${id}@fcmatch.test`,
        `m_${id.replaceAll('-', '').slice(0, 24)}`,
        passwordHash,
      ],
    );
    return result.rows[0]!;
  }
  async function tournament(count = 8, ownerPlaying = false) {
    const owner = await user();
    const t = await tournaments.create(owner.id, context, {
      name: label,
      format: 'knockout',
      maxParticipants: count,
      startDate: '2099-01-01T00:00:00.000Z',
    });
    tournamentIds.push(t.id);
    assert.ok(t.inviteCode);
    const players = ownerPlaying ? [owner] : [];
    while (players.length < count) players.push(await user());
    const memberIds: string[] = [];
    for (const player of players) {
      const joined = await tournaments.join(player.id, context, t.id, {
        code: t.inviteCode,
      });
      assert.equal(joined.outcome, 'joined');
      assert.ok(joined.member);
      memberIds.push(joined.member.id);
    }
    await matches.seeding(owner.id, context, t.id, {
      mode: 'manual',
      memberIds,
    });
    return { ...t, inviteCode: t.inviteCode, owner, players, memberIds };
  }
  async function started(count = 8, ownerPlaying = false) {
    const t = await tournament(count, ownerPlaying);
    const result = await tournaments.start(t.owner.id, context, t.id);
    assert.equal(result.status, 'in_progress');
    return t;
  }
  async function pending(id: string) {
    const m = (await repo.matches(client, id)).find(
      (m) => m.status === 'pending',
    );
    assert.ok(m);
    return m;
  }
  return {
    client,
    transaction,
    repo,
    matches,
    tournaments,
    user,
    tournament,
    started,
    pending,
    objects,
    signed,
    storage,
    async persist() {
      // Explicit opt-in ONLY for the UUID-labelled concurrency dataset in the guarded _test DB.
      // Immutable confirmed results/audit remain synthetic test history; never personal datasets.
      await client.query('COMMIT');
      await client.query('BEGIN');
    },
    async close() {
      // Roll back ordinary fixtures; explicitly persisted concurrency history is retained.
      // Never DELETE/TRUNCATE immutable rows or disable their triggers.
      try {
        await client.query('ROLLBACK');
      } finally {
        client.release();
      }
    },
  };
}

function rejects(promise: Promise<unknown>, status: number, code?: string) {
  return assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.status, status);
    if (code) assert.equal(error.code, code);
    return true;
  });
}

test('siembra PG: nuevas altas no sustituyen silenciosamente un orden previamente elegido', async () => {
  const f = await fixture();
  try {
    const t = await f.tournament(9),
      last = t.players[8]!;
    await f.tournaments.remove(last.id, context, t.id, t.memberIds[8]!, {
      reason: 'withdrawn',
      confirm: true,
    });
    const newcomer = await f.user();
    await f.tournaments.join(newcomer.id, context, t.id, {
      code: t.inviteCode,
    });
    await rejects(f.tournaments.start(t.owner.id, context, t.id), 409);
    assert.equal((await f.repo.matches(f.client, t.id)).length, 0);
    await f.matches.seeding(t.owner.id, context, t.id, { mode: 'random' });
    assert.equal(
      (await f.tournaments.start(t.owner.id, context, t.id)).status,
      'in_progress',
    );
  } finally {
    await f.close();
  }
});

for (const format of ['league', 'groups', 'knockout'] as const)
  test(`A3 PG ${format}: acciones bloqueadas tienen código propio sin efectos ni prohibir lecturas`, async () => {
    const f = await fixture();
    try {
      const owner = await f.user();
      const t = await f.tournaments.create(owner.id, context, {
        name: 'Código bloqueado A3',
        format,
        maxParticipants: 8,
        advanceMode: format === 'knockout' ? null : 'rounds',
      });
      for (let n = 0; n < 8; n++)
        await f.tournaments.join((await f.user()).id, context, t.id, {
          code: t.inviteCode!,
        });
      await f.tournaments.start(owner.id, context, t.id);
      const blocked = (await f.repo.matches(f.client, t.id)).find(
        (m) => m.status === 'blocked',
      )!;
      assert.ok(blocked);
      const before = (
        await f.client.query(
          'SELECT count(*)::int AS n FROM fcmatch.notifications WHERE user_id IN (SELECT user_id FROM fcmatch.tournament_members WHERE tournament_id=$1)',
          [t.id],
        )
      ).rows[0].n;
      const actions = [
        () => f.matches.reportAccess(blocked.home_id, context, blocked.id),
        () =>
          f.matches.reportAccess(blocked.home_id, context, blocked.id, true),
        () =>
          f.matches.report(
            blocked.home_id,
            context,
            blocked.id,
            { homeScore: 1, awayScore: 0 },
            [],
          ),
        () =>
          f.matches.report(
            blocked.home_id,
            context,
            blocked.id,
            { homeScore: 1, awayScore: 0 },
            [],
            999,
          ),
        () => f.matches.confirm(blocked.away_id, context, blocked.id, 999),
        () =>
          f.matches.dispute(
            blocked.away_id,
            context,
            blocked.id,
            999,
            'Motivo',
          ),
        () =>
          f.matches.result(owner.id, context, blocked.id, {
            homeScore: 1,
            awayScore: 0,
          }),
        () =>
          f.matches.result(
            owner.id,
            context,
            blocked.id,
            { homeScore: 1, awayScore: 0 },
            true,
          ),
        () =>
          f.matches.delegation(owner.id, context, blocked.id, owner.public_id),
      ];
      for (const action of actions)
        await rejects(action(), 409, 'MATCH_BLOCKED');
      await rejects(
        f.matches.confirm(owner.id, context, blocked.id, 999),
        403,
        'FORBIDDEN',
      );
      const outsider = await f.user();
      await rejects(
        f.matches.reportAccess(outsider.id, context, blocked.id),
        403,
        'FORBIDDEN',
      );
      assert.equal(
        (await f.matches.detail(blocked.home_id, context, blocked.id)).status,
        'blocked',
      );
      await f.matches.audit(owner.id, context, blocked.id, {
        page: 1,
        limit: 20,
      });
      assert.equal(
        (await f.matches.evidence(blocked.home_id, context, blocked.id)).items
          .length,
        0,
      );
      assert.deepEqual(await f.repo.match(f.client, blocked.id), blocked);
      assert.equal(f.objects.size, 0);
      assert.equal(
        (
          await f.client.query(
            'SELECT count(*)::int AS n FROM fcmatch.notifications WHERE user_id IN (SELECT user_id FROM fcmatch.tournament_members WHERE tournament_id=$1)',
            [t.id],
          )
        ).rows[0].n,
        before,
      );
      assert.equal(
        (
          await f.client.query(
            'SELECT 1 FROM fcmatch.match_reports WHERE match_id=$1',
            [blocked.id],
          )
        ).rowCount,
        0,
      );
      assert.equal(
        (
          await f.client.query(
            'SELECT 1 FROM fcmatch.audit_log WHERE match_id=$1',
            [blocked.id],
          )
        ).rowCount,
        0,
      );
    } finally {
      await f.close();
    }
  });

test('A3 PG: versión obsoleta y confirmado conservan conflicto distinto de MATCH_BLOCKED', async () => {
  const f = await fixture();
  try {
    const t = await f.started(),
      m = await f.pending(t.id);
    await rejects(
      f.matches.confirm(m.away_id, context, m.id, 999),
      409,
      'MATCH_STATE_CONFLICT',
    );
    const report = await f.matches.report(
      m.home_id,
      context,
      m.id,
      { homeScore: 1, awayScore: 0 },
      [{ body: png, contentType: 'image/png' }],
    );
    await rejects(
      f.matches.confirm(m.away_id, context, m.id, report.version + 1),
      409,
      'MATCH_STATE_CONFLICT',
    );
    await rejects(
      f.matches.report(
        m.home_id,
        context,
        m.id,
        { homeScore: 2, awayScore: 0 },
        [],
        report.version + 1,
      ),
      409,
      'MATCH_STATE_CONFLICT',
    );
    await f.matches.confirm(m.away_id, context, m.id, report.version);
    await rejects(
      f.matches.dispute(
        m.away_id,
        context,
        m.id,
        report.version,
        'Fuera de estado',
      ),
      409,
      'MATCH_STATE_CONFLICT',
    );
    await rejects(
      f.matches.result(t.owner.id, context, m.id, {
        homeScore: 2,
        awayScore: 0,
      }),
      409,
      'MATCH_STATE_CONFLICT',
    );
    assert.equal((await f.repo.match(f.client, m.id))!.status, 'confirmed');
  } finally {
    await f.close();
  }
});

test('reporte PG: preflight distingue creación, autor de edición y partido bloqueado', async () => {
  const f = await fixture();
  try {
    const t = await f.started(),
      m = await f.pending(t.id);
    await f.matches.reportAccess(m.home_id, context, m.id);
    await rejects(f.matches.reportAccess(m.home_id, context, m.id, true), 409);
    await f.matches.report(
      m.home_id,
      context,
      m.id,
      { homeScore: 1, awayScore: 0 },
      [{ body: png, contentType: 'image/png' }],
    );
    await rejects(f.matches.reportAccess(m.away_id, context, m.id, true), 403);
    await rejects(f.matches.reportAccess(m.home_id, context, m.id), 409);
    await f.matches.reportAccess(m.home_id, context, m.id, true);
  } finally {
    await f.close();
  }
});

test('jobs PG: registra fallo, conserva metadatos y reintenta limpieza de forma idempotente', async () => {
  const f = await fixture();
  try {
    const t = await f.started(),
      m = await f.pending(t.id);
    await f.matches.report(
      m.home_id,
      context,
      m.id,
      { homeScore: 1, awayScore: 0 },
      [image()],
    );
    await f.client.query(
      `UPDATE fcmatch.tournaments SET status='finished' WHERE id=$1`,
      [t.id],
    );
    const before = (
      await f.client.query<{ id: string }>(
        'SELECT id FROM fcmatch.competition_job_runs',
      )
    ).rows.map((r) => r.id);
    const remove = f.storage.delete.bind(f.storage);
    f.storage.delete = async () => {
      throw new Error('Fallo transitorio sintético.');
    };
    await assert.rejects(f.matches.runJob('evidence_cleanup'));
    assert.equal((await f.repo.evidence(f.client, m.id)).length, 1);
    assert.equal(f.objects.size, 1);
    f.storage.delete = remove;
    assert.deepEqual(await f.matches.runJob('evidence_cleanup'), {
      deleted: 1,
    });
    assert.deepEqual(await f.matches.runJob('evidence_cleanup'), {
      deleted: 0,
    });
    assert.equal(f.objects.size, 0);
    const runs = await f.client.query<{
      succeeded: boolean;
      processed: number;
    }>(
      `SELECT succeeded,processed FROM fcmatch.competition_job_runs WHERE NOT(id=ANY($1::uuid[])) ORDER BY created_at,id`,
      [before],
    );
    assert.deepEqual(runs.rows, [
      { succeeded: false, processed: 0 },
      { succeeded: true, processed: 1 },
      { succeeded: true, processed: 0 },
    ]);
  } finally {
    await f.close();
  }
});

for (const count of [8, 9, 64]) {
  test(`eliminatoria PG: ${count} jugadores, byes mejores siembras, ida/vuelta hasta campeón`, async () => {
    const f = await fixture();
    try {
      const t = await f.started(count);
      const initial = await f.repo.ties(f.client, t.id);
      const size = 2 ** Math.ceil(Math.log2(count));
      assert.equal(initial.length, size - 1);
      const byes = initial.filter((tie) => tie.status === 'bye');
      assert.equal(byes.length, size - count);
      assert.deepEqual(
        new Set(byes.map((tie) => tie.winner_id)),
        new Set(t.players.slice(0, size - count).map((p) => p.id)),
      );
      for (const bye of byes)
        assert.equal(
          (await f.repo.matches(f.client, t.id)).filter(
            (m) => m.tie_id === bye.id,
          ).length,
          0,
        );
      await rejects(f.tournaments.start(t.owner.id, context, t.id), 409);
      for (let n = 0; n < 2 * (count - 1); n++) {
        const m = await f.pending(t.id);
        if (m.leg === 1) {
          const second = (await f.repo.matches(f.client, t.id)).find(
            (x) => x.tie_id === m.tie_id && x.leg === 2,
          )!;
          assert.equal(second.status, 'blocked');
          assert.equal(second.home_id, m.away_id);
          assert.equal(second.away_id, m.home_id);
          await rejects(
            f.matches.result(t.owner.id, context, second.id, score),
            409,
          );
        }
        if (count === 8 && n === 0)
          await f.matches.report(m.home_id, context, m.id, score, [image()]);
        // Home of the tie wins aggregate 3-1 + 0-0; never needs an extra game.
        await f.matches.result(
          t.owner.id,
          context,
          m.id,
          m.leg === 1 ? score : { homeScore: 0, awayScore: 0 },
        );
      }
      const games = await f.repo.matches(f.client, t.id);
      assert.equal(games.length, 2 * (count - 1));
      assert.ok(games.every((m) => m.status === 'confirmed'));
      const ties = await f.repo.ties(f.client, t.id);
      const final = ties.at(-1)!;
      assert.equal(
        games.filter((m) => m.tie_id === final.id).length,
        2,
        'Final también es ida/vuelta',
      );
      const bracket = await f.matches.bracket(t.owner.id, context, t.id);
      assert.ok(bracket.championPublicId);
      assert.ok(bracket.runnerUpPublicId);
      assert.notEqual(bracket.championPublicId, bracket.runnerUpPublicId);
      assert.equal(
        bracket.championPublicId,
        t.players.find((p) => p.id === final.winner_id)!.public_id,
      );
      assert.equal(
        (await f.tournaments.get(t.owner.id, context, t.id)).status,
        'finished',
      );
      await rejects(
        f.matches.result(t.owner.id, context, games[0]!.id, score),
        409,
      );
      if (count === 8) {
        const reported = (
          await f.client.query<{ match_id: string }>(
            'SELECT r.match_id FROM fcmatch.match_reports r JOIN fcmatch.matches m ON m.id=r.match_id WHERE m.tournament_id=$1',
            [t.id],
          )
        ).rows[0]!.match_id;
        assert.deepEqual(
          await f.matches.evidence(t.owner.id, context, reported),
          { items: [] },
        );
        const audit = await f.matches.audit(
          t.owner.id,
          context,
          reported,
          page,
        );
        assert.equal((await f.matches.cleanupEvidence()).deleted, 1);
        assert.equal(f.objects.size, 0);
        assert.equal((await f.matches.cleanupEvidence()).deleted, 0);
        assert.deepEqual(
          await f.matches.audit(t.owner.id, context, reported, page),
          audit,
        );
      }
    } finally {
      await f.close();
    }
  });
}

test('siembra PG: solo organizador, lista completa de member IDs, sin duplicados ni externos', async () => {
  const f = await fixture();
  try {
    const t = await f.tournament();
    const before = await f.repo.participants(f.client, t.id);
    for (const memberIds of [
      [],
      t.memberIds.slice(1),
      [...t.memberIds, randomUUID()],
      t.memberIds.map(() => t.memberIds[0]!),
      [randomUUID(), ...t.memberIds.slice(1)],
      t.players.map((p) => p.id),
    ])
      await rejects(
        f.matches.seeding(t.owner.id, context, t.id, {
          mode: 'manual',
          memberIds,
        }),
        422,
      );
    await rejects(
      f.matches.seeding(t.owner.id, context, t.id, { mode: 'manual' }),
      422,
    );
    await rejects(
      f.matches.seeding(t.owner.id, context, t.id, {
        mode: 'random',
        memberIds: t.memberIds,
      }),
      422,
    );
    await rejects(
      f.matches.seeding(t.players[0]!.id, context, t.id, { mode: 'random' }),
      403,
    );
    assert.deepEqual(await f.repo.participants(f.client, t.id), before);
    const reversed = [...t.memberIds].reverse();
    assert.deepEqual(
      (
        await f.matches.seeding(t.owner.id, context, t.id, {
          mode: 'manual',
          memberIds: reversed,
        })
      ).memberIds,
      reversed,
    );
    const random = await f.matches.seeding(t.owner.id, context, t.id, {
      mode: 'random',
    });
    assert.deepEqual(new Set(random.memberIds), new Set(t.memberIds));
    await f.tournaments.start(t.owner.id, context, t.id);
    await rejects(
      f.matches.seeding(t.owner.id, context, t.id, { mode: 'random' }),
      409,
    );
  } finally {
    await f.close();
  }
});

test('reportes PG: exactamente una imagen real, MIME y tamaño; edición reinicia 24 h y reemplaza evidencias', async () => {
  const f = await fixture();
  try {
    const t = await f.started();
    const m = await f.pending(t.id);
    for (const images of [[], [image(), image()], [image(), image(), image()]])
      await rejects(
        f.matches.report(m.home_id, context, m.id, score, images),
        422,
      );
    for (const bad of [
      { body: Buffer.from('not a PNG'), contentType: 'image/png' },
      { body: png, contentType: 'image/jpeg' },
    ])
      await rejects(
        f.matches.report(m.home_id, context, m.id, score, [bad]),
        415,
      );
    await rejects(
      f.matches.report(m.home_id, context, m.id, score, [
        { body: Buffer.alloc(5_242_881), contentType: 'image/png' },
      ]),
      413,
    );
    await rejects(
      f.matches.report(t.owner.id, context, m.id, score, [image()]),
      403,
    );
    assert.equal(f.objects.size, 0);
    const first = await f.matches.report(m.home_id, context, m.id, score, [
      image(),
    ]);
    assert.equal(first.version, 1);
    const oldKeys = [...f.objects.keys()];
    const firstDue = Date.parse(first.autoConfirmAt);
    // Compare against the same authoritative clock used to schedule confirmation.
    assert.equal(
      (
        await f.client.query<{ valid: boolean }>(
          `SELECT auto_confirm_at > clock_timestamp()+interval '86300 seconds' AND auto_confirm_at <= clock_timestamp()+interval '24 hours' AS valid FROM fcmatch.match_reports WHERE match_id=$1`,
          [m.id],
        )
      ).rows[0]!.valid,
      true,
    );
    await f.client.query(
      "UPDATE fcmatch.match_reports SET auto_confirm_at=clock_timestamp()+interval '1 hour' WHERE match_id=$1",
      [m.id],
    );
    await rejects(
      f.matches.report(m.away_id, context, m.id, score, [image()], 1),
      403,
    );
    const edited = await f.matches.report(
      m.home_id,
      context,
      m.id,
      { homeScore: 4, awayScore: 2 },
      [image()],
      1,
    );
    assert.equal(edited.version, 2);
    assert.ok(Date.parse(edited.autoConfirmAt) >= firstDue);
    assert.equal((await f.repo.evidence(f.client, m.id)).length, 1);
    assert.ok(
      (await f.repo.evidence(f.client, m.id)).every(
        (e) => !oldKeys.includes(e.object_key),
      ),
    );
    await rejects(f.matches.confirm(m.away_id, context, m.id, 1), 409);
    await rejects(
      f.matches.report(m.home_id, context, m.id, score, [image()], 1),
      409,
    );
    await rejects(f.matches.confirm(m.home_id, context, m.id, 2), 403);
    await f.matches.confirm(m.away_id, context, m.id, 2);
    const confirmed = (await f.repo.match(f.client, m.id))!;
    assert.equal(confirmed.home_score, 4);
    assert.equal(confirmed.away_score, 2);
    await rejects(f.matches.confirm(m.away_id, context, m.id, 2), 409);
    await rejects(
      f.matches.report(m.home_id, context, m.id, score, [image()], 2),
      409,
    );
    const audit = await f.matches.audit(t.owner.id, context, m.id, page);
    assert.deepEqual(
      audit.items.map((a) => a.action),
      ['reported', 'report_edited', 'confirmed'],
    );
    assert.ok(
      audit.items.every(
        (a) => a.actorPublicId && !Number.isNaN(Date.parse(a.createdAt)),
      ),
    );
    assert.equal(
      (
        await f.client.query(
          'SELECT count(*)::int AS n FROM fcmatch.match_reports WHERE match_id=$1',
          [m.id],
        )
      ).rows[0].n,
      1,
    );
    assert.equal(
      (
        await f.client.query(
          'SELECT count(*)::int AS n FROM fcmatch.evidence_uploads WHERE object_key=ANY($1::text[])',
          [[...f.objects.keys()]],
        )
      ).rows[0].n,
      0,
    );
  } finally {
    await f.close();
  }
});

test('edición PG: conserva tombstone leído y emite revisión distinta, única activa no leída', async () => {
  const f = await fixture();
  try {
    const t = await f.started();
    const m = await f.pending(t.id);
    await f.matches.report(m.home_id, context, m.id, score, [image()]);
    const notice = (
      await f.client.query<{ id: string; read_at: Date; event_key: string }>(
        `UPDATE fcmatch.notifications SET read_at=clock_timestamp()
        WHERE user_id=$1 AND type='result_reported' AND target->>'id'=$2 RETURNING id,read_at,event_key`,
        [m.away_id, m.id],
      )
    ).rows[0]!;
    assert.ok(notice);
    await f.matches.report(
      m.home_id,
      context,
      m.id,
      { homeScore: 5, awayScore: 1 },
      [image()],
      1,
    );
    const notices = (
      await f.client.query<{
        id: string;
        read_at: Date | null;
        deleted_at: Date | null;
        event_key: string;
      }>(
        `SELECT id,read_at,deleted_at,event_key FROM fcmatch.notifications
       WHERE user_id=$1 AND type='result_reported' AND target->>'id'=$2`,
        [m.away_id, m.id],
      )
    ).rows;
    assert.equal(
      notices.length,
      2,
      'Se conserva aviso anterior y nueva revisión',
    );
    const old = notices.find((n) => n.id === notice.id)!;
    assert.ok(old);
    assert.deepEqual(
      old.read_at,
      notice.read_at,
      'Marca de lectura anterior es inmutable',
    );
    assert.ok(old.deleted_at);
    assert.equal(old.event_key, notice.event_key);
    const active = notices.filter((n) => n.deleted_at === null);
    assert.equal(active.length, 1, 'Solo una revisión activa para el rival');
    assert.notEqual(active[0]!.id, notice.id);
    assert.notEqual(active[0]!.event_key, notice.event_key);
    assert.match(active[0]!.event_key, /^report:[0-9a-f-]+:v2$/);
    assert.equal(active[0]!.read_at, null, 'Nueva revisión llega no leída');
  } finally {
    await f.close();
  }
});

test('disputa PG: no auto-confirma; jugadores no resuelven, moderador ajeno fija resultado inmutable', async () => {
  const f = await fixture();
  try {
    const t = await f.started();
    const m = await f.pending(t.id);
    await f.matches.report(m.home_id, context, m.id, score, [image()]);
    await rejects(
      f.matches.dispute(m.home_id, context, m.id, 1, 'Propio'),
      403,
    );
    await rejects(f.matches.dispute(m.away_id, context, m.id, 1, '  '), 422);
    await f.client.query(
      "UPDATE fcmatch.match_reports SET auto_confirm_at=clock_timestamp()-interval '1 day' WHERE match_id=$1",
      [m.id],
    );
    await f.matches.dispute(m.away_id, context, m.id, 1, 'Marcador incorrecto');
    await f.matches.autoConfirm();
    assert.equal((await f.repo.match(f.client, m.id))!.status, 'disputed');
    await rejects(f.matches.confirm(m.away_id, context, m.id, 1), 409);
    await rejects(
      f.matches.report(m.home_id, context, m.id, score, [image()], 1),
      409,
    );
    await rejects(f.matches.result(m.home_id, context, m.id, score, true), 403);
    await rejects(f.matches.result(t.owner.id, context, m.id, score), 409);
    await rejects(
      f.matches.result(
        t.owner.id,
        context,
        m.id,
        { homeScore: -1, awayScore: 0 },
        true,
      ),
      422,
    );
    assert.equal(
      (await f.repo.dispute(f.client, m.id))!.resolved_at,
      null,
      'Resolución inválida revierte todas las escrituras',
    );
    await f.matches.result(
      t.owner.id,
      context,
      m.id,
      { homeScore: 0, awayScore: 2 },
      true,
    );
    assert.equal((await f.repo.match(f.client, m.id))!.away_score, 2);
    assert.ok((await f.repo.dispute(f.client, m.id))!.resolved_at);
    await rejects(
      f.matches.result(t.owner.id, context, m.id, score, true),
      409,
    );
    assert.deepEqual(
      (await f.matches.audit(t.owner.id, context, m.id, page)).items.map(
        (a) => a.action,
      ),
      ['reported', 'disputed', 'resolved'],
    );
  } finally {
    await f.close();
  }
});

test('delegación PG: exactamente dos moderadores jugadores; tercero limitado a una disputa y vigencia', async () => {
  const f = await fixture();
  try {
    const t = await f.started(8, true);
    const m = (await f.repo.matches(f.client, t.id)).find(
      (m) => m.status === 'pending' && m.home_id === t.owner.id,
    )!;
    assert.ok(m);
    const members = await f.repo.participants(f.client, t.id);
    const rival = members.find((p) => p.user_id === m.away_id)!;
    const third = await f.user();
    await f.matches.report(t.owner.id, context, m.id, score, [image()]);
    await rejects(f.matches.confirm(t.owner.id, context, m.id, 1), 403);
    await f.matches.dispute(m.away_id, context, m.id, 1, 'Revisar');
    await rejects(
      f.matches.delegation(t.owner.id, context, m.id, third.public_id),
      409,
    );
    await f.tournaments.collaborator(t.owner.id, context, t.id, rival.id, {
      enabled: true,
    });
    await rejects(
      f.matches.result(t.owner.id, context, m.id, score, true),
      403,
    );
    await rejects(f.matches.result(m.away_id, context, m.id, score, true), 403);
    await rejects(
      f.matches.delegation(m.away_id, context, m.id, third.public_id),
      403,
    );
    await rejects(
      f.matches.delegation(t.owner.id, context, m.id, t.owner.public_id),
      422,
    );
    const extra = members.find(
      (p) => p.is_participant && ![m.home_id, m.away_id].includes(p.user_id),
    )!;
    await f.tournaments.collaborator(t.owner.id, context, t.id, extra.id, {
      enabled: true,
    });
    await rejects(
      f.matches.delegation(t.owner.id, context, m.id, third.public_id),
      409,
    );
    await f.tournaments.collaborator(t.owner.id, context, t.id, extra.id, {
      enabled: false,
    });
    await f.matches.delegation(t.owner.id, context, m.id, third.public_id);
    assert.equal(
      (await f.matches.evidence(third.id, context, m.id)).items.length,
      1,
    );
    const unrelated = (await f.repo.matches(f.client, t.id)).find(
      (x) => x.status === 'pending' && x.id !== m.id,
    )!;
    await rejects(f.matches.evidence(third.id, context, unrelated.id), 403);
    await rejects(f.matches.audit(third.id, context, m.id, page), 403);
    await rejects(
      f.matches.result(third.id, context, unrelated.id, score),
      403,
    );
    await f.matches.result(third.id, context, m.id, score, true);
    assert.equal(await f.repo.delegated(f.client, m.id, third.id), false);
    await rejects(f.matches.evidence(third.id, context, m.id), 403);
    await rejects(f.matches.detail(third.id, context, m.id), 404);
  } finally {
    await f.close();
  }
});

test('auto-confirmación PG: solo reportes vencidos, conserva marcador, actor sistema e idempotencia', async () => {
  const f = await fixture();
  try {
    const t = await f.started();
    const pending = (await f.repo.matches(f.client, t.id)).filter(
      (m) => m.status === 'pending',
    );
    const due = pending[0]!,
      future = pending[1]!;
    for (const m of [due, future])
      await f.matches.report(m.home_id, context, m.id, score, [image()]);
    await f.matches.autoConfirm();
    assert.equal((await f.repo.match(f.client, due.id))!.status, 'reported');
    await f.client.query(
      "UPDATE fcmatch.match_reports SET auto_confirm_at=clock_timestamp()-interval '1 second' WHERE match_id=$1",
      [due.id],
    );
    assert.ok((await f.matches.autoConfirm()).confirmed >= 1);
    const confirmed = (await f.repo.match(f.client, due.id))!;
    assert.equal(confirmed.status, 'confirmed');
    assert.equal(confirmed.home_score, score.homeScore);
    assert.equal((await f.repo.match(f.client, future.id))!.status, 'reported');
    await f.matches.autoConfirm();
    assert.deepEqual(await f.repo.match(f.client, due.id), confirmed);
    const audit = (await f.matches.audit(t.owner.id, context, due.id, page))
      .items;
    assert.equal(audit.filter((a) => a.action === 'auto_confirmed').length, 1);
    assert.equal(
      audit.find((a) => a.action === 'auto_confirmed')!.actorPublicId,
      null,
    );
  } finally {
    await f.close();
  }
});

test('global PG: sin gol visitante; empate adicional se repite y no habilita siguiente cruce prematuramente', async () => {
  const f = await fixture();
  try {
    const t = await f.started();
    const m = await f.pending(t.id);
    const play = (id: string, homeScore: number, awayScore: number) =>
      f.matches.result(t.owner.id, context, id, { homeScore, awayScore });
    await play(m.id, 1, 0);
    const games = () =>
      f.repo
        .matches(f.client, t.id)
        .then((rows) =>
          rows
            .filter((x) => x.tie_id === m.tie_id)
            .sort((a, b) => a.leg - b.leg),
        );
    await play((await games())[1]!.id, 2, 1); // Aggregate 2-2; away goal must not decide it.
    assert.equal((await games())[2]!.status, 'pending');
    await play((await games())[2]!.id, 0, 0);
    assert.equal((await games())[3]!.status, 'pending');
    assert.equal(
      (await f.repo.ties(f.client, t.id)).find((tie) => tie.id === m.tie_id)!
        .status,
      'playing',
    );
    await play((await games())[3]!.id, 0, 1);
    const tie = (await f.repo.ties(f.client, t.id)).find(
      (tie) => tie.id === m.tie_id,
    )!;
    assert.equal(tie.status, 'resolved');
    assert.equal(tie.winner_id, m.away_id);
    assert.equal((await games()).length, 4);
  } finally {
    await f.close();
  }
});

test('retiro y cancelación PG: W.O. sin goles ficticios, conserva partidos confirmados y auditoría', async () => {
  const f = await fixture();
  try {
    const t = await f.started();
    const m = await f.pending(t.id);
    await f.matches.result(t.owner.id, context, m.id, score);
    const confirmed = await f.repo.match(f.client, m.id);
    const members = await f.repo.participants(f.client, t.id);
    await f.tournaments.remove(
      m.home_id,
      context,
      t.id,
      members.find((p) => p.user_id === m.home_id)!.id,
      { reason: 'withdrawn', confirm: true },
    );
    assert.deepEqual(await f.repo.match(f.client, m.id), confirmed);
    const second = (await f.repo.matches(f.client, t.id)).find(
      (x) => x.tie_id === m.tie_id && x.leg === 2,
    )!;
    assert.equal(second.status, 'wo');
    assert.equal(second.home_score, null);
    assert.equal(second.away_score, null);
    const tie = (await f.repo.ties(f.client, t.id)).find(
      (x) => x.id === m.tie_id,
    )!;
    assert.equal(tie.status, 'wo');
    assert.equal(tie.winner_id, m.away_id);
    await f.tournaments.cancel(t.owner.id, context, t.id, { confirm: true });
    assert.deepEqual(await f.repo.match(f.client, m.id), confirmed);
    assert.equal((await f.repo.match(f.client, second.id))!.status, 'wo');
    assert.ok(
      (await f.repo.matches(f.client, t.id)).every((x) =>
        ['confirmed', 'wo', 'cancelled'].includes(x.status),
      ),
    );
    assert.equal(
      (await f.tournaments.get(t.owner.id, context, t.id)).status,
      'cancelled',
    );
    assert.deepEqual(
      (await f.matches.audit(t.owner.id, context, m.id, page)).items.map(
        (a) => a.action,
      ),
      ['direct_result'],
    );
    await rejects(f.matches.result(t.owner.id, context, second.id, score), 409);
  } finally {
    await f.close();
  }
});

test('triggers PG: UPDATE/DELETE de confirmado y auditoría rechazados sin abortar fixture', async () => {
  const f = await fixture();
  try {
    const t = await f.started();
    const m = await f.pending(t.id);
    await f.matches.result(t.owner.id, context, m.id, score);
    const original = await f.repo.match(f.client, m.id);
    for (const sql of [
      'UPDATE fcmatch.matches SET home_score=99 WHERE id=$1',
      'UPDATE fcmatch.matches SET status=status WHERE id=$1',
      'DELETE FROM fcmatch.matches WHERE id=$1',
      "UPDATE fcmatch.audit_log SET action='tampered' WHERE match_id=$1",
      'DELETE FROM fcmatch.audit_log WHERE match_id=$1',
    ])
      await assert.rejects(
        f.transaction((c) => c.query(sql, [m.id])),
        { code: '23514' },
      );
    assert.deepEqual(await f.repo.match(f.client, m.id), original);
    assert.equal(
      (await f.matches.audit(t.owner.id, context, m.id, page)).items.length,
      1,
    );
  } finally {
    await f.close();
  }
});

test('privacidad PG: dos evidencias históricas siguen autorizadas y cancelado conserva', async () => {
  const f = await fixture();
  try {
    const t = await f.started();
    const outsider = await f.user();
    const m = await f.pending(t.id);
    const other = t.players.find(
      (p) => ![m.home_id, m.away_id].includes(p.id),
    )!;
    await f.matches.report(m.home_id, context, m.id, score, [image()]);
    // Fixture histórica explícita: no pasa por la nueva ruta de cargas.
    const report = (await f.repo.report(f.client, m.id))!;
    const legacyKey = `evidence/${randomBytes(32).toString('hex')}`;
    f.objects.set(legacyKey, image());
    await f.repo.addEvidence(
      f.client,
      report.id,
      legacyKey,
      'image/png',
      png.length,
    );
    assert.equal(
      ((await f.matches.spectator(t.inviteCode, page)) as { total: number })
        .total,
      0,
    );
    await rejects(f.matches.evidence(outsider.id, context, m.id), 403);
    await rejects(f.matches.evidence(other.id, context, m.id), 403);
    await rejects(f.matches.audit(other.id, context, m.id, page), 403);
    await rejects(f.matches.detail(outsider.id, context, m.id), 404);
    assert.equal(f.signed.length, 0, 'No firmar URL antes de autorizar');
    const detail = await f.matches.detail(other.id, context, m.id);
    assert.equal('report' in detail, false);
    assert.equal('dispute' in detail, false);
    for (const actor of [m.home_id, m.away_id, t.owner.id]) {
      const evidence = await f.matches.evidence(actor, context, m.id);
      assert.equal(evidence.items.length, 2);
      assert.ok(
        Date.parse(evidence.items[0]!.expiresAt) <= Date.now() + 60_000,
      );
      assert.equal('object_key' in evidence.items[0]!, false);
    }
    await f.matches.confirm(m.away_id, context, m.id, 1);
    const spectator = await f.matches.spectator(t.inviteCode, page);
    assert.equal((spectator as { total: number }).total, 1);
    const text = JSON.stringify(spectator);
    assert.doesNotMatch(
      text,
      /"(?:email|password_hash|report|dispute|evidence|object_key|inviteCode|reporterPublicId)"/,
    );
    for (const player of t.players)
      assert.ok(!text.includes(player.id), 'No exponer UUID privado de cuenta');
    await f.tournaments.cancel(t.owner.id, context, t.id, { confirm: true });
    assert.equal((await f.matches.cleanupEvidence()).deleted, 0);
    assert.equal(
      (await f.matches.evidence(m.home_id, context, m.id)).items.length,
      2,
    );
  } finally {
    await f.close();
  }
});

for (const ending of ['withdraw', 'cancel'] as const) {
  test(`delegación PG: tercero pierde acceso tras ${ending}`, async () => {
    const f = await fixture();
    try {
      const t = await f.started(8, true);
      const m = (await f.repo.matches(f.client, t.id)).find(
        (m) => m.status === 'pending' && m.home_id === t.owner.id,
      )!;
      assert.ok(m);
      const rival = (await f.repo.participants(f.client, t.id)).find(
        (p) => p.user_id === m.away_id,
      )!;
      await f.tournaments.collaborator(t.owner.id, context, t.id, rival.id, {
        enabled: true,
      });
      const third = await f.user();
      await f.matches.report(m.home_id, context, m.id, score, [image()]);
      await f.matches.dispute(m.away_id, context, m.id, 1, 'Revisión temporal');
      await f.matches.delegation(t.owner.id, context, m.id, third.public_id);
      assert.equal(
        (await f.matches.evidence(third.id, context, m.id)).items.length,
        1,
      );
      if (ending === 'withdraw') {
        await f.tournaments.remove(m.away_id, context, t.id, rival.id, {
          reason: 'withdrawn',
          confirm: true,
        });
        assert.equal((await f.repo.match(f.client, m.id))!.status, 'wo');
      } else {
        await f.tournaments.cancel(t.owner.id, context, t.id, {
          confirm: true,
        });
        assert.equal((await f.repo.match(f.client, m.id))!.status, 'cancelled');
      }
      assert.equal(await f.repo.delegated(f.client, m.id, third.id), false);
      const delegation = (
        await f.client.query<{ ended_at: Date | null }>(
          'SELECT d.ended_at FROM fcmatch.moderation_delegations d JOIN fcmatch.disputes s ON s.id=d.dispute_id WHERE s.match_id=$1',
          [m.id],
        )
      ).rows[0]!;
      assert.ok(delegation.ended_at);
      const signedBefore = f.signed.length;
      await rejects(f.matches.evidence(third.id, context, m.id), 403);
      await rejects(f.matches.detail(third.id, context, m.id), 404);
      await rejects(
        f.matches.result(third.id, context, m.id, score, true),
        ending === 'withdraw' ? 403 : 409,
      );
      assert.equal(
        f.signed.length,
        signedBefore,
        'No se firma tras revocar la delegación',
      );
      assert.equal(
        (await f.matches.evidence(t.owner.id, context, m.id)).items.length,
        1,
      );
    } finally {
      await f.close();
    }
  });
}

for (const ending of ['cancel', 'finish'] as const) {
  test(`evidencia PG: sustituidas se conservan en curso; retención hasta ${ending}`, async () => {
    const f = await fixture();
    try {
      const t = await f.started();
      const m = await f.pending(t.id);
      await f.matches.report(m.home_id, context, m.id, score, [image()]);
      const originalKey = [...f.objects.keys()][0]!;
      const legacyKey = `evidence/${randomBytes(32).toString('hex')}`;
      f.objects.set(legacyKey, image());
      const legacyReport = (await f.repo.report(f.client, m.id))!;
      await f.repo.addEvidence(
        f.client,
        legacyReport.id,
        legacyKey,
        'image/png',
        png.length,
      );
      await f.matches.report(m.home_id, context, m.id, score, [image()], 1);
      assert.equal(f.objects.size, 3);
      assert.equal((await f.repo.evidence(f.client, m.id)).length, 1);
      assert.equal((await f.matches.cleanupEvidence()).deleted, 0);
      assert.ok(f.objects.has(originalKey), 'Obsoleta no se elimina en curso');
      if (ending === 'cancel') {
        await f.tournaments.cancel(t.owner.id, context, t.id, {
          confirm: true,
        });
        assert.equal((await f.matches.cleanupEvidence()).deleted, 0);
        assert.equal(
          f.objects.size,
          3,
          'Cancelado conserva incluso imágenes sustituidas',
        );
      } else {
        await f.matches.result(t.owner.id, context, m.id, score);
        while (
          (await f.tournaments.get(t.owner.id, context, t.id)).status !==
          'finished'
        ) {
          const next = await f.pending(t.id);
          await f.matches.result(
            t.owner.id,
            context,
            next.id,
            next.leg === 1 ? score : { homeScore: 0, awayScore: 0 },
          );
        }
        const audit = await f.matches.audit(t.owner.id, context, m.id, page);
        assert.equal((await f.matches.cleanupEvidence()).deleted, 3);
        assert.equal(f.objects.size, 0);
        assert.equal((await f.matches.cleanupEvidence()).deleted, 0);
        assert.deepEqual(
          await f.matches.audit(t.owner.id, context, m.id, page),
          audit,
        );
      }
    } finally {
      await f.close();
    }
  });
}

test('concurrencia PG real: dos conexiones serializan start/report/confirm/resolve sin duplicados', async () => {
  const label = `Fase5 concurrency test-only ${randomUUID()}`;
  const f = await fixture(label);
  const clients = await Promise.all([pool.connect(), pool.connect()]);
  let gates: Array<(() => Promise<void>) | undefined> = [];
  const services = clients.map((client, index) => {
    const sessions = {
      async authorized<T>(
        access: string,
        _context: BrowserContext,
        work: (c: PoolClient, user: Credentials) => Promise<T>,
      ) {
        await client.query('BEGIN');
        try {
          await client.query("SET LOCAL lock_timeout='5s'");
          const gate = gates[index];
          gates[index] = undefined;
          if (gate) await gate();
          const user = (
            await client.query<Credentials>(
              'SELECT * FROM fcmatch.users WHERE id=$1',
              [access],
            )
          ).rows[0]!;
          assert.ok(user);
          const result = await work(client, user);
          await client.query('COMMIT');
          return result;
        } catch (error) {
          await client.query('ROLLBACK');
          throw error;
        }
      },
      async authorizedWithUsers<T>(
        access: string,
        ctx: BrowserContext,
        _targetUserIds: readonly string[],
        work: (c: PoolClient, user: Credentials) => Promise<T>,
      ) {
        return (this as unknown as SessionsService).authorized(
          access,
          ctx,
          work,
        );
      },
      async assertActorNotRestricted(
        _client: PoolClient,
        _userId: string,
        _message?: string,
      ) {},
      async assertTargetNotRestricted(
        _client: PoolClient,
        _targetUserId: string,
        _message?: string,
      ) {},
    } as unknown as SessionsService;
    const tournaments = new TournamentsService(
      new TournamentsRepository(pool),
      sessions,
    );
    const matches = new MatchesService(
      new MatchesRepository(pool),
      sessions,
      tournaments,
      f.storage,
    );
    tournaments.configureCompetition(matches);
    return { tournaments, matches };
  });
  async function race(
    work: (
      service: (typeof services)[number],
      index: number,
    ) => Promise<unknown>,
  ) {
    let arrive = 0;
    let release!: () => void;
    const ready = new Promise<void>((resolve) => {
      release = resolve;
    });
    const gate = async () => {
      if (++arrive === 2) release();
      await ready;
    };
    gates = [gate, gate];
    const results = await Promise.allSettled(services.map(work));
    assert.equal(
      arrive,
      2,
      'Ambas transacciones abiertas en conexiones distintas antes de la carrera',
    );
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    const rejected = results.find(
      (r) => r.status === 'rejected',
    ) as PromiseRejectedResult;
    assert.ok(rejected.reason instanceof ApiError);
    assert.equal(rejected.reason.status, 409);
    return results.findIndex((r) => r.status === 'fulfilled');
  }
  try {
    const backends = await Promise.all(
      clients.map((c) =>
        c.query<{ pid: number }>('SELECT pg_backend_pid() AS pid'),
      ),
    );
    assert.notEqual(backends[0]!.rows[0]!.pid, backends[1]!.rows[0]!.pid);
    const t = await f.tournament();
    // This one fixture is intentionally committed and retained in the isolated test database.
    // Its unique label/UUIDs identify synthetic history; no personal datasets or trigger bypass.
    await f.persist();
    await race((s) => s.tournaments.start(t.owner.id, context, t.id));
    assert.equal(
      (
        await f.client.query(
          'SELECT id FROM fcmatch.stages WHERE tournament_id=$1',
          [t.id],
        )
      ).rowCount,
      1,
    );
    assert.equal((await f.repo.ties(f.client, t.id)).length, 7);
    const m = await f.pending(t.id);
    const winner = await race((s, i) =>
      s.matches.report(i === 0 ? m.home_id : m.away_id, context, m.id, score, [
        image(),
      ]),
    );
    assert.equal(
      (
        await f.client.query(
          'SELECT id FROM fcmatch.match_reports WHERE match_id=$1',
          [m.id],
        )
      ).rowCount,
      1,
    );
    const rival = winner === 0 ? m.away_id : m.home_id;
    await race((s) => s.matches.confirm(rival, context, m.id, 1));
    const audits = await f.matches.audit(t.owner.id, context, m.id, page);
    assert.deepEqual(
      audits.items.map((a) => a.action),
      ['reported', 'confirmed'],
    );
    assert.equal(
      (await f.repo.matches(f.client, t.id)).filter(
        (x) => x.tie_id === m.tie_id && x.leg === 2,
      ).length,
      1,
    );
    const disputed = await f.pending(t.id);
    await f.matches.report(disputed.home_id, context, disputed.id, score, [
      image(),
    ]);
    await f.matches.dispute(
      disputed.away_id,
      context,
      disputed.id,
      1,
      'Carrera sintética de resolución',
    );
    await f.persist();
    await race((s) =>
      s.matches.result(t.owner.id, context, disputed.id, score, true),
    );
    assert.equal(
      (await f.repo.match(f.client, disputed.id))!.status,
      'confirmed',
    );
    assert.equal(
      (
        await f.matches.audit(t.owner.id, context, disputed.id, page)
      ).items.filter((a) => a.action === 'resolved').length,
      1,
    );
    await f.tournaments.cancel(t.owner.id, context, t.id, { confirm: true });
    await f.persist();
  } finally {
    for (const client of clients) {
      await client.query('ROLLBACK');
      client.release();
    }
    await f.close();
  }
});
