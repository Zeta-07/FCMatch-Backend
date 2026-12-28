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
import { GroupsRepository } from '../../src/modules/matches/repository/groups.js';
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
const groupsRepo = new GroupsRepository();

before(async () => {
  assert.ok(config.TEST_DATABASE_URL);
  const url = new URL(config.TEST_DATABASE_URL);
  assert.ok(['localhost', '127.0.0.1'].includes(url.hostname));
  assert.ok(url.pathname.endsWith('_test'));
  assert.ok(!['5433', '5550', '5560'].includes(url.port));
  assert.notEqual(url.pathname, new URL(config.DATABASE_URL).pathname);
  // Up only, exclusively on the guarded isolated test database; no .env loading.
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
  ).hash('Grupos integración sintética');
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
    const name = `groups_test_${++sequence}`;
    await client.query(`SAVEPOINT ${name}`);
    try {
      const value = await work(client);
      await client.query(`RELEASE SAVEPOINT ${name}`);
      return value;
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
        assert.ok(user, 'Actor sintético verificado existe en PostgreSQL');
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
        `INSERT INTO fcmatch.users(id,email,username,password_hash,email_verified_at) VALUES($1,$2,$3,$4,clock_timestamp()) RETURNING id,public_id`,
        [
          id,
          `${id}@fcmatch.test`,
          `g_${id.replaceAll('-', '').slice(0, 24)}`,
          passwordHash,
        ],
      )
    ).rows[0]!;
  }
  async function tournament(
    count = 8,
    mode: 'free' | 'rounds' = 'rounds',
    capacity = count,
  ) {
    const owner = await user();
    const t = await tournaments.create(owner.id, context, {
      name: `Grupos test-only ${randomUUID()}`,
      format: 'groups',
      maxParticipants: capacity,
      advanceMode: mode,
      startDate: '2099-01-01T00:00:00.000Z',
    });
    assert.ok(t.inviteCode);
    const players: Array<Awaited<ReturnType<typeof user>>> = [];
    const memberIds: string[] = [];
    for (let i = 0; i < count; i++) {
      const player = await user();
      const joined = await tournaments.join(player.id, context, t.id, {
        code: t.inviteCode,
      });
      assert.equal(joined.outcome, 'joined');
      assert.ok(joined.member);
      players.push(player);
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
      // UUID-labelled race fixtures alone survive, only in the guarded _test DB.
      // Confirmed matches and immutable audit history are never deleted for cleanup.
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
type GroupView = Awaited<ReturnType<MatchesService['groups']>>;

function rejects(promise: Promise<unknown>, status: number) {
  return assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.status, status);
    return true;
  });
}
function manual(t: Tournament, sizes: number[]) {
  let offset = 0;
  return sizes.map((size) => {
    const memberIds = t.memberIds.slice(offset, offset + size);
    offset += size;
    return { memberIds };
  });
}
async function remove(f: Fixture, t: Tournament, publicId: string) {
  const index = t.players.findIndex((p) => p.public_id === publicId);
  assert.ok(index >= 0);
  return f.tournaments.remove(
    t.players[index]!.id,
    context,
    t.id,
    t.memberIds[index]!,
    { reason: 'withdrawn', confirm: true },
  );
}
async function regular(
  f: Fixture,
  t: Tournament,
  score:
    | Score
    | ((
        m: Awaited<ReturnType<MatchesRepository['matches']>>[number],
      ) => Score) = draw,
) {
  for (let guard = 0; guard < 100; guard++) {
    const games = (await f.repo.matches(f.client, t.id)).filter(
      (m) => m.stage_kind === 'regular',
    );
    const unresolved = games.filter(
      (m) => !['confirmed', 'cancelled'].includes(m.status),
    );
    if (!unresolved.length) return;
    const pending = unresolved.filter((m) => m.status === 'pending');
    assert.ok(pending.length, 'Descansos o retiros no bloquean el calendario');
    for (const m of pending) {
      if (t.mode === 'rounds')
        assert.equal(
          m.round_number,
          Math.min(...unresolved.map((x) => x.round_number)),
        );
      else
        assert.ok(
          !unresolved.some(
            (p) =>
              p.round_number < m.round_number &&
              [p.home_id, p.away_id].some((id) =>
                [m.home_id, m.away_id].includes(id),
              ),
          ),
          'Libre respeta dependencias de ambos jugadores',
        );
    }
    await f.matches.result(
      t.owner.id,
      context,
      pending[0]!.id,
      typeof score === 'function' ? score(pending[0]!) : score,
    );
  }
  assert.fail('Grupos32 excede sus 48 partidos regulares');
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
    assert.ok(
      pending,
      'Eliminatorias reducidas avanzan sin marcadores ficticios',
    );
    await f.matches.result(
      t.owner.id,
      context,
      pending.id,
      pending.leg === 1 ? win : draw,
    );
  }
  assert.fail('El cuadro de grupos no finaliza');
}
async function validate(f: Fixture, t: Tournament) {
  const view = await f.matches.groups(t.owner.id, context, t.id);
  return f.matches.validateGroupSeeding(t.owner.id, context, t.id, {
    version: view.version,
    confirm: true,
  });
}
// Reproduce a persisted pre-A4 waiting tournament, without a production opt-out.
// SQL fixture writes are isolated in this test transaction; live transitions use services.
async function legacyRegular(f: Fixture, t: Tournament) {
  for (const m of (await f.repo.matches(f.client, t.id)).filter(
    (m) => m.regular_round_id && !['confirmed', 'cancelled'].includes(m.status),
  ))
    await f.repo.confirm(f.client, m.id, draw);
  const state = (await groupsRepo.state(f.client, t.id))!;
  const groups = await groupsRepo.groups(f.client, t.id);
  const active = new Set(
    (await f.repo.participants(f.client, t.id))
      .filter((m) => m.status === 'active' && m.is_participant)
      .map((m) => m.user_id),
  );
  const games = (await f.repo.matches(f.client, t.id))
    .filter((m) => m.regular_round_id && m.status === 'confirmed')
    .map((m) => ({
      homeId: m.home_id,
      awayId: m.away_id,
      homeGoals: m.home_score!,
      awayGoals: m.away_score!,
    }));
  const tables = groups.map((g) => {
    const ids = g.user_ids.filter((id) => active.has(id));
    return {
      groupId: g.id,
      rows: rankLeague(
        ids,
        games,
        state.lot_order!.filter((id) => ids.includes(id)),
      ),
    };
  });
  const qualifiers = tables.flatMap((table) =>
    table.rows.slice(0, 2).map((r, index) => ({
      userId: r.userId,
      groupId: table.groupId,
      position: index + 1,
      played: r.played,
      points: r.points,
      goalDifference: r.goalDifference,
      goalsFor: r.goalsFor,
    })),
  );
  await groupsRepo.close(f.client, t.id, tables, qualifiers);
}

test('A4 PG recuperación: awaiting existente avanza con actor sistema y reintento sin duplicados', async () => {
  const f = await fixture();
  try {
    const t = await f.started(13, 'free');
    await legacyRegular(f, t);
    const frozen = (await groupsRepo.state(f.client, t.id))!;
    assert.equal(frozen.validated_at, null);
    await f.matches.recoverGroupTransitions();
    const state = (await groupsRepo.state(f.client, t.id))!;
    assert.ok(state.validated_at);
    assert.equal(state.validated_by, null);
    assert.equal(state.transition_mode, 'automatic');
    assert.deepEqual(state.qualifiers, frozen.qualifiers);
    assert.deepEqual(state.final_tables, frozen.final_tables);
    const before = await snapshot(f, t.id);
    await f.matches.recoverGroupTransitions();
    await validate(f, t);
    assert.deepEqual(await snapshot(f, t.id), before);
    const audit = (
      await f.client.query(
        "SELECT actor_id,data FROM fcmatch.audit_log WHERE tournament_id=$1 AND action='groups_knockout_started'",
        [t.id],
      )
    ).rows;
    assert.equal(audit.length, 1);
    assert.equal(audit[0].actor_id, null);
    assert.equal(audit[0].data.automatic, true);
    await assertPhaseNotifications(f, t, 2);
  } finally {
    await f.close();
  }
});

