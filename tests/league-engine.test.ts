import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildLeagueSchedule,
  rankLeague,
  type LeagueGame,
} from '../src/modules/matches/service/league-engine.js';

const players = (count: number) =>
  Array.from({ length: count }, (_, i) => `u${i}`);
const game = (
  homeId: string,
  awayId: string,
  homeGoals: number,
  awayGoals: number,
): LeagueGame => ({ homeId, awayId, homeGoals, awayGoals });
const order = (
  ids: readonly string[],
  games: readonly LeagueGame[],
  lot = ids,
) => rankLeague(ids, games, lot).map((row) => row.userId);

for (let count = 8; count <= 20; count++) {
  test(`circle schedule: all invariants with ${count} participants`, () => {
    const ids = Object.freeze(players(count));
    const schedule = buildLeagueSchedule(ids);
    assert.deepEqual(schedule, buildLeagueSchedule(ids));
    assert.equal(schedule.length, count % 2 ? count : count - 1);
    const pairs = new Set<string>();
    const rests = new Map<string, number>();
    const appearances = new Map<string, number>();
    for (const [index, round] of schedule.entries()) {
      assert.equal(round.roundNumber, index + 1);
      assert.equal(round.matches.length, Math.floor(count / 2));
      assert.equal(round.restingIds.length, count % 2);
      const seen = [...round.restingIds];
      for (const { homeId, awayId } of round.matches) {
        assert.notEqual(homeId, awayId);
        const pair = JSON.stringify([homeId, awayId].sort());
        assert.ok(!pairs.has(pair));
        pairs.add(pair);
        seen.push(homeId, awayId);
        for (const id of [homeId, awayId])
          appearances.set(id, (appearances.get(id) ?? 0) + 1);
      }
      assert.deepEqual([...seen].sort(), [...ids].sort());
      for (const id of round.restingIds)
        rests.set(id, (rests.get(id) ?? 0) + 1);
    }
    assert.equal(pairs.size, (count * (count - 1)) / 2);
    for (const id of ids) {
      assert.equal(appearances.get(id), count - 1);
      assert.equal(rests.get(id) ?? 0, count % 2);
      for (const other of ids) {
        if (id !== other)
          assert.ok(pairs.has(JSON.stringify([id, other].sort())));
      }
    }
  });
}

test('schedule rejects invalid counts and identifiers', () => {
  for (const count of [0, 1, 7, 21, 64])
    assert.throws(() => buildLeagueSchedule(players(count)), RangeError);
  assert.throws(
    () => buildLeagueSchedule(Array<string>(8).fill('a')),
    TypeError,
  );
  assert.throws(() => buildLeagueSchedule([...players(7), ' ']), TypeError);
});

test('totals include wins/draws/losses and 3/1/0 points without mutating inputs', () => {
  const ids = Object.freeze(['a', 'b', 'c']);
  const games = Object.freeze([
    Object.freeze(game('a', 'b', 3, 1)),
    Object.freeze(game('b', 'c', 2, 2)),
  ]);
  assert.deepEqual(rankLeague(ids, games, ids), [
    {
      userId: 'a',
      played: 1,
      won: 1,
      drawn: 0,
      lost: 0,
      goalsFor: 3,
      goalsAgainst: 1,
      goalDifference: 2,
      points: 3,
    },
    {
      userId: 'c',
      played: 1,
      won: 0,
      drawn: 1,
      lost: 0,
      goalsFor: 2,
      goalsAgainst: 2,
      goalDifference: 0,
      points: 1,
    },
    {
      userId: 'b',
      played: 2,
      won: 0,
      drawn: 1,
      lost: 1,
      goalsFor: 3,
      goalsAgainst: 5,
      goalDifference: -2,
      points: 1,
    },
  ]);
});

test('global points precede GD, then GF, before direct results', () => {
  assert.deepEqual(
    order(['a', 'b', 'c'], [game('a', 'b', 1, 0), game('b', 'c', 9, 0)]),
    ['b', 'a', 'c'],
  );
  assert.deepEqual(
    order(['a', 'b', 'c'], [game('a', 'c', 2, 1), game('b', 'c', 3, 2)]),
    ['b', 'a', 'c'],
  );
  assert.deepEqual(
    order(['a', 'b', 'c'], [game('a', 'b', 1, 0), game('b', 'c', 0, 0)]),
    ['a', 'c', 'b'],
  );
});

test('two-way equal overall totals use direct result, not lot', () => {
  const ids = ['a', 'b', 'c', 'd'];
  const games = [
    game('a', 'b', 1, 0),
    game('b', 'c', 1, 0),
    game('d', 'a', 1, 0),
  ];
  assert.ok(
    order(ids, games, ['b', 'a', 'd', 'c']).indexOf('a') <
      order(ids, games, ['b', 'a', 'd', 'c']).indexOf('b'),
  );
});

