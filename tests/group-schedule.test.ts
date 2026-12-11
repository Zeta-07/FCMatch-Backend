import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildGroupSchedule,
  buildLeagueSchedule,
} from '../src/modules/matches/service/league-engine.js';
import { buildEliminationBracket } from '../src/modules/matches/service/elimination-engine.js';

for (const count of [3, 4])
  test(`calendario compartido: grupo ${count} juega cada pareja una vez en tres jornadas`, () => {
    const ids = Array.from({ length: count }, (_, i) => `player-${i}`);
    const rounds = buildGroupSchedule(ids);
    assert.equal(rounds.length, 3);
    const pairs = rounds.flatMap((r) =>
      r.matches.map((m) => [m.homeId, m.awayId].sort().join(':')),
    );
    assert.equal(pairs.length, (count * (count - 1)) / 2);
    assert.equal(new Set(pairs).size, pairs.length);
    for (const r of rounds) {
      const playing = r.matches.flatMap((m) => [m.homeId, m.awayId]);
      assert.equal(new Set(playing).size, playing.length);
      assert.deepEqual([...playing, ...r.restingIds].sort(), ids);
      assert.equal(r.restingIds.length, count === 3 ? 1 : 0);
    }
    assert.equal(
      new Set(rounds.flatMap((r) => r.restingIds)).size,
      count === 3 ? 3 : 0,
    );
    assert.deepEqual(
      ids,
      Array.from({ length: count }, (_, i) => `player-${i}`),
    );
  });
test('calendario compartido conserva rangos y validación de identidad por formato', () => {
  for (const n of [0, 1, 2, 5, 8])
    assert.throws(
      () => buildGroupSchedule(Array.from({ length: n }, (_, i) => `${i}`)),
      RangeError,
    );
  for (const n of [3, 4, 7, 21])
    assert.throws(
      () => buildLeagueSchedule(Array.from({ length: n }, (_, i) => `${i}`)),
      RangeError,
    );
  assert.throws(() => buildGroupSchedule(['a', 'a', 'b']), TypeError);
  assert.throws(() => buildGroupSchedule(['a', '', 'b']), TypeError);
});
test('el motor KO compartido acepta emparejamientos de grupos sin alterar sus dependencias', () => {
  const pairs = [
    { homeSeed: 'a', awaySeed: 'b' },
    { homeSeed: 'c', awaySeed: 'd' },
  ];
  const bracket = buildEliminationBracket(['a', 'c', 'b', 'd'], 4, pairs);
  assert.deepEqual(
    bracket[0]!.ties.map((t) => [t.homeSeed, t.awaySeed]),
    [
      ['a', 'b'],
      ['c', 'd'],
    ],
  );
  assert.deepEqual(
    [bracket[1]!.ties[0]!.homeSource, bracket[1]!.ties[0]!.awaySource],
    [1, 2],
  );
  for (const invalid of [
    pairs.slice(1),
    [{ homeSeed: 'a', awaySeed: 'a' }, pairs[1]!],
    [{ homeSeed: 'a', awaySeed: 'x' }, pairs[1]!],
  ])
    assert.throws(
      () => buildEliminationBracket(['a', 'b', 'c', 'd'], 4, invalid),
      TypeError,
    );
});