test('A4 PG recuperación no avanza fase incompleta ni torneo cancelado', async () => {
  const f = await fixture();
  try {
    const t = await f.started(8, 'free');
    await groupsRepo.close(f.client, t.id, [], []); // Synthetic inconsistent old snapshot, never produced by live flow.
    await f.matches.recoverGroupTransitions();
    assert.equal((await f.repo.ties(f.client, t.id)).length, 0);
    await f.tournaments.cancel(t.owner.id, context, t.id, { confirm: true });
    await f.matches.recoverGroupTransitions();
    assert.equal((await groupsRepo.state(f.client, t.id))!.validated_at, null);
    assert.equal((await f.repo.ties(f.client, t.id)).length, 0);
  } finally {
    await f.close();
  }
});

test('A4 PG último resultado y transición revierten juntos si falla después de notificar', async () => {
  const f = await fixture();
  try {
    const t = await f.started(8, 'free');
    for (let n = 0; n < 48; n++) {
      const games = (await f.repo.matches(f.client, t.id)).filter(
        (m) => m.regular_round_id && m.status !== 'confirmed',
      );
      if (games.length === 1) break;
      const m = games.find((m) => m.status === 'pending')!;
      await f.matches.result(t.owner.id, context, m.id, draw);
    }
    const last = (await f.repo.matches(f.client, t.id)).find(
      (m) => m.regular_round_id && m.status === 'pending',
    )!;
    const before = await snapshot(f, t.id);
    const auditCount = (
      await f.client.query(
        'SELECT count(*)::int AS n FROM fcmatch.audit_log WHERE tournament_id=$1 OR match_id IN (SELECT id FROM fcmatch.matches WHERE tournament_id=$1)',
        [t.id],
      )
    ).rows[0].n;
    const notifications = (
      await f.client.query(
        'SELECT count(*)::int AS n FROM fcmatch.notifications WHERE user_id IN (SELECT user_id FROM fcmatch.tournament_members WHERE tournament_id=$1)',
        [t.id],
      )
    ).rows[0].n;
    const original = f.repo.matches.bind(f.repo);
    let injected = false;
    f.repo.matches = async (c, id) => {
      if (
        (
          await c.query(
            "SELECT 1 FROM fcmatch.notifications WHERE type='phase_started' AND target->>'id'=$1 GROUP BY user_id HAVING count(*)>1",
            [id],
          )
        ).rowCount
      ) {
        injected = true;
        throw new Error('Fallo automático sintético');
      }
      return original(c, id);
    };
    try {
      await rejects(f.matches.result(t.owner.id, context, last.id, draw), 503);
    } finally {
      f.repo.matches = original;
    }
    assert.equal(injected, true);
    assert.deepEqual(await snapshot(f, t.id), before);
    assert.equal(
      (
        await f.client.query(
          'SELECT count(*)::int AS n FROM fcmatch.audit_log WHERE tournament_id=$1 OR match_id IN (SELECT id FROM fcmatch.matches WHERE tournament_id=$1)',
          [t.id],
        )
      ).rows[0].n,
      auditCount,
    );
    assert.equal(
      (
        await f.client.query(
          'SELECT count(*)::int AS n FROM fcmatch.notifications WHERE user_id IN (SELECT user_id FROM fcmatch.tournament_members WHERE tournament_id=$1)',
          [t.id],
        )
      ).rows[0].n,
      notifications,
    );
    await f.matches.result(t.owner.id, context, last.id, draw);
    assert.equal(
      (await f.matches.groups(t.owner.id, context, t.id)).status,
      'knockout',
    );
    await assertPhaseNotifications(f, t, 2);
  } finally {
    await f.close();
  }
});
async function assertTables(f: Fixture, t: Tournament) {
  const state = (await groupsRepo.state(f.client, t.id))!;
  const groups = await groupsRepo.groups(f.client, t.id);
  const active = new Set(
    (await f.repo.participants(f.client, t.id))
      .filter((p) => p.status === 'active' && p.is_participant)
      .map((p) => p.user_id),
  );
  const games = (await f.repo.matches(f.client, t.id)).filter(
    (m) => m.status === 'confirmed' && m.stage_kind === 'regular',
  );
  const view = await f.matches.groups(t.owner.id, context, t.id);
  for (const group of groups) {
    const ids = group.user_ids.filter((id) => active.has(id));
    const expected = rankLeague(
      ids,
      games
        .filter((m) => m.group_id === group.id)
        .map((m) => ({
          homeId: m.home_id,
          awayId: m.away_id,
          homeGoals: m.home_score!,
          awayGoals: m.away_score!,
        })),
      state.lot_order!.filter((id) => ids.includes(id)),
    );
    const rows = view.groups.find((g) => g.id === group.id)!.rows;
    assert.deepEqual(
      rows,
      expected.map(({ userId, ...row }, index) => ({
        ...row,
        publicId: t.players.find((p) => p.id === userId)!.public_id,
        username: rows.find(
          (r) =>
            r.publicId === t.players.find((p) => p.id === userId)!.public_id,
        )!.username,
        position: index + 1,
      })),
    );
  }
  return view;
}
function assertSeeding(view: GroupView) {
  assert.ok(view.seeding);
  const qualifiers = view.seeding.qualifiers;
  const lots = new Map(
    view.lottery!.orderPublicIds.map((id, index) => [id, index]),
  );
  const expected = [...qualifiers].sort((a, b) => {
    if (a.position !== b.position) return a.position - b.position;
    for (const metric of ['points', 'goalDifference', 'goalsFor'] as const) {
      const diff =
        BigInt(b.played ? b[metric] : 0) * BigInt(a.played || 1) -
        BigInt(a.played ? a[metric] : 0) * BigInt(b.played || 1);
      if (diff) return diff < 0n ? -1 : 1;
    }
    return lots.get(a.publicId)! - lots.get(b.publicId)!;
  });
  assert.deepEqual(
    qualifiers,
    expected,
    'Orden por puesto y cocientes exactos, nunca puntos brutos ni redondeados',
  );
  for (const group of view.groups)
    assert.deepEqual(
      new Set(
        qualifiers.filter((q) => q.groupId === group.id).map((q) => q.publicId),
      ),
      new Set(group.rows.slice(0, 2).map((r) => r.publicId)),
    );
  const paired = view.seeding.firstRound
    .flatMap((p) => [p.homePublicId, p.awayPublicId])
    .filter((x) => x !== null);
  assert.deepEqual(
    new Set(paired),
    new Set(qualifiers.filter((q) => q.eligible).map((q) => q.publicId)),
  );
  assert.equal(paired.length, new Set(paired).size);
  const contested = view.seeding.firstRound.filter(
    (p) => p.homePublicId && p.awayPublicId,
  );
  const pairRows = contested.map(
    (p) =>
      [
        qualifiers.find((q) => q.publicId === p.homePublicId)!,
        qualifiers.find((q) => q.publicId === p.awayPublicId)!,
      ] as const,
  );
  assert.equal(
    view.seeding.sameGroupPairs,
    pairRows.filter(([a, b]) => a.groupId === b.groupId).length,
  );
  assert.equal(
    view.seeding.samePositionPairs,
    pairRows.filter(([a, b]) => a.position === b.position).length,
  );
}

