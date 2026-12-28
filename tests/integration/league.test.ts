import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import type { Pool, PoolClient } from 'pg';
import { runner } from 'node-pg-migrate';
import { loadConfig } from '../../src/shared/config/env.js';
import { createPool } from '../../src/shared/db/pool.js';
import { ApiError } from '../../src/shared/errors/api-error.js';
import type { BrowserContext } from '../../src/shared/types/browser-context.js';
import type { Credentials } from '../../src/modules/users/repository/sessions.js';
import type { SessionsService } from '../../src/modules/users/service/sessions.js';
import { createPasswordCrypto } from '../../src/modules/users/service/password.js';
import { TournamentsRepository } from '../../src/modules/tournaments/repository/tournaments.js';
import { TournamentsService } from '../../src/modules/tournaments/service/tournaments.js';
import { MatchesRepository } from '../../src/modules/matches/repository/matches.js';
import { MatchesService } from '../../src/modules/matches/service/matches.js';
import { rankLeague } from '../../src/modules/matches/service/league-engine.js';
import type { Score } from '../../src/modules/matches/types.js';

const config = loadConfig();
let pool: Pool;
let passwordHash: string;
const context: BrowserContext = {
  origin: 'http://localhost:4200',
  client: 'web',
  csrfFamily: randomUUID(),
};
const page = { page: 1, limit: 50 };
const win = { homeScore: 3, awayScore: 1 };
const draw = { homeScore: 0, awayScore: 0 };

before(async () => {
  assert.ok(config.TEST_DATABASE_URL);
  const url = new URL(config.TEST_DATABASE_URL);
  assert.ok(['localhost', '127.0.0.1'].includes(url.hostname));
  assert.ok(url.pathname.endsWith('_test'));
  assert.ok(!['5550', '5560', '5433'].includes(url.port));
  assert.notEqual(url.pathname, new URL(config.DATABASE_URL).pathname);
  // Up only, and exclusively the guarded _test URL. Never load a personal .env.
  await runner({
    databaseUrl: config.TEST_DATABASE_URL,
    dir: 'migrations',
    direction: 'up',
    migrationsTable: 'schema_migrations',
    advisoryLockMode: 'wait',
    singleTransaction: true,
    checkOrder: true,
    log: () => {},
  });
  pool = createPool(config.TEST_DATABASE_URL);
  passwordHash = await (
    await createPasswordCrypto()
  ).hash('Liga integración sintética');
});
after(async () => {
  if (pool) await pool.end();
});

function services(
  sessions: SessionsService,
  repo = new MatchesRepository(pool),
) {
  const tournaments = new TournamentsService(
    new TournamentsRepository(pool),
    sessions,
  );
  const matches = new MatchesService(repo, sessions, tournaments, null);
  tournaments.configureCompetition(matches);
  return { tournaments, matches };
}