// Equalize overall records using distinct outside opponents. This isolates the
// tied block without changing its direct-results mini-table.
function equalize(
  tied: string[],
  internal: LeagueGame[],
): { ids: string[]; games: LeagueGame[] } {
  const games = [...internal];
  const rows = rankLeague(tied, internal, tied);
  const targetWins = Math.max(...rows.map((row) => row.won));
  const targetLosses = Math.max(...rows.map((row) => row.lost));
  const targetDraws = Math.max(...rows.map((row) => row.drawn));
  const ids = [...tied];
  for (const row of rows) {
    for (const [needed, homeGoals, awayGoals] of [
      [targetWins - row.won, 1, 0],
      [targetLosses - row.lost, 0, 1],
      [targetDraws - row.drawn, 0, 0],
    ]) {
      for (let i = 0; i < needed!; i++) {
        const opponent = `outside-${ids.length}`;
        ids.push(opponent);
        games.push(game(row.userId, opponent, homeGoals!, awayGoals!));
      }
    }
  }
  const balanced = rankLeague(ids, games, ids).filter((row) =>
    tied.includes(row.userId),
  );
  const targetFor = Math.max(...balanced.map((row) => row.goalsFor));
  const targetAgainst = Math.max(...balanced.map((row) => row.goalsAgainst));
  // Two matches per player allow arbitrary GF/GA compensation while adding
  // the same win and loss to each player's record.
  for (const row of balanced) {
    const winner = `outside-${ids.length}`;
    const loser = `outside-${ids.length + 1}`;
    ids.push(winner, loser);
    const addFor = targetFor - row.goalsFor;
    const addAgainst = targetAgainst - row.goalsAgainst;
    games.push(game(row.userId, winner, 0, addAgainst + 1));
    games.push(game(row.userId, loser, addFor + 1, 0));
  }
  return { ids, games };
}

test('three-way mini-table uses points, GD and GF in sequence', () => {
  const cases = [
    {
      games: [game('a', 'b', 1, 0), game('a', 'c', 1, 0), game('b', 'c', 1, 0)],
      expected: ['a', 'b', 'c'],
    },
    {
      games: [game('a', 'b', 3, 0), game('b', 'c', 2, 0), game('c', 'a', 1, 0)],
      expected: ['a', 'b', 'c'],
    },
    {
      games: [game('a', 'b', 3, 2), game('b', 'c', 2, 1), game('c', 'a', 4, 3)],
      expected: ['a', 'c', 'b'],
    },
  ];
  for (const fixture of cases) {
    const { ids, games } = equalize(['a', 'b', 'c'], fixture.games);
    assert.deepEqual(
      order(ids, games, [...ids].reverse()).filter((id) =>
        ['a', 'b', 'c'].includes(id),
      ),
      fixture.expected,
    );
  }
});

test('partial mini-table tie recalculates the smaller subset', () => {
  // a/b have identical mini-table totals, but a beat b. c is separated by GD.
  const { ids, games } = equalize(
    ['a', 'b', 'c'],
    [game('a', 'b', 2, 0), game('b', 'c', 3, 0), game('c', 'a', 2, 1)],
  );
  assert.deepEqual(
    order(ids, games, [...ids].reverse()).filter((id) =>
      ['a', 'b', 'c'].includes(id),
    ),
    ['a', 'b', 'c'],
  );
});

test('unreduced circular tie falls back to persisted lot without infinite recursion', () => {
  const games = [
    game('a', 'b', 1, 0),
    game('b', 'c', 1, 0),
    game('c', 'a', 1, 0),
  ];
  assert.deepEqual(order(['a', 'b', 'c'], games, ['c', 'b', 'a']), [
    'c',
    'b',
    'a',
  ]);
  assert.deepEqual(order(['a', 'b'], [game('a', 'b', 2, 2)], ['b', 'a']), [
    'b',
    'a',
  ]);
  assert.deepEqual(
    order(players(20), [], [...players(20)].reverse()),
    [...players(20)].reverse(),
  );
});

test('partial tie uses lot only within its unreduced subgroup', () => {
  const { ids, games } = equalize(
    ['a', 'b', 'c'],
    [game('a', 'b', 0, 0), game('a', 'c', 2, 0), game('b', 'c', 2, 0)],
  );
  const lot = [
    'c',
    'b',
    'a',
    ...ids.filter((id) => !['a', 'b', 'c'].includes(id)),
  ];
  assert.deepEqual(
    order(ids, games, lot).filter((id) => ['a', 'b', 'c'].includes(id)),
    ['b', 'a', 'c'],
  );
  assert.deepEqual(
    rankLeague(ids, games, lot),
    rankLeague([...ids].reverse(), [...games].reverse(), lot),
  );
});

test('withdrawn opponents contribute no matches, goals, points or tie-breaks', () => {
  const ids = ['a', 'b', 'c'];
  const games = [
    game('a', 'b', 1, 1),
    game('a', 'retired', 90, 0),
    game('retired', 'b', 0, 40),
    game('c', 'retired', 0, 2),
  ];
  assert.deepEqual(
    rankLeague(ids, games, ids),
    rankLeague(ids, games.slice(0, 1), ids),
  );
});

test('ranking supports empty, single-player and zero-game reusable tables', () => {
  assert.deepEqual(rankLeague([], [], []), []);
  assert.equal(rankLeague(['a'], [], ['a'])[0]?.played, 0);
  assert.deepEqual(order(['a', 'b', 'c', 'd'], [], ['d', 'b', 'a', 'c']), [
    'd',
    'b',
    'a',
    'c',
  ]);
});

test('invalid lot, identities, self-play and scores are rejected', () => {
  for (const lot of [[], ['a'], ['a', 'a'], ['a', 'c'], ['a', 'b', 'c']]) {
    assert.throws(() => rankLeague(['a', 'b'], [], lot), TypeError);
  }
  assert.throws(() => rankLeague(['a', 'a'], [], ['a', 'a']), TypeError);
  assert.throws(() => rankLeague([''], [], ['']), TypeError);
  assert.throws(
    () => rankLeague(['a'], [game('a', 'a', 0, 0)], ['a']),
    TypeError,
  );
  for (const score of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(
      () => rankLeague(['a', 'b'], [game('a', 'b', score, 0)], ['a', 'b']),
      RangeError,
    );
    assert.throws(
      () => rankLeague(['a', 'b'], [game('a', 'b', 0, score)], ['a', 'b']),
      RangeError,
    );
  }
});