for (const count of [8, 9, 10, 12, 13, 24, 32])
  for (const mode of ['free', 'rounds'] as const) {
    test(`Grupos PG ${count}/${mode}: calendario, cierre, validación y campeón ida/vuelta`, async () => {
      const f = await fixture();
      try {
        const t = await f.started(count, mode);
        const initial = await f.matches.groups(t.owner.id, context, t.id);
        assert.equal(initial.status, 'regular');
        assert.equal(initial.groups.length, Math.ceil(count / 4));
        const sizes = initial.groups.map((g) => g.participantPublicIds.length);
        assert.ok(sizes.every((n) => n === 3 || n === 4));
        assert.ok(Math.max(...sizes) - Math.min(...sizes) <= 1);
        assert.deepEqual(
          new Set(initial.groups.flatMap((g) => g.participantPublicIds)),
          new Set(t.players.map((p) => p.public_id)),
        );
        const games = await f.repo.matches(f.client, t.id);
        assert.equal(
          games.length,
          sizes.reduce((sum, n) => sum + (n * (n - 1)) / 2, 0),
        );
        assert.equal(
          new Set(games.map((m) => [m.home_id, m.away_id].sort().join(':')))
            .size,
          games.length,
        );
        assert.ok(
          games.every(
            (m) =>
              m.stage_kind === 'regular' &&
              m.group_id &&
              m.tie_id === null &&
              m.leg === 1,
          ),
        );
        const schedule = await f.matches.schedule(t.owner.id, context, t.id);
        assert.equal(
          schedule.rounds.length,
          3,
          'Tres jornadas globales, no una fase por grupo',
        );
        for (const round of schedule.rounds) {
          const playing = round.matches.flatMap((m) => [
            m.homePublicId,
            m.awayPublicId,
          ]);
          assert.equal(playing.length + round.restingPublicIds.length, count);
          assert.equal(
            new Set([...playing, ...round.restingPublicIds]).size,
            count,
          );
          assert.equal(
            round.restingPublicIds.length,
            sizes.filter((n) => n === 3).length,
          );
        }
        for (const group of initial.groups) {
          const filtered = await f.matches.list(t.owner.id, context, t.id, {
            ...page,
            group: group.id,
            phase: 'regular',
          });
          assert.equal(
            filtered.total,
            (group.participantPublicIds.length *
              (group.participantPublicIds.length - 1)) /
              2,
          );
          assert.ok(
            filtered.items.every(
              (m) => m.groupId === group.id && m.stage === 'regular',
            ),
          );
          const rests = schedule.rounds
            .flatMap((r) => r.restingPublicIds)
            .filter((id) => group.participantPublicIds.includes(id));
          assert.deepEqual(
            new Set(rests),
            new Set(
              group.participantPublicIds.length === 3
                ? group.participantPublicIds
                : [],
            ),
          );
        }
        await rejects(
          f.matches.validateGroupSeeding(t.owner.id, context, t.id, {
            version: initial.version,
            confirm: true,
          }),
          409,
        );
        await regular(f, t);
        const frozen = await assertTables(f, t);
        assert.equal(frozen.status, 'knockout');
        assert.ok(frozen.closedAt);
        assert.ok(frozen.validatedAt);
        assert.equal(
          (await f.repo.ties(f.client, t.id)).length,
          frozen.bracketSlots! - 1,
        );
        assert.ok(
          (await f.repo.matches(f.client, t.id)).some(
            (m) => m.stage_kind === 'knockout',
          ),
        );
        assert.equal(frozen.qualificationSlots, 2 * Math.ceil(count / 4));
        assert.equal(
          frozen.bracketSlots,
          2 ** Math.ceil(Math.log2(frozen.qualificationSlots!)),
        );
        assertSeeding(frozen);
        for (const group of frozen.groups) {
          assert.ok(
            group.rows.every(
              (r) =>
                r.played === group.rows.length - 1 &&
                r.points === r.played &&
                r.drawn === r.played,
            ),
          );
          assert.deepEqual(
            group.rows.map((r) => r.publicId),
            frozen.lottery!.orderPublicIds.filter((id) =>
              group.participantPublicIds.includes(id),
            ),
          );
        }
        assert.equal(frozen.seeding!.sameGroupPairs, 0);
        await f.matches.validateGroupSeeding(t.owner.id, context, t.id, {
          version: initial.version,
          confirm: true,
        });
        const validated = await validate(f, t);
        assert.equal(validated.status, 'knockout');
        assert.equal(validated.version, frozen.version);
        assert.deepEqual(validated.seeding, frozen.seeding);
        await f.matches.validateGroupSeeding(t.owner.id, context, t.id, {
          version: validated.version,
          confirm: true,
        });
        const ties = await f.repo.ties(f.client, t.id);
        assert.equal(ties.length, frozen.bracketSlots! - 1);
        assert.equal(
          ties.filter((x) => x.status === 'bye').length,
          frozen.bracketSlots! - frozen.qualificationSlots!,
        );
        const firstRound = ties.filter((x) => x.number === 1);
        const publicId = (id: string | null) =>
          t.players.find((p) => p.id === id)?.public_id ?? null;
        assert.deepEqual(
          firstRound.map((x) => ({
            homePublicId: publicId(x.home_id),
            awayPublicId: publicId(x.away_id),
          })),
          frozen.seeding!.firstRound,
        );
        await finish(f, t);
        const finalView = await f.matches.groups(t.owner.id, context, t.id);
        assert.deepEqual(
          finalView.groups,
          frozen.groups,
          'Tabla congelada no incluye eliminatorias',
        );
        const bracket = await f.matches.bracket(t.owner.id, context, t.id);
        assert.ok(bracket.championPublicId);
        assert.ok(bracket.runnerUpPublicId);
        assert.notEqual(bracket.championPublicId, bracket.runnerUpPublicId);
        const finalGames = (await f.repo.matches(f.client, t.id)).filter(
          (m) => m.tie_id === ties.at(-1)!.id,
        );
        assert.equal(finalGames.length, 2);
        assert.ok(finalGames.every((m) => m.status === 'confirmed'));
      } finally {
        await f.close();
      }
    });
  }

test('Grupos PG: manual inicial, tuplas inválidas, versiones y permisos sin escrituras parciales', async () => {
  const f = await fixture();
  try {
    const t = await f.tournament(12);
    const unprepared = await f.matches.groups(t.owner.id, context, t.id);
    assert.equal(unprepared.version, 0);
    assert.equal(unprepared.status, 'unprepared');
    const outsider = await f.user();
    await rejects(f.matches.groups(outsider.id, context, t.id), 404);
    await rejects(
      f.matches.drawGroups(t.players[0]!.id, context, t.id, 0),
      403,
    );
    await rejects(
      f.matches.editGroups(t.players[0]!.id, context, t.id, {
        version: 0,
        groups: manual(t, [4, 4, 4]),
      }),
      403,
    );
    await rejects(
      f.matches.validateGroupSeeding(t.players[0]!.id, context, t.id, {
        version: 0,
        confirm: true,
      }),
      403,
    );
    const duplicate = manual(t, [4, 4, 4]);
    duplicate[1]!.memberIds[0] = duplicate[0]!.memberIds[0]!;
    const foreign = manual(t, [4, 4, 4]);
    foreign[0]!.memberIds[0] = randomUUID();
    for (const groups of [
      manual(t, [3, 3, 3, 3]),
      manual(t, [5, 4, 3]),
      manual(t, [4, 4, 3]),
      duplicate,
      foreign,
    ]) {
      await rejects(
        f.matches.editGroups(t.owner.id, context, t.id, { version: 0, groups }),
        422,
      );
      assert.deepEqual(
        await f.matches.groups(t.owner.id, context, t.id),
        unprepared,
      );
    }
    const prepared = await f.matches.editGroups(t.owner.id, context, t.id, {
      version: 0,
      groups: manual(t, [4, 4, 4]),
    });
    assert.equal(prepared.version, 1);
    assert.deepEqual(
      prepared.groups.map((g) => g.participantPublicIds),
      [t.players.slice(0, 4), t.players.slice(4, 8), t.players.slice(8)].map(
        (g) => g.map((p) => p.public_id),
      ),
    );
    await rejects(f.matches.drawGroups(t.owner.id, context, t.id, 0), 409);
    await rejects(
      f.matches.editGroups(t.owner.id, context, t.id, {
        version: 0,
        groups: manual(t, [4, 4, 4]),
      }),
      409,
    );
    assert.deepEqual(
      await f.matches.groups(t.owner.id, context, t.id),
      prepared,
    );
    const drawn = await f.matches.drawGroups(
      t.owner.id,
      context,
      t.id,
      prepared.version,
    );
    assert.equal(drawn.version, 2);
    await f.tournaments.start(t.owner.id, context, t.id);
    await rejects(f.matches.drawGroups(t.owner.id, context, t.id, 3), 409);
    await rejects(
      f.matches.editGroups(t.owner.id, context, t.id, {
        version: 3,
        groups: manual(t, [4, 4, 4]),
      }),
      409,
    );
    await regular(f, t);
    await rejects(
      f.matches.validateGroupSeeding(t.players[0]!.id, context, t.id, {
        version: (await f.matches.groups(t.owner.id, context, t.id)).version,
        confirm: true,
      }),
      403,
    );
  } finally {
    await f.close();
  }
});