async function fixture() {
  const client = await pool.connect();
  await client.query('BEGIN');
  let sequence = 0;
  async function transaction<T>(
    work: (c: PoolClient) => Promise<T>,
  ): Promise<T> {
    const name = `league_test_${++sequence}`;
    await client.query(`SAVEPOINT ${name}`);
    try {
      const result = await work(client);
      await client.query(`RELEASE SAVEPOINT ${name}`);
      return result;
    } catch (error) {
      await client.query(`ROLLBACK TO SAVEPOINT ${name}`);
      await client.query(`RELEASE SAVEPOINT ${name}`);
      throw error;
    }
  }
  class RollbackRepository extends MatchesRepository {
    override transaction<T>(work: (c: PoolClient) => Promise<T>) {
      return transaction(work);
    }
  }
  const sessions = {
    async authorized<T>(
      access: string,
      _ctx: BrowserContext,
      work: (c: PoolClient, user: Credentials) => Promise<T>,
    ) {
      return transaction(async (c) => {
        const user = (
          await c.query<Credentials>(
            'SELECT * FROM fcmatch.users WHERE id=$1 AND email_verified_at IS NOT NULL',
            [access],
          )
        ).rows[0];
        assert.ok(user, 'Actor sintético verificado existe en PG');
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
  const repo = new RollbackRepository(pool);
  const { tournaments, matches } = services(sessions, repo);
  async function user() {
    const id = randomUUID();
    return (
      await client.query<{ id: string; public_id: string }>(
        `INSERT INTO fcmatch.users(id,email,username,password_hash,email_verified_at)
       VALUES($1,$2,$3,$4,clock_timestamp()) RETURNING id,public_id`,
        [
          id,
          `${id}@fcmatch.test`,
          `l_${id.replaceAll('-', '').slice(0, 24)}`,
          passwordHash,
        ],
      )
    ).rows[0]!;
  }
  async function tournament(count = 8, mode: 'free' | 'rounds' = 'rounds') {
    const owner = await user();
    const t = await tournaments.create(owner.id, context, {
      name: `Liga test-only ${randomUUID()}`,
      format: 'league',
      maxParticipants: count,
      advanceMode: mode,
      startDate: '2099-01-01T00:00:00.000Z',
    });
    assert.ok(t.inviteCode);
    const players: Array<Awaited<ReturnType<typeof user>>> = [];
    const memberIds: string[] = [];
    for (let i = 0; i < count; i++) {
      const player = await user();
      players.push(player);
      const joined = await tournaments.join(player.id, context, t.id, {
        code: t.inviteCode,
      });
      assert.equal(joined.outcome, 'joined');
      assert.ok(joined.member);
      memberIds.push(joined.member.id);
    }
    return { ...t, owner, players, memberIds, mode };
  }
  async function started(count = 8, mode: 'free' | 'rounds' = 'rounds') {
    const t = await tournament(count, mode);
    assert.equal(
      (await tournaments.start(t.owner.id, context, t.id)).status,
      'in_progress',
    );
    return t;
  }
  return {
    client,
    transaction,
    repo,
    tournaments,
    matches,
    user,
    tournament,
    started,
    async persist() {
      // Only explicit UUID-labelled concurrency fixtures survive in the isolated _test DB.
      // Do not erase confirmed history or bypass immutable/audit triggers.
      await client.query('COMMIT');
      await client.query('BEGIN');
    },
    async close() {
      try {
        await client.query('ROLLBACK');
      } finally {
        client.release();
      }
    },
  };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
type Tournament = Awaited<ReturnType<Fixture['tournament']>>;

function rejects(promise: Promise<unknown>, status: number) {
  return assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.status, status);
    return true;
  });
}
async function regular(
  f: Fixture,
  t: Tournament,
  score: Score = draw,
  remaining = 0,
) {
  for (let guard = 0; guard < 200; guard++) {
    const games = (await f.repo.matches(f.client, t.id)).filter(
      (m) => m.stage_kind === 'regular',
    );
    const unresolved = games.filter(
      (m) => !['confirmed', 'cancelled'].includes(m.status),
    );
    if (unresolved.length <= remaining) return unresolved;
    const pending = unresolved.filter((m) => m.status === 'pending');
    assert.ok(
      pending.length,
      'Sin bloqueo permanente, incluso con descansos/retiros',
    );
    const earliest = Math.min(...unresolved.map((m) => m.round_number));
    for (const m of pending) {
      if (t.mode === 'rounds') assert.equal(m.round_number, earliest);
      else
        assert.ok(
          !unresolved.some(
            (p) =>
              p.round_number < m.round_number &&
              [m.home_id, m.away_id].some((id) =>
                [p.home_id, p.away_id].includes(id),
              ),
          ),
          'Ritmo libre respeta todos los anteriores de ambos jugadores',
        );
    }
    await f.matches.result(t.owner.id, context, pending[0]!.id, score);
  }
  assert.fail('La fase regular excede el calendario máximo de Liga20');
}
async function finish(f: Fixture, t: Tournament) {
  for (let guard = 0; guard < 40; guard++) {
    if (
      (await f.tournaments.get(t.owner.id, context, t.id)).status === 'finished'
    )
      return;
    const pending = (await f.repo.matches(f.client, t.id)).find(
      (m) => m.status === 'pending',
    );
    assert.ok(pending, 'Cuadro reducido debe avanzar sin partidos ficticios');
    await f.matches.result(
      t.owner.id,
      context,
      pending.id,
      pending.leg === 1 ? win : draw,
    );
  }
  assert.fail('El cuadro no finaliza');
}
async function assertTable(f: Fixture, t: Tournament) {
  const state = (await f.repo.league(f.client, t.id))!;
  const ids = (await f.repo.participants(f.client, t.id))
    .filter((p) => p.is_participant && p.status === 'active')
    .map((p) => p.user_id);
  const games = (await f.repo.matches(f.client, t.id)).filter(
    (m) => m.stage_kind === 'regular' && m.status === 'confirmed',
  );
  const expected = rankLeague(
    ids,
    games.map((m) => ({
      homeId: m.home_id,
      awayId: m.away_id,
      homeGoals: m.home_score!,
      awayGoals: m.away_score!,
    })),
    state.lot_order.filter((id) => ids.includes(id)),
  );
  const table = await f.matches.standings(t.owner.id, context, t.id);
  assert.deepEqual(
    table.rows,
    expected.map(({ userId, ...row }, i) => {
      const player = t.players.find((p) => p.id === userId)!;
      return {
        ...row,
        publicId: player.public_id,
        username: table.rows.find((r) => r.publicId === player.public_id)!
          .username,
        position: i + 1,
      };
    }),
  );
  return table;
}

for (const count of [8, 9, 12, 13, 20])
  for (const mode of ['free', 'rounds'] as const) {
    test(`Liga PG ${count}/${mode}: calendario completo, descansos, avance y campeón`, async () => {
      const f = await fixture();
      try {
        const t = await f.started(count, mode);
        const initial = await f.repo.matches(f.client, t.id);
        assert.equal(initial.length, (count * (count - 1)) / 2);
        assert.equal(
          new Set(initial.map((m) => [m.home_id, m.away_id].sort().join(':')))
            .size,
          initial.length,
        );
        assert.ok(
          initial.every(
            (m) =>
              m.stage_kind === 'regular' && m.tie_id === null && m.leg === 1,
          ),
        );
        assert.equal((await f.repo.ties(f.client, t.id)).length, 0);
        const schedule = await f.matches.schedule(t.owner.id, context, t.id);
        assert.equal(schedule.rounds.length, count % 2 ? count : count - 1);
        for (const round of schedule.rounds) {
          const playing = round.matches.flatMap((m) => [
            m.homePublicId,
            m.awayPublicId,
          ]);
          assert.equal(
            new Set([...playing, ...round.restingPublicIds]).size,
            count,
          );
          assert.equal(playing.length, 2 * Math.floor(count / 2));
          assert.equal(round.restingPublicIds.length, count % 2);
        }
        assert.deepEqual(
          new Set(schedule.rounds.flatMap((r) => r.restingPublicIds)),
          new Set(count % 2 ? t.players.map((p) => p.public_id) : []),
        );
        const blocked = initial.find((m) => m.status === 'blocked')!;
        await rejects(
          f.matches.result(t.owner.id, context, blocked.id, win),
          409,
        );
        await rejects(f.tournaments.start(t.owner.id, context, t.id), 409);
        await regular(f, t);
        const table = await assertTable(f, t);
        const slots = count <= 12 ? 4 : 8;
        assert.equal(table.qualificationSlots, slots);
        assert.equal(table.qualifiedPublicIds!.length, slots);
        assert.deepEqual(
          table.rows.map((r) => r.publicId),
          table.lottery!.orderPublicIds,
          'Todos empatan: orden persistido decide sin sorteo nuevo',
        );
        assert.ok(
          table.rows.every(
            (r) =>
              r.played === count - 1 &&
              r.points === count - 1 &&
              r.drawn === count - 1,
          ),
        );
        const ties = await f.repo.ties(f.client, t.id);
        assert.equal(ties.length, slots - 1);
        const publicId = (id: string | null) =>
          t.players.find((p) => p.id === id)?.public_id;
        assert.deepEqual(
          new Set(
            ties
              .filter((x) => x.number === 1)
              .map(
                (tie) => `${publicId(tie.home_id)}:${publicId(tie.away_id)}`,
              ),
          ),
          new Set(
            Array.from(
              { length: slots / 2 },
              (_, i) =>
                `${table.qualifiedPublicIds![i]}:${table.qualifiedPublicIds![slots - 1 - i]}`,
            ),
          ),
        );
        const listing = await f.matches.list(t.owner.id, context, t.id, {
          ...page,
          phase: 'regular',
        });
        assert.equal(listing.total, (count * (count - 1)) / 2);
        assert.ok(listing.items.every((m) => m.stage === 'regular'));
        const knockout = await f.matches.list(t.owner.id, context, t.id, {
          ...page,
          phase: 'knockout',
        });
        assert.ok(knockout.items.every((m) => m.stage === 'knockout'));
        assert.ok(knockout.total > 0);
        await finish(f, t);
        const bracket = await f.matches.bracket(t.owner.id, context, t.id);
        assert.ok(bracket.championPublicId);
        assert.ok(bracket.runnerUpPublicId);
        assert.notEqual(bracket.championPublicId, bracket.runnerUpPublicId);
        const final = ties.at(-1)!;
        const finalGames = (await f.repo.matches(f.client, t.id)).filter(
          (m) => m.tie_id === final.id,
        );
        assert.equal(finalGames.length, 2, 'También final ida/vuelta');
        assert.ok(finalGames.every((m) => m.status === 'confirmed'));
        assert.deepEqual(
          await f.matches.standings(t.owner.id, context, t.id),
          { ...table, completionReason: 'final_resolved' },
          'Resultados eliminatorios no alteran tabla regular congelada',
        );
      } finally {
        await f.close();
      }
    });
  }

for (const mode of ['free', 'rounds'] as const) {
  test(`Liga PG ${mode}: descanso no bloquea y avance respeta dependencia local/global`, async () => {
    const f = await fixture();
    try {
      const t = await f.started(9, mode);
      const rounds = await f.repo.regularRounds(f.client, t.id);
      const resting = rounds[0]!.resting_ids[0]!;
      const games = await f.repo.matches(f.client, t.id);
      const target = games.find(
        (m) => m.round_number === 2 && [m.home_id, m.away_id].includes(resting),
      )!;
      assert.ok(target);
      const predecessors = games.filter(
        (m) =>
          m.round_number === 1 &&
          [m.home_id, m.away_id].some((id) =>
            [target.home_id, target.away_id].includes(id),
          ),
      );
      assert.equal(
        predecessors.length,
        1,
        'Jugador descansado no tiene partido ficticio previo',
      );
      await f.matches.result(t.owner.id, context, predecessors[0]!.id, draw);
      assert.equal(
        (await f.repo.match(f.client, target.id))!.status,
        mode === 'free' ? 'pending' : 'blocked',
        'Ritmo libre avanza sin esperar partidos ajenos; jornadas debe esperarlos',
      );
      const unfinished = (await f.repo.matches(f.client, t.id)).filter(
        (m) => m.round_number === 1 && m.status !== 'confirmed',
      );
      assert.equal(unfinished.length, 3);
      for (const m of unfinished)
        await f.matches.result(t.owner.id, context, m.id, draw);
      assert.equal(
        (await f.repo.match(f.client, target.id))!.status,
        'pending',
      );
    } finally {
      await f.close();
    }
  });
}

test('Liga PG: victoria/empate/derrota, goles, permisos y sorteo reproducible/auditable e inmutable', async () => {
  const f = await fixture();
  try {
    const t = await f.tournament();
    await rejects(f.tournaments.start(t.players[0]!.id, context, t.id), 403);
    await f.tournaments.start(t.owner.id, context, t.id);
    const outsider = await f.user();
    await rejects(f.matches.standings(outsider.id, context, t.id), 404);
    await rejects(f.matches.schedule(outsider.id, context, t.id), 404);
    const state = (await f.repo.league(f.client, t.id))!;
    const hash = (id: string) =>
      createHash('sha256')
        .update(
          `${state.lot_seed}:${t.players.find((p) => p.id === id)!.public_id}`,
        )
        .digest('hex');
    assert.deepEqual(
      state.lot_order,
      t.players
        .map((p) => p.id)
        .sort((a, b) => hash(a).localeCompare(hash(b)) || a.localeCompare(b)),
    );
    const m = (await f.repo.matches(f.client, t.id)).find(
      (m) => m.status === 'pending',
    )!;
    await rejects(f.matches.result(m.home_id, context, m.id, win), 403);
    await f.matches.result(t.owner.id, context, m.id, win);
    const table = await assertTable(f, t);
    const home = table.rows.find(
      (r) =>
        r.publicId === t.players.find((p) => p.id === m.home_id)!.public_id,
    )!;
    const away = table.rows.find(
      (r) =>
        r.publicId === t.players.find((p) => p.id === m.away_id)!.public_id,
    )!;
    assert.deepEqual(
      [
        home.points,
        home.won,
        home.goalsFor,
        home.goalsAgainst,
        home.goalDifference,
      ],
      [3, 1, 3, 1, 2],
    );
    assert.deepEqual(
      [
        away.points,
        away.lost,
        away.goalsFor,
        away.goalsAgainst,
        away.goalDifference,
      ],
      [0, 1, 1, 3, -2],
    );
    const confirmed = await f.repo.match(f.client, m.id);
    await rejects(f.matches.result(t.owner.id, context, m.id, draw), 409);
    for (const sql of [
      'UPDATE fcmatch.matches SET home_score=99 WHERE id=$1',
      'DELETE FROM fcmatch.matches WHERE id=$1',
      "UPDATE fcmatch.audit_log SET action='tampered' WHERE match_id=$1",
      'DELETE FROM fcmatch.audit_log WHERE match_id=$1',
    ])
      await assert.rejects(
        f.transaction((c) => c.query(sql, [m.id])),
        { code: '23514' },
      );
    assert.deepEqual(await f.repo.match(f.client, m.id), confirmed);
    assert.deepEqual(
      (await f.matches.audit(t.owner.id, context, m.id, page)).items.map(
        (a) => a.action,
      ),
      ['direct_result'],
    );
    for (const sql of [
      "UPDATE fcmatch.league_state SET lot_seed=repeat('a',64) WHERE tournament_id=$1",
      'UPDATE fcmatch.league_state SET qualification_slots=8 WHERE tournament_id=$1',
      'DELETE FROM fcmatch.league_state WHERE tournament_id=$1',
      "UPDATE fcmatch.audit_log SET action='tampered' WHERE tournament_id=$1",
      'DELETE FROM fcmatch.audit_log WHERE tournament_id=$1',
    ])
      await assert.rejects(
        f.transaction((c) => c.query(sql, [t.id])),
        { code: '23514' },
      );
    const audit = (
      await f.client.query<{
        action: string;
        data: { seed: string; order: string[] };
      }>('SELECT action,data FROM fcmatch.audit_log WHERE tournament_id=$1', [
        t.id,
      ])
    ).rows;
    assert.equal(audit.length, 1);
    assert.equal(audit[0]!.action, 'league_lottery_committed');
    assert.equal(audit[0]!.data.seed, state.lot_seed);
    assert.deepEqual(audit[0]!.data.order, state.lot_order);
    await regular(f, t);
    await assert.rejects(
      f.transaction((c) =>
        c.query(
          'UPDATE fcmatch.league_state SET final_table=final_table WHERE tournament_id=$1',
          [t.id],
        ),
      ),
      { code: '23514' },
    );
  } finally {
    await f.close();
  }
});

for (const reason of ['withdrawn', 'disqualified'] as const)
  test(`Liga PG ${reason}: excluye tabla, preserva confirmados y oculta cancelados`, async () => {
    const f = await fixture();
    try {
      const t = await f.started(9, 'free');
      const m = (await f.repo.matches(f.client, t.id)).find(
        (m) => m.status === 'pending',
      )!;
      await f.matches.result(t.owner.id, context, m.id, win);
      const confirmed = await f.repo.match(f.client, m.id);
      const audit = await f.matches.audit(t.owner.id, context, m.id, page);
      const index = t.players.findIndex((p) => p.id === m.home_id);
      await f.tournaments.remove(
        reason === 'withdrawn' ? m.home_id : t.owner.id,
        context,
        t.id,
        t.memberIds[index]!,
        { reason, confirm: true },
      );
      assert.deepEqual(await f.repo.match(f.client, m.id), confirmed);
      assert.deepEqual(
        await f.matches.audit(t.owner.id, context, m.id, page),
        audit,
      );
      const table = await assertTable(f, t);
      assert.equal(table.rows.length, 8);
      assert.ok(
        table.rows.every((r) => r.played === 0 && r.points === 0),
        'Resultado contra retirado tampoco cuenta para rival',
      );
      assert.equal(table.qualificationSlots, 4);
      const cancelled = (await f.repo.matches(f.client, t.id)).filter(
        (x) => x.status === 'cancelled',
      );
      assert.equal(cancelled.length, 7);
      assert.ok(
        cancelled.every((x) => x.home_score === null && x.away_score === null),
      );
      const schedule = await f.matches.schedule(t.owner.id, context, t.id);
      const listed = await f.matches.list(t.owner.id, context, t.id, {
        ...page,
        phase: 'regular',
      });
      for (const x of cancelled) {
        assert.ok(
          !schedule.rounds.some((r) => r.matches.some((m) => m.id === x.id)),
        );
        assert.ok(!listed.items.some((m) => m.id === x.id));
      }
      await regular(f, t);
      assert.ok(
        !(
          await f.matches.standings(t.owner.id, context, t.id)
        ).qualifiedPublicIds!.includes(t.players[index]!.public_id),
      );
      await finish(f, t);
    } finally {
      await f.close();
    }
  });

test('Liga PG: retiro en eliminatorias conserva clasificación y confirmados, rival avanza por W.O. hasta campeón', async () => {
  const f = await fixture();
  try {
    const t = await f.started(8, 'rounds');
    await regular(f, t);
    const snapshot = await f.repo.league(f.client, t.id);
    const standings = await f.matches.standings(t.owner.id, context, t.id);
    const first = (await f.repo.matches(f.client, t.id)).find(
      (m) => m.stage_kind === 'knockout' && m.status === 'pending',
    )!;
    assert.ok(first);
    await f.matches.result(t.owner.id, context, first.id, win);
    const confirmed = (await f.repo.matches(f.client, t.id)).filter(
      (m) => m.status === 'confirmed',
    );
    const audit = await f.matches.audit(t.owner.id, context, first.id, page);
    const index = t.players.findIndex((p) => p.id === first.home_id);
    await f.tournaments.remove(
      first.home_id,
      context,
      t.id,
      t.memberIds[index]!,
      {
        reason: 'withdrawn',
        confirm: true,
      },
    );
    for (const m of confirmed)
      assert.deepEqual(await f.repo.match(f.client, m.id), m);
    assert.deepEqual(
      await f.matches.audit(t.owner.id, context, first.id, page),
      audit,
    );
    assert.deepEqual(await f.repo.league(f.client, t.id), snapshot);
    assert.deepEqual(
      await f.matches.standings(t.owner.id, context, t.id),
      standings,
    );
    const tie = (await f.repo.ties(f.client, t.id)).find(
      (x) => x.id === first.tie_id,
    )!;
    assert.equal(tie.status, 'wo');
    assert.equal(tie.winner_id, first.away_id);
    const second = (await f.repo.matches(f.client, t.id)).find(
      (m) => m.tie_id === first.tie_id && m.leg === 2,
    )!;
    assert.equal(second.status, 'wo');
    assert.deepEqual(
      [second.home_score, second.away_score, second.confirmed_at],
      [null, null, null],
    );
    await rejects(f.matches.result(t.owner.id, context, second.id, win), 409);
    assert.deepEqual(
      (await f.matches.audit(t.owner.id, context, second.id, page)).items.map(
        (a) => a.action,
      ),
      ['wo'],
    );
    // Complete only the other semifinal, then verify the rival really occupies the final.
    for (let guard = 0; guard < 2; guard++) {
      const other = (await f.repo.matches(f.client, t.id)).find(
        (m) =>
          m.stage_kind === 'knockout' &&
          m.round_number === 1 &&
          m.status === 'pending',
      );
      assert.ok(other);
      await f.matches.result(
        t.owner.id,
        context,
        other.id,
        other.leg === 1 ? win : draw,
      );
    }
    const final = (await f.repo.ties(f.client, t.id)).at(-1)!;
    assert.ok([final.home_id, final.away_id].includes(first.away_id));
    await finish(f, t);
    const bracket = await f.matches.bracket(t.owner.id, context, t.id);
    assert.ok(bracket.championPublicId);
    assert.notEqual(bracket.championPublicId, t.players[index]!.public_id);
    assert.equal(
      (await f.tournaments.get(t.owner.id, context, t.id)).status,
      'finished',
    );
    assert.deepEqual(await f.repo.league(f.client, t.id), snapshot);
    assert.deepEqual(
      (await f.matches.standings(t.owner.id, context, t.id)).rows,
      standings.rows,
    );
    for (const m of confirmed)
      assert.deepEqual(await f.repo.match(f.client, m.id), m);
  } finally {
    await f.close();
  }
});

for (const phase of ['regular', 'knockout'] as const) {
  test(`Liga PG cancelación en ${phase}: conserva confirmados y no habilita fases posteriores`, async () => {
    const f = await fixture();
    try {
      const t = await f.started(9, 'rounds');
      if (phase === 'knockout') await regular(f, t);
      const first = (await f.repo.matches(f.client, t.id)).find(
        (m) => m.stage_kind === phase && m.status === 'pending',
      )!;
      await f.matches.result(t.owner.id, context, first.id, win);
      const before = await f.repo.matches(f.client, t.id);
      const snapshot = await f.repo.league(f.client, t.id);
      const ties = await f.repo.ties(f.client, t.id);
      const audit = await f.matches.audit(t.owner.id, context, first.id, page);
      assert.ok(before.some((m) => m.status === 'pending'));
      assert.ok(before.some((m) => m.status === 'blocked'));
      await f.tournaments.cancel(t.owner.id, context, t.id, { confirm: true });
      assert.equal(
        (await f.tournaments.get(t.owner.id, context, t.id)).status,
        'cancelled',
      );
      const after = await f.repo.matches(f.client, t.id);
      assert.equal(after.length, before.length);
      for (const original of before) {
        const current = after.find((m) => m.id === original.id)!;
        if (original.status === 'confirmed')
          assert.deepEqual(current, original);
        else {
          assert.equal(current.status, 'cancelled');
          assert.deepEqual(
            [current.home_score, current.away_score, current.confirmed_at],
            [null, null, null],
          );
          await rejects(
            f.matches.result(t.owner.id, context, current.id, win),
            409,
          );
        }
      }
      await rejects(f.tournaments.start(t.owner.id, context, t.id), 409);
      assert.deepEqual(
        await f.matches.audit(t.owner.id, context, first.id, page),
        audit,
      );
      assert.deepEqual(await f.repo.league(f.client, t.id), snapshot);
      assert.deepEqual(await f.repo.ties(f.client, t.id), ties);
      assert.deepEqual(await f.repo.matches(f.client, t.id), after);
      const stages = (
        await f.client.query<{ kind: string }>(
          'SELECT kind FROM fcmatch.stages WHERE tournament_id=$1 ORDER BY kind',
          [t.id],
        )
      ).rows.map((r) => r.kind);
      assert.deepEqual(
        stages,
        phase === 'regular' ? ['regular'] : ['knockout', 'regular'],
      );
      assert.equal(
        (await f.matches.bracket(t.owner.id, context, t.id)).championPublicId,
        null,
      );
    } finally {
      await f.close();
    }
  });
}

for (const eligible of [5, 3, 2, 1, 0])
  test(`Liga PG reducida: ${eligible} elegibles de 13, conserva 8 plazas`, async () => {
    const f = await fixture();
    try {
      const t = await f.started(13, 'free');
      if (eligible === 0) {
        // Reach an otherwise instantaneous 1->finished transition atomically under parent lock.
        // Only synthetic membership is changed; all cancellation/qualification uses production code.
        await f.transaction(async (c) => {
          await c.query(
            'SELECT id FROM fcmatch.tournaments WHERE id=$1 FOR UPDATE',
            [t.id],
          );
          await c.query(
            "UPDATE fcmatch.tournament_members SET status='withdrawn' WHERE tournament_id=$1 AND is_participant",
            [t.id],
          );
          for (const player of t.players)
            await f.matches.withdraw(c, t.id, player.id, t.owner.id);
        });
      } else {
        for (let i = eligible; i < t.players.length; i++)
          await f.tournaments.remove(
            t.owner.id,
            context,
            t.id,
            t.memberIds[i]!,
            { reason: 'disqualified', confirm: true },
          );
        await regular(f, t);
      }
      const table = await f.matches.standings(t.owner.id, context, t.id);
      assert.equal(table.qualificationSlots, 8);
      assert.equal(table.qualifiedPublicIds!.length, eligible);
      const ties = await f.repo.ties(f.client, t.id);
      const games = (await f.repo.matches(f.client, t.id)).filter(
        (m) => m.stage_kind === 'knockout',
      );
      if (eligible < 2) {
        assert.equal(ties.length, 0);
        assert.equal(games.length, 0);
        const reason = eligible
          ? 'sole_eligible_player'
          : 'no_eligible_players';
        const persisted = (
          await f.client.query<{ completion_reason: string }>(
            'SELECT completion_reason FROM fcmatch.tournaments WHERE id=$1',
            [t.id],
          )
        ).rows[0]!;
        assert.equal(
          persisted.completion_reason,
          reason,
          'Motivo durable en PostgreSQL',
        );
        const completionAudit = (
          await f.client.query<{ data: { reason: string } }>(
            "SELECT data FROM fcmatch.audit_log WHERE tournament_id=$1 AND action='league_finished'",
            [t.id],
          )
        ).rows;
        assert.equal(completionAudit.length, 1);
        assert.equal(completionAudit[0]!.data.reason, reason);
        const bracket = await f.matches.bracket(t.owner.id, context, t.id);
        assert.equal(
          bracket.championPublicId,
          eligible ? t.players[0]!.public_id : null,
        );
        assert.equal(bracket.runnerUpPublicId, null);
        assert.equal(bracket.completionReason, reason);
        assert.equal(table.completionReason, reason);
        assert.equal(
          (await f.tournaments.get(t.owner.id, context, t.id)).status,
          'finished',
        );
      } else {
        assert.equal(ties.length, eligible === 2 ? 1 : 7);
        if (eligible === 3) {
          const byes = ties.filter((x) => x.status === 'bye');
          assert.equal(
            byes.length,
            4,
            'Tres pases iniciales y pase recursivo por rama vacía',
          );
          assert.equal(ties.filter((x) => x.status === 'empty').length, 1);
          assert.ok(
            ties.every((x) => x.status !== 'wo'),
            'Vacíos estructurales nunca son retiradas/W.O.',
          );
          assert.ok(byes.every((x) => !games.some((m) => m.tie_id === x.id)));
        } else if (eligible === 5) {
          const byes = ties.filter((x) => x.status === 'bye');
          assert.equal(byes.length, 3);
          assert.deepEqual(
            new Set(byes.map((x) => x.winner_id)),
            new Set(
              table
                .qualifiedPublicIds!.slice(0, 3)
                .map(
                  (publicId) =>
                    t.players.find((p) => p.public_id === publicId)!.id,
                ),
            ),
            'Los tres mejores clasificados reciben los pases directos',
          );
          assert.ok(byes.every((x) => !games.some((m) => m.tie_id === x.id)));
          assert.ok(ties.every((x) => x.status !== 'wo'));
        } else
          assert.equal(
            games.length,
            2,
            'Dos elegibles disputan directamente final',
          );
        await finish(f, t);
        assert.ok(
          (await f.matches.bracket(t.owner.id, context, t.id)).championPublicId,
        );
      }
    } finally {
      await f.close();
    }
  });

test('Liga PG concurrencia real: inicio, últimos resultados y retiro vs resultado serializados', async () => {
  const f = await fixture();
  const clients = await Promise.all([pool.connect(), pool.connect()]);
  let gates: Array<(() => Promise<void>) | undefined> = [];
  const concurrent = clients.map((client, index) =>
    services({
      async authorized<T>(
        access: string,
        _ctx: BrowserContext,
        work: (c: PoolClient, u: Credentials) => Promise<T>,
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
    } as unknown as SessionsService),
  );
  async function race(
    work: (s: (typeof concurrent)[number], i: number) => Promise<unknown>,
  ) {
    let arrived = 0;
    let release!: () => void;
    const ready = new Promise<void>((resolve) => {
      release = resolve;
    });
    const gate = async () => {
      if (++arrived === 2) release();
      await ready;
    };
    gates = [gate, gate];
    const result = await Promise.allSettled(concurrent.map(work));
    assert.equal(
      arrived,
      2,
      'Transacciones abiertas en conexiones distintas antes de competir',
    );
    for (const r of result)
      if (r.status === 'rejected') {
        assert.ok(r.reason instanceof ApiError);
        assert.equal(r.reason.status, 409);
      }
    return result;
  }
  try {
    const pids = await Promise.all(
      clients.map((c) =>
        c.query<{ pid: number }>('SELECT pg_backend_pid() AS pid'),
      ),
    );
    assert.notEqual(pids[0]!.rows[0]!.pid, pids[1]!.rows[0]!.pid);
    const t = await f.tournament(8, 'rounds');
    await f.persist();
    const started = await race((s) =>
      s.tournaments.start(t.owner.id, context, t.id),
    );
    assert.equal(started.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal((await f.repo.matches(f.client, t.id)).length, 28);
    assert.equal(
      (
        await f.client.query(
          'SELECT id FROM fcmatch.stages WHERE tournament_id=$1',
          [t.id],
        )
      ).rowCount,
      1,
    );
    const last = await regular(f, t, draw, 2);
    assert.equal(last.length, 2);
    assert.ok(last.every((m) => m.status === 'pending'));
    await f.persist();
    const classified = await race((s, i) =>
      s.matches.result(t.owner.id, context, last[i]!.id, draw),
    );
    assert.ok(
      classified.every((r) => r.status === 'fulfilled'),
      'Ambos últimos resultados distintos se conservan',
    );
    assert.equal(
      (
        await f.client.query(
          "SELECT id FROM fcmatch.stages WHERE tournament_id=$1 AND kind='knockout'",
          [t.id],
        )
      ).rowCount,
      1,
    );
    assert.equal((await f.repo.ties(f.client, t.id)).length, 3);
    assert.equal(
      (
        await f.client.query(
          "SELECT id FROM fcmatch.audit_log WHERE tournament_id=$1 AND action='league_qualified'",
          [t.id],
        )
      ).rowCount,
      1,
    );
    await finish(f, t);
    await f.persist();

    const withdrawal = await f.started(9, 'free');
    const m = (await f.repo.matches(f.client, withdrawal.id)).find(
      (m) => m.status === 'pending',
    )!;
    const index = withdrawal.players.findIndex((p) => p.id === m.home_id);
    await f.persist();
    const removed = await race((s, i) =>
      i === 0
        ? s.tournaments.remove(
            m.home_id,
            context,
            withdrawal.id,
            withdrawal.memberIds[index]!,
            { reason: 'withdrawn', confirm: true },
          )
        : s.matches.result(withdrawal.owner.id, context, m.id, win),
    );
    assert.equal(
      removed[0]!.status,
      'fulfilled',
      'Retiro debe confirmar incluso si resultado ganó la carrera',
    );
    const stored = (await f.repo.match(f.client, m.id))!;
    assert.ok(['confirmed', 'cancelled'].includes(stored.status));
    if (stored.status === 'confirmed')
      assert.deepEqual([stored.home_score, stored.away_score], [3, 1]);
    else assert.deepEqual([stored.home_score, stored.away_score], [null, null]);
    const table = await assertTable(f, withdrawal);
    assert.ok(table.rows.every((r) => r.points === 0 && r.played === 0));
    assert.equal(table.rows.length, 8);
    await regular(f, withdrawal);
    await finish(f, withdrawal);
    await f.persist();
  } finally {
    for (const c of clients) {
      await c.query('ROLLBACK');
      c.release();
    }
    await f.close();
  }
});