for (const change of ['join', 'withdraw'] as const)
  test(`Grupos PG draft obsoleto por ${change}: inicio 409 y redistribución explícita`, async () => {
    const f = await fixture();
    try {
      const t = await f.tournament(9, 'free', 10);
      const prepared = await f.matches.drawGroups(t.owner.id, context, t.id, 0);
      if (change === 'join') {
        const extra = await f.user();
        await f.tournaments.join(extra.id, context, t.id, {
          code: t.inviteCode!,
        });
      } else await remove(f, t, t.players[0]!.public_id);
      assert.equal(
        (await f.matches.groups(t.owner.id, context, t.id)).needsRedistribution,
        true,
      );
      await rejects(f.tournaments.start(t.owner.id, context, t.id), 409);
      assert.equal((await f.repo.matches(f.client, t.id)).length, 0);
      assert.equal(
        (
          await f.client.query(
            'SELECT id FROM fcmatch.stages WHERE tournament_id=$1',
            [t.id],
          )
        ).rowCount,
        0,
      );
      const current = await f.matches.groups(t.owner.id, context, t.id);
      assert.equal(current.version, prepared.version);
      const updated = await f.matches.drawGroups(
        t.owner.id,
        context,
        t.id,
        current.version,
      );
      assert.equal(updated.needsRedistribution, false);
      await f.tournaments.start(t.owner.id, context, t.id);
    } finally {
      await f.close();
    }
  });

for (const mode of ['free', 'rounds'] as const)
  test(`Grupos PG ${mode}: descanso y dependencia entre grupos local/global`, async () => {
    const f = await fixture();
    try {
      const t = await f.started(10, mode);
      const rounds = await f.repo.regularRounds(f.client, t.id);
      const resting = rounds[0]!.resting_ids[0]!;
      const games = await f.repo.matches(f.client, t.id);
      const target = games.find(
        (m) => m.round_number === 2 && [m.home_id, m.away_id].includes(resting),
      )!;
      assert.ok(target);
      const predecessor = games.filter(
        (m) =>
          m.round_number === 1 &&
          [m.home_id, m.away_id].some((id) =>
            [target.home_id, target.away_id].includes(id),
          ),
      );
      assert.equal(predecessor.length, 1);
      await f.matches.result(t.owner.id, context, predecessor[0]!.id, draw);
      assert.equal(
        (await f.repo.match(f.client, target.id))!.status,
        mode === 'free' ? 'pending' : 'blocked',
      );
      const otherGroups = games.filter(
        (m) => m.round_number === 1 && m.group_id !== target.group_id,
      );
      assert.ok(otherGroups.length);
      for (const m of otherGroups)
        await f.matches.result(t.owner.id, context, m.id, draw);
      assert.equal(
        (await f.repo.match(f.client, target.id))!.status,
        'pending',
      );
    } finally {
      await f.close();
    }
  });

test('Grupos PG: clasificación interna raw, siembra normalizada 3vs4 y cocientes exactos', async () => {
  const f = await fixture();
  try {
    const t = await f.tournament(10, 'free');
    await f.matches.editGroups(t.owner.id, context, t.id, {
      version: 0,
      groups: manual(t, [4, 3, 3]),
    });
    await f.tournaments.start(t.owner.id, context, t.id);
    // Four-player champion earns 7/3 points; three-player champion earns 6/2.
    // Raw points must rank within a group, but cannot rank across groups.
    await regular(f, t, (m) => {
      const h = t.players.findIndex((p) => p.id === m.home_id);
      const a = t.players.findIndex((p) => p.id === m.away_id);
      if ([h, a].includes(0)) {
        const other = h === 0 ? a : h;
        if (other === 3) return draw;
        return { homeScore: h === 0 ? 2 : 0, awayScore: a === 0 ? 2 : 0 };
      }
      if ([h, a].includes(4))
        return { homeScore: h === 4 ? 1 : 0, awayScore: a === 4 ? 1 : 0 };
      return draw;
    });
    const view = await assertTables(f, t);
    assertSeeding(view);
    const qualifiers = view.seeding!.qualifiers;
    const large = qualifiers.find(
      (q) => q.publicId === t.players[0]!.public_id,
    )!;
    const small = qualifiers.find(
      (q) => q.publicId === t.players[4]!.public_id,
    )!;
    assert.deepEqual(
      [large.points, large.played, small.points, small.played],
      [7, 3, 6, 2],
    );
    assert.ok(qualifiers.indexOf(small) < qualifiers.indexOf(large));
    assert.ok(
      qualifiers.slice(0, 3).every((q) => q.position === 1),
      'Puesto precede a cualquier cociente',
    );
    await validate(f, t);
    await finish(f, t);
  } finally {
    await f.close();
  }
});

test('Grupos PG: sorteo SHA256, auditoría, membresía y snapshot congelados por PostgreSQL', async () => {
  const f = await fixture();
  try {
    const t = await f.started();
    const state = (await groupsRepo.state(f.client, t.id))!;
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
    const audit = (
      await f.client.query<{
        data: { seed: string; order: string[]; slots: number };
      }>(
        "SELECT data FROM fcmatch.audit_log WHERE tournament_id=$1 AND action='groups_lottery_committed'",
        [t.id],
      )
    ).rows;
    assert.equal(audit.length, 1);
    assert.equal(audit[0]!.data.seed, state.lot_seed);
    assert.deepEqual(audit[0]!.data.order, state.lot_order);
    assert.equal(audit[0]!.data.slots, 4);
    const m = (await f.repo.matches(f.client, t.id)).find(
      (m) => m.status === 'pending',
    )!;
    await f.matches.result(t.owner.id, context, m.id, win);
    const confirmed = await f.repo.match(f.client, m.id);
    await rejects(f.matches.result(t.owner.id, context, m.id, draw), 409);
    for (const sql of [
      'UPDATE fcmatch.matches SET home_score=99 WHERE id=$1',
      'DELETE FROM fcmatch.matches WHERE id=$1',
      'UPDATE fcmatch.matches SET group_id=NULL WHERE id=$1',
      "UPDATE fcmatch.audit_log SET action='tampered' WHERE match_id=$1",
      'DELETE FROM fcmatch.audit_log WHERE match_id=$1',
    ])
      await assert.rejects(
        f.transaction((c) => c.query(sql, [m.id])),
        { code: '23514' },
      );
    assert.deepEqual(await f.repo.match(f.client, m.id), confirmed);
    const resultAudit = await f.matches.audit(t.owner.id, context, m.id, page);
    assert.deepEqual(
      resultAudit.items.map((a) => a.action),
      ['direct_result'],
    );
    for (const sql of [
      'UPDATE fcmatch.group_members SET position=position WHERE tournament_id=$1',
      'DELETE FROM fcmatch.group_members WHERE tournament_id=$1',
      'UPDATE fcmatch.groups SET number=number WHERE tournament_id=$1',
      'DELETE FROM fcmatch.groups WHERE tournament_id=$1',
      "UPDATE fcmatch.group_state SET version=version+1,lot_seed=repeat('a',64) WHERE tournament_id=$1",
      'UPDATE fcmatch.group_state SET version=version+1,bracket_slots=8 WHERE tournament_id=$1',
      'DELETE FROM fcmatch.group_state WHERE tournament_id=$1',
      "UPDATE fcmatch.audit_log SET action='tampered' WHERE tournament_id=$1",
      'DELETE FROM fcmatch.audit_log WHERE tournament_id=$1',
    ])
      await assert.rejects(
        f.transaction((c) => c.query(sql, [t.id])),
        { code: '23514' },
      );
    await regular(f, t);
    const frozen = await groupsRepo.state(f.client, t.id);
    await assert.rejects(
      f.transaction((c) =>
        c.query(
          "UPDATE fcmatch.group_state SET version=version+1,final_tables='[]'::jsonb WHERE tournament_id=$1",
          [t.id],
        ),
      ),
      { code: '23514' },
    );
    await assert.rejects(
      f.transaction((c) =>
        c.query(
          "UPDATE fcmatch.group_state SET version=version+1,qualifiers='[]'::jsonb WHERE tournament_id=$1",
          [t.id],
        ),
      ),
      { code: '23514' },
    );
    assert.deepEqual(await groupsRepo.state(f.client, t.id), frozen);
    await validate(f, t);
    await assert.rejects(
      f.transaction((c) =>
        c.query(
          'UPDATE fcmatch.group_state SET version=version+1 WHERE tournament_id=$1',
          [t.id],
        ),
      ),
      { code: '23514' },
    );
    assert.deepEqual(
      await f.matches.audit(t.owner.id, context, m.id, page),
      resultAudit,
    );
  } finally {
    await f.close();
  }
});

for (const reason of ['withdrawn', 'disqualified'] as const)
  test(`Grupos PG ${reason} durante regular: no cuenta rival retirado, preserva confirmados`, async () => {
    const f = await fixture();
    try {
      const t = await f.started(10, 'free');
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
      const view = await assertTables(f, t);
      assert.ok(
        view.groups
          .flatMap((g) => g.rows)
          .every((r) => r.played === 0 && r.points === 0),
      );
      assert.ok(
        !view.groups
          .flatMap((g) => g.rows)
          .some((r) => r.publicId === t.players[index]!.public_id),
      );
      const cancelled = (await f.repo.matches(f.client, t.id)).filter(
        (x) => x.status === 'cancelled',
      );
      assert.ok(cancelled.length > 0);
      assert.ok(
        cancelled.every((x) => x.home_score === null && x.away_score === null),
      );
      const schedule = await f.matches.schedule(t.owner.id, context, t.id);
      const listing = await f.matches.list(t.owner.id, context, t.id, {
        ...page,
        phase: 'regular',
      });
      for (const x of cancelled) {
        assert.ok(
          !schedule.rounds.some((r) => r.matches.some((m) => m.id === x.id)),
        );
        assert.ok(!listing.items.some((m) => m.id === x.id));
      }
      await regular(f, t);
      const closed = await f.matches.groups(t.owner.id, context, t.id);
      assert.ok(
        !closed.seeding!.qualifiers.some(
          (q) => q.publicId === t.players[index]!.public_id,
        ),
      );
      await validate(f, t);
      await finish(f, t);
    } finally {
      await f.close();
    }
  });

test('Grupos PG retiro awaiting_validation: snapshot fijo, no asciende tercero y propuesta recomputada determinista', async () => {
  const f = await fixture();
  try {
    const t = await f.started(13, 'free');
    await legacyRegular(f, t);
    const frozen = await f.matches.groups(t.owner.id, context, t.id);
    const state = (await groupsRepo.state(f.client, t.id))!;
    const departing = frozen.seeding!.qualifiers[0]!;
    const third = frozen.groups.find((g) => g.id === departing.groupId)!
      .rows[2]!;
    const games = await f.repo.matches(f.client, t.id);
    await remove(f, t, departing.publicId);
    const revised = await f.matches.groups(t.owner.id, context, t.id);
    assert.equal(revised.version, frozen.version + 2);
    assert.equal(revised.status, 'knockout');
    assert.deepEqual(revised.groups, frozen.groups);
    assert.deepEqual(
      (await groupsRepo.state(f.client, t.id))!.final_tables,
      state.final_tables,
    );
    assert.deepEqual(
      (await groupsRepo.state(f.client, t.id))!.qualifiers,
      state.qualifiers,
    );
    for (const m of games)
      assert.deepEqual(await f.repo.match(f.client, m.id), m);
    assert.ok(
      !revised.seeding!.qualifiers.find(
        (q) => q.publicId === departing.publicId,
      )!.eligible,
    );
    assert.ok(
      !revised.seeding!.qualifiers.some((q) => q.publicId === third.publicId),
    );
    assertSeeding(revised);
    assert.deepEqual(
      await f.matches.groups(t.owner.id, context, t.id),
      revised,
    );
    await f.matches.validateGroupSeeding(t.owner.id, context, t.id, {
      version: frozen.version,
      confirm: true,
    });
    assert.equal((await f.repo.ties(f.client, t.id)).length, 7);
    const validated = await validate(f, t);
    assert.deepEqual(
      validated.seeding!.firstRound,
      revised.seeding!.firstRound,
    );
    assert.equal(validated.bracketSlots, frozen.bracketSlots);
    await finish(f, t);
  } finally {
    await f.close();
  }
});

for (const eligible of [0, 1, 2, 3])
  test(`Grupos PG reducidos awaiting: ${eligible} elegibles, sin terceros ni cuadros prematuros`, async () => {
    const f = await fixture();
    try {
      const t = await f.started(13, 'free');
      await legacyRegular(f, t);
      const frozen = await f.matches.groups(t.owner.id, context, t.id);
      const qualifiers = frozen.seeding!.qualifiers;
      const departing = qualifiers.slice(eligible);
      {
        // Atomic synthetic zero-eligible fixture avoids the legitimate 1->finished transition.
        // Production withdrawal still performs all graph, audit and completion work.
        await f.transaction(async (c) => {
          await c.query(
            'SELECT id FROM fcmatch.tournaments WHERE id=$1 FOR UPDATE',
            [t.id],
          );
          const ids = departing.map(
            (q) => t.players.find((p) => p.public_id === q.publicId)!.id,
          );
          await c.query(
            "UPDATE fcmatch.tournament_members SET status='withdrawn' WHERE tournament_id=$1 AND user_id=ANY($2::uuid[])",
            [t.id, ids],
          );
          // One call is enough to observe the atomically empty eligible set.
          await f.matches.withdraw(c, t.id, ids[0]!, t.owner.id);
        });
      }
      const view = await f.matches.groups(t.owner.id, context, t.id);
      assert.deepEqual(view.groups, frozen.groups);
      assert.equal(view.bracketSlots, 8);
      assert.equal(
        view.seeding!.qualifiers.filter((q) => q.eligible).length,
        eligible,
      );
      if (eligible < 2) {
        assert.equal((await f.repo.ties(f.client, t.id)).length, 0);
        assert.equal(view.status, 'finished');
        assert.equal(
          view.completionReason,
          eligible ? 'sole_eligible_player' : 'no_eligible_players',
        );
        const bracket = await f.matches.bracket(t.owner.id, context, t.id);
        assert.equal(
          bracket.championPublicId,
          eligible ? qualifiers[0]!.publicId : null,
        );
        assert.equal(bracket.runnerUpPublicId, null);
        await validate(f, t);
      } else {
        assert.equal(view.status, 'knockout');
        await validate(f, t);
        const ties = await f.repo.ties(f.client, t.id);
        assert.equal(ties.length, eligible === 2 ? 1 : 7);
        assert.ok(
          ties.every((x) => x.status !== 'wo'),
          'Byes/vacíos no son retiros',
        );
        await finish(f, t);
        const bracket = await f.matches.bracket(t.owner.id, context, t.id);
        assert.ok(
          qualifiers
            .slice(0, eligible)
            .some((q) => q.publicId === bracket.championPublicId),
        );
      }
    } finally {
      await f.close();
    }
  });

test('Grupos PG retiro KO: W.O. preserva ida real y tabla cerrada hasta campeón', async () => {
  const f = await fixture();
  try {
    const t = await f.started();
    await regular(f, t);
    await validate(f, t);
    const frozen = (await f.matches.groups(t.owner.id, context, t.id)).groups;
    const first = (await f.repo.matches(f.client, t.id)).find(
      (m) => m.stage_kind === 'knockout' && m.status === 'pending',
    )!;
    await f.matches.result(t.owner.id, context, first.id, win);
    const confirmed = await f.repo.match(f.client, first.id);
    const audit = await f.matches.audit(t.owner.id, context, first.id, page);
    const leaving = t.players.find((p) => p.id === first.home_id)!;
    await remove(f, t, leaving.public_id);
    assert.deepEqual(await f.repo.match(f.client, first.id), confirmed);
    assert.deepEqual(
      await f.matches.audit(t.owner.id, context, first.id, page),
      audit,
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
    assert.deepEqual(
      (await f.matches.audit(t.owner.id, context, second.id, page)).items.map(
        (a) => a.action,
      ),
      ['wo'],
    );
    await finish(f, t);
    assert.deepEqual(
      (await f.matches.groups(t.owner.id, context, t.id)).groups,
      frozen,
    );
    assert.notEqual(
      (await f.matches.bracket(t.owner.id, context, t.id)).championPublicId,
      leaving.public_id,
    );
  } finally {
    await f.close();
  }
});

for (const phase of ['regular', 'awaiting_validation', 'knockout'] as const)
  test(`Grupos PG cancelación ${phase}: conserva historia y no genera siguiente fase`, async () => {
    const f = await fixture();
    try {
      const t = await f.started(10);
      if (phase === 'awaiting_validation') await legacyRegular(f, t);
      else if (phase === 'knockout') await regular(f, t);
      if (phase === 'knockout') await validate(f, t);
      const pending = (await f.repo.matches(f.client, t.id)).find(
        (m) => m.status === 'pending',
      );
      if (pending) await f.matches.result(t.owner.id, context, pending.id, win);
      const before = await f.repo.matches(f.client, t.id);
      const state = await groupsRepo.state(f.client, t.id);
      const ties = await f.repo.ties(f.client, t.id);
      await f.tournaments.cancel(t.owner.id, context, t.id, { confirm: true });
      assert.equal(
        (await f.matches.groups(t.owner.id, context, t.id)).status,
        'cancelled',
      );
      assert.deepEqual(await groupsRepo.state(f.client, t.id), state);
      assert.deepEqual(await f.repo.ties(f.client, t.id), ties);
      const after = await f.repo.matches(f.client, t.id);
      assert.equal(after.length, before.length);
      for (const m of before) {
        const current = after.find((x) => x.id === m.id)!;
        if (m.status === 'confirmed') assert.deepEqual(current, m);
        else {
          assert.equal(current.status, 'cancelled');
          assert.deepEqual(
            [current.home_score, current.away_score, current.confirmed_at],
            [null, null, null],
          );
        }
      }
      await rejects(
        f.matches.validateGroupSeeding(t.owner.id, context, t.id, {
          version: state!.version,
          confirm: true,
        }),
        409,
      );
      assert.equal(
        (await f.matches.bracket(t.owner.id, context, t.id)).championPublicId,
        null,
      );
    } finally {
      await f.close();
    }
  });

async function snapshot(f: Fixture, id: string) {
  const result: Record<string, unknown> = {};
  // Static table allowlist; serialize complete rows including IDs/timestamps.
  for (const table of [
    'tournaments',
    'group_state',
    'groups',
    'group_members',
    'stages',
    'matches',
    'audit_log',
  ] as const) {
    const key = table === 'tournaments' ? 'id' : 'tournament_id';
    result[table] = (
      await f.client.query(
        `SELECT to_jsonb(t) AS row FROM fcmatch.${table} t WHERE ${key}=$1 ORDER BY to_jsonb(t)::text`,
        [id],
      )
    ).rows;
  }
  result.notifications = (
    await f.client.query(
      "SELECT to_jsonb(n) AS row FROM fcmatch.notifications n WHERE target->>'id'=$1 ORDER BY id",
      [id],
    )
  ).rows;
  return result;
}

test('Grupos PG permisos: colaborador no configura ni valida; solo propietario actual tras transferencia', async () => {
  const f = await fixture();
  try {
    const t = await f.tournament();
    const collaborator = t.players[0]!;
    await f.tournaments.collaborator(
      t.owner.id,
      context,
      t.id,
      t.memberIds[0]!,
      { enabled: true },
    );
    await rejects(f.matches.drawGroups(collaborator.id, context, t.id, 0), 403);
    await rejects(
      f.matches.editGroups(collaborator.id, context, t.id, {
        version: 0,
        groups: manual(t, [4, 4]),
      }),
      403,
    );
    await f.tournaments.start(t.owner.id, context, t.id);
    await regular(f, t);
    const closed = await f.matches.groups(t.owner.id, context, t.id);
    await rejects(
      f.matches.validateGroupSeeding(collaborator.id, context, t.id, {
        version: closed.version,
        confirm: true,
      }),
      403,
    );
    await f.tournaments.transfer(t.owner.id, context, t.id, {
      memberId: t.memberIds[0]!,
      confirm: true,
    });
    await rejects(
      f.matches.validateGroupSeeding(t.owner.id, context, t.id, {
        version: closed.version,
        confirm: true,
      }),
      403,
    );
    const validated = await f.matches.validateGroupSeeding(
      collaborator.id,
      context,
      t.id,
      { version: closed.version, confirm: true },
    );
    assert.equal(validated.status, 'knockout');
    assert.equal((await groupsRepo.state(f.client, t.id))!.validated_by, null);
    assert.equal((await f.repo.ties(f.client, t.id)).length, 3);
  } finally {
    await f.close();
  }
});

test('Grupos PG minitabla: igualdad de puntos/DG/GF se resuelve por directo antes del sorteo', async () => {
  const f = await fixture();
  try {
    const t = await f.tournament(8, 'free');
    await f.matches.editGroups(t.owner.id, context, t.id, {
      version: 0,
      groups: manual(t, [4, 4]),
    });
    await f.tournaments.start(t.owner.id, context, t.id);
    const state = (await groupsRepo.state(f.client, t.id))!;
    const first = (await groupsRepo.groups(f.client, t.id))[0]!;
    const order = state.lot_order!.filter((id) => first.user_ids.includes(id));
    const [b, a, c, d] = order as [string, string, string, string];
    const winners = new Map([
      [[a, b].sort().join(':'), a],
      [[a, c].sort().join(':'), c],
      [[a, d].sort().join(':'), a],
      [[b, c].sort().join(':'), b],
      [[b, d].sort().join(':'), b],
    ]);
    await regular(f, t, (m) => {
      const winner = winners.get([m.home_id, m.away_id].sort().join(':'));
      return winner
        ? {
            homeScore: Number(winner === m.home_id),
            awayScore: Number(winner === m.away_id),
          }
        : draw;
    });
    const view = await assertTables(f, t);
    const rows = view.groups.find((g) => g.id === first.id)!.rows;
    assert.deepEqual(
      rows.slice(0, 2).map((r) => [r.points, r.goalDifference, r.goalsFor]),
      [
        [6, 1, 2],
        [6, 1, 2],
      ],
    );
    assert.equal(
      rows[0]!.publicId,
      t.players.find((p) => p.id === a)!.public_id,
      'A vence a B aunque B preceda en sorteo',
    );
    assert.equal(
      rows[1]!.publicId,
      t.players.find((p) => p.id === b)!.public_id,
    );
  } finally {
    await f.close();
  }
});

for (const eligible of [0, 1, 2, 3])
  test(`Grupos PG reducción regular a ${eligible}: cupos originales y final sin fase ficticia`, async () => {
    const f = await fixture();
    try {
      const t = await f.tournament(8, 'free');
      await f.matches.editGroups(t.owner.id, context, t.id, {
        version: 0,
        groups: manual(t, [4, 4]),
      });
      await f.tournaments.start(t.owner.id, context, t.id);
      const keep = [0, 4, 1].slice(0, eligible).map((i) => t.players[i]!.id);
      if (eligible < 2) {
        // Observe the reduced membership atomically before closing regular;
        // sequential live withdrawals may legitimately start KO while two remain.
        const departing = t.players.filter((p) => !keep.includes(p.id));
        await f.transaction(async (c) => {
          await c.query(
            'SELECT id FROM fcmatch.tournaments WHERE id=$1 FOR UPDATE',
            [t.id],
          );
          await c.query(
            "UPDATE fcmatch.tournament_members SET status='withdrawn' WHERE tournament_id=$1 AND user_id=ANY($2::uuid[])",
            [t.id, departing.map((p) => p.id)],
          );
          for (const player of departing)
            await f.matches.withdraw(c, t.id, player.id, t.owner.id);
        });
      } else {
        for (const player of t.players.filter((p) => !keep.includes(p.id)))
          await remove(f, t, player.public_id);
        await regular(f, t);
      }
      const view = await f.matches.groups(t.owner.id, context, t.id);
      assert.equal(view.bracketSlots, 4);
      assert.equal(view.qualificationSlots, 4);
      assert.equal(
        view.seeding!.qualifiers.filter((q) => q.eligible).length,
        eligible,
      );
      if (eligible < 2) {
        assert.equal((await f.repo.ties(f.client, t.id)).length, 0);
        assert.equal(view.status, 'finished');
        assert.equal(
          view.completionReason,
          eligible ? 'sole_eligible_player' : 'no_eligible_players',
        );
      } else {
        assert.equal(view.status, 'knockout');
        await validate(f, t);
        assert.equal(
          (await f.repo.ties(f.client, t.id)).length,
          eligible === 2 ? 1 : 3,
        );
        await finish(f, t);
      }
    } finally {
      await f.close();
    }
  });

async function assertPhaseNotifications(
  f: Fixture,
  t: Tournament,
  phases: number,
) {
  const rows = (
    await f.client.query<{ user_id: string; event_key: string; count: string }>(
      "SELECT user_id,event_key,count(*)::text FROM fcmatch.notifications WHERE type='phase_started' AND target->>'id'=$1 GROUP BY user_id,event_key ORDER BY user_id,event_key",
      [t.id],
    )
  ).rows;
  assert.ok(
    rows.every((r) => r.count === '1'),
    'Un aviso agrupado por usuario/fase, no por partido',
  );
  assert.equal(rows.filter((r) => r.user_id === t.owner.id).length, phases);
  assert.equal(new Set(rows.map((r) => r.event_key)).size, phases);
  assert.ok(
    rows.every((r) =>
      [t.owner.id, ...t.players.map((p) => p.id)].includes(r.user_id),
    ),
  );
}

test('Grupos PG transacciones: fallo después de notificar revierte inicio/validación completos', async () => {
  const f = await fixture();
  try {
    const t = await f.tournament();
    const original = f.repo.matches.bind(f.repo);
    const injected = new Error(
      'Fallo sintético tras notificación transaccional',
    );
    for (const phase of ['start', 'validate'] as const) {
      if (phase === 'validate') {
        await f.tournaments.start(t.owner.id, context, t.id);
        await legacyRegular(f, t);
      }
      const before = await snapshot(f, t.id);
      let observed = false;
      f.repo.matches = async (c, id) => {
        const notifications = await c.query<{ count: string }>(
          "SELECT count(*)::text AS count FROM fcmatch.notifications WHERE type='phase_started' AND target->>'id'=$1",
          [id],
        );
        const count = Number(notifications.rows[0]!.count);
        if (count >= (phase === 'start' ? 9 : 14)) {
          observed = true;
          throw injected;
        }
        return original(c, id);
      };
      try {
        if (phase === 'start')
          await assert.rejects(f.tournaments.start(t.owner.id, context, t.id), {
            message: 'El servicio no está disponible. Inténtalo más tarde.',
          });
        else
          await rejects(
            f.matches.validateGroupSeeding(t.owner.id, context, t.id, {
              version: (await groupsRepo.state(f.client, t.id))!.version,
              confirm: true,
            }),
            503,
          );
      } finally {
        f.repo.matches = original;
      }
      assert.equal(
        observed,
        true,
        'Fallo ocurre tras notificaciones, dentro de la transacción de producción',
      );
      assert.deepEqual(
        await snapshot(f, t.id),
        before,
        'Sin grupos, calendario, cuadro, auditoría ni avisos parciales',
      );
    }
    await validate(f, t);
    await assertPhaseNotifications(f, t, 2);
    await finish(f, t);
  } finally {
    await f.close();
  }
});

for (const format of ['knockout', 'league'] as const)
  test(`Grupos PG regresión: draft preparado -> ${format}, retiro usa motor actual`, async () => {
    const f = await fixture();
    try {
      const t = await f.tournament(8, 'free');
      await f.matches.drawGroups(t.owner.id, context, t.id, 0);
      const draft = await groupsRepo.state(f.client, t.id);
      await f.tournaments.update(t.owner.id, context, t.id, {
        format,
        advanceMode: format === 'league' ? 'free' : null,
      });
      await f.tournaments.start(t.owner.id, context, t.id);
      if (format === 'league') await regular(f, t);
      const first = (await f.repo.matches(f.client, t.id)).find(
        (m) => m.stage_kind === 'knockout' && m.status === 'pending',
      )!;
      assert.ok(first);
      await f.matches.result(t.owner.id, context, first.id, win);
      const confirmed = await f.repo.match(f.client, first.id);
      const audit = await f.matches.audit(t.owner.id, context, first.id, page);
      await remove(
        f,
        t,
        t.players.find((p) => p.id === first.home_id)!.public_id,
      );
      assert.deepEqual(await f.repo.match(f.client, first.id), confirmed);
      assert.deepEqual(
        await f.matches.audit(t.owner.id, context, first.id, page),
        audit,
      );
      assert.deepEqual(
        await groupsRepo.state(f.client, t.id),
        draft,
        'Draft residual no recibe cambios ni bloquea W.O.',
      );
      const tie = (await f.repo.ties(f.client, t.id)).find(
        (x) => x.id === first.tie_id,
      )!;
      assert.equal(tie.status, 'wo');
      assert.equal(tie.winner_id, first.away_id);
      await finish(f, t);
      assert.ok(
        (await f.matches.bracket(t.owner.id, context, t.id)).championPublicId,
      );
    } finally {
      await f.close();
    }
  });

test('Grupos PG identidad SQL: no trasladar asignación iniciada a torneo abierto con usuario común', async () => {
  const f = await fixture();
  try {
    const source = await f.started();
    const destination = await f.tournament(8, 'free', 9);
    const common = source.players[0]!;
    await f.tournaments.join(common.id, context, destination.id, {
      code: destination.inviteCode!,
    });
    await f.matches.drawGroups(
      destination.owner.id,
      context,
      destination.id,
      0,
    );
    const sourceState = await snapshot(f, source.id);
    const destinationState = await snapshot(f, destination.id);
    const sourceAssignment = (
      await f.client.query<{
        group_id: string;
        user_id: string;
        position: number;
      }>(
        'SELECT group_id,user_id,position FROM fcmatch.group_members WHERE tournament_id=$1 AND user_id=$2',
        [source.id, common.id],
      )
    ).rows[0]!;
    const destinationAssignment = (
      await f.client.query<{ group_id: string; position: number }>(
        'SELECT group_id,position FROM fcmatch.group_members WHERE tournament_id=$1 AND user_id=$2',
        [destination.id, common.id],
      )
    ).rows[0]!;
    // Free the destination slot within the savepoint so uniqueness cannot mask the identity guard.
    await assert.rejects(
      f.transaction(async (c) => {
        await c.query(
          'DELETE FROM fcmatch.group_members WHERE tournament_id=$1 AND user_id=$2',
          [destination.id, common.id],
        );
        await c.query(
          'UPDATE fcmatch.group_members SET tournament_id=$2,group_id=$3,position=$4 WHERE tournament_id=$1 AND user_id=$5',
          [
            source.id,
            destination.id,
            destinationAssignment.group_id,
            destinationAssignment.position,
            common.id,
          ],
        );
      }),
      { code: '23514' },
    );
    for (const sql of [
      'UPDATE fcmatch.group_members SET user_id=$2 WHERE tournament_id=$1 AND user_id=$3',
      'UPDATE fcmatch.groups SET id=$2 WHERE tournament_id=$1 AND id=$3',
    ])
      await assert.rejects(
        f.transaction((c) =>
          c.query(sql, [
            source.id,
            randomUUID(),
            sql.includes('user_id') ? common.id : sourceAssignment.group_id,
          ]),
        ),
        { code: '23514' },
      );
    assert.deepEqual(await snapshot(f, source.id), sourceState);
    assert.deepEqual(
      await snapshot(f, destination.id),
      destinationState,
      'DELETE previo también revierte por savepoint',
    );
  } finally {
    await f.close();
  }
});

async function concurrency() {
  const clients = await Promise.all([pool.connect(), pool.connect()]);
  let gates: Array<(() => Promise<void>) | undefined> = [];
  const concurrent = clients.map((client, index) =>
    services({
      async authorized<T>(
        access: string,
        _ctx: BrowserContext,
        work: (c: PoolClient, user: Credentials) => Promise<T>,
      ) {
        await client.query('BEGIN');
        try {
          await client.query("SET LOCAL lock_timeout='5s'");
          await client.query("SET LOCAL statement_timeout='10s'");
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
          const value = await work(client, user);
          await client.query('COMMIT');
          return value;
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
  const pids = await Promise.all(
    clients.map((c) =>
      c.query<{ pid: number }>('SELECT pg_backend_pid() AS pid'),
    ),
  );
  assert.notEqual(
    pids[0]!.rows[0]!.pid,
    pids[1]!.rows[0]!.pid,
    'Dos procesos PostgreSQL reales',
  );
  return {
    async race(
      work: (s: (typeof concurrent)[number], index: number) => Promise<unknown>,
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
        'Ambas transacciones llegan abiertas antes de competir',
      );
      for (const r of result)
        if (r.status === 'rejected') {
          assert.ok(r.reason instanceof ApiError);
          assert.equal(r.reason.status, 409);
        }
      return result;
    },
    async close() {
      for (const c of clients) {
        try {
          await c.query('ROLLBACK');
        } finally {
          c.release();
        }
      }
    },
  };
}

for (const operations of [
  ['draw', 'draw'],
  ['edit', 'edit'],
  ['draw', 'edit'],
  ['start', 'start'],
  ['start', 'draw'],
  ['start', 'edit'],
] as const) {
  test(`Grupos PG carrera real ${operations.join('/')} serializa versiones y calendario sin parciales`, async () => {
    const f = await fixture();
    const race = await concurrency();
    try {
      const t = await f.tournament();
      await f.persist();
      const results = await race.race((s, index) => {
        const operation = operations[index];
        if (operation === 'start')
          return s.tournaments.start(t.owner.id, context, t.id);
        if (operation === 'draw')
          return s.matches.drawGroups(t.owner.id, context, t.id, 0);
        return s.matches.editGroups(t.owner.id, context, t.id, {
          version: 0,
          groups: manual(t, [4, 4]),
        });
      });
      const successful = results.filter((r) => r.status === 'fulfilled').length;
      assert.ok(successful >= 1);
      if (
        !operations.some((operation) => operation === 'start') ||
        operations[1] === 'start'
      )
        assert.equal(successful, 1);
      const state = (await groupsRepo.state(f.client, t.id))!;
      const assignments = await groupsRepo.groups(f.client, t.id);
      assert.equal(assignments.length, 2);
      assert.deepEqual(
        new Set(assignments.flatMap((g) => g.user_ids)),
        new Set(t.players.map((p) => p.id)),
      );
      const status = (await f.tournaments.get(t.owner.id, context, t.id))
        .status;
      if (status === 'in_progress') {
        assert.equal(state.version, 2);
        assert.equal((await f.repo.matches(f.client, t.id)).length, 12);
        assert.equal((await f.repo.regularRounds(f.client, t.id)).length, 3);
        await assertPhaseNotifications(f, t, 1);
      } else {
        assert.equal(state.version, 1);
        assert.equal((await f.repo.matches(f.client, t.id)).length, 0);
        assert.equal(
          (
            await f.client.query(
              'SELECT id FROM fcmatch.stages WHERE tournament_id=$1',
              [t.id],
            )
          ).rowCount,
          0,
        );
      }
      // Persisted race fixtures are intentionally retained in _test, never erased.
      await f.persist();
    } finally {
      await race.close();
      await f.close();
    }
  });
}

for (const other of ['validate', 'withdraw'] as const)
  test(`Grupos PG carrera real validate/${other}: versión actual, un cuadro y retiro seguro`, async () => {
    const f = await fixture();
    const race = await concurrency();
    try {
      const t = await f.started(13, 'free');
      await legacyRegular(f, t);
      const view = await f.matches.groups(t.owner.id, context, t.id);
      const qualifier = view.seeding!.qualifiers[0]!;
      const index = t.players.findIndex(
        (p) => p.public_id === qualifier.publicId,
      );
      const confirmed = await f.repo.matches(f.client, t.id);
      await f.persist();
      const result = await race.race((s, actor) =>
        actor === 0 || other === 'validate'
          ? s.matches.validateGroupSeeding(t.owner.id, context, t.id, {
              version: view.version,
              confirm: true,
            })
          : s.tournaments.remove(
              t.players[index]!.id,
              context,
              t.id,
              t.memberIds[index]!,
              { reason: 'withdrawn', confirm: true },
            ),
      );
      if (other === 'validate')
        assert.equal(result.filter((r) => r.status === 'fulfilled').length, 2);
      else {
        assert.equal(
          result[1]!.status,
          'fulfilled',
          'Retiro tiene éxito cualquiera sea el orden de serialización',
        );
        if (result[0]!.status === 'rejected') {
          assert.equal((await f.repo.ties(f.client, t.id)).length, 0);
          const revised = await f.matches.groups(t.owner.id, context, t.id);
          assert.equal(revised.version, view.version + 1);
          assert.deepEqual(revised.groups, view.groups);
          await validate(f, t);
        }
      }
      for (const m of confirmed)
        assert.deepEqual(await f.repo.match(f.client, m.id), m);
      assert.equal(
        (
          await f.client.query(
            "SELECT id FROM fcmatch.stages WHERE tournament_id=$1 AND kind='knockout'",
            [t.id],
          )
        ).rowCount,
        1,
      );
      assert.equal(
        (
          await f.client.query(
            "SELECT id FROM fcmatch.audit_log WHERE tournament_id=$1 AND action='groups_knockout_started'",
            [t.id],
          )
        ).rowCount,
        1,
      );
      assert.equal((await f.repo.ties(f.client, t.id)).length, 7);
      await assertPhaseNotifications(f, t, 2);
      await finish(f, t);
      if (other === 'withdraw')
        assert.notEqual(
          (await f.matches.bracket(t.owner.id, context, t.id)).championPublicId,
          qualifier.publicId,
        );
      await f.persist();
    } finally {
      await race.close();
      await f.close();
    }
  });
