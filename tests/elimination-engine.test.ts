import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildEliminationBracket,
  randomizeEliminationSeeds,
  resolveEliminationSeries,
} from '../src/modules/matches/service/elimination-engine.js';

const seedsFor = (size: number): string[] =>
  Array.from({ length: size }, (_, index) => `seed-${index + 1}`);
const score = (homeGoals: number, awayGoals: number) => ({
  homeGoals,
  awayGoals,
});

for (let size = 2; size <= 64; size++) {
  test(`eliminación: cuadro completo de ${size}, byes, fuentes y siembras separadas`, () => {
    const seeds = Object.freeze(seedsFor(size));
    const rounds = buildEliminationBracket(seeds);
    const capacity = 2 ** Math.ceil(Math.log2(size));
    assert.equal(rounds.length, Math.log2(capacity));
    assert.equal(rounds.at(-1)!.ties.length, 1);
    const first = rounds[0]!.ties;
    const entrants = first
      .flatMap((tie) => [tie.homeSeed, tie.awaySeed])
      .filter((id) => id !== null);
    assert.equal(new Set(entrants).size, size);
    assert.deepEqual([...entrants].sort(), [...seeds].sort());
    const byes = first.filter(
      (tie) => tie.homeSeed === null || tie.awaySeed === null,
    );
    assert.equal(byes.length, capacity - size);
    assert.deepEqual(
      byes.map((tie) => tie.homeSeed ?? tie.awaySeed).sort(),
      seeds.slice(0, capacity - size).sort(),
    );
    assert.ok(
      first.every((tie) => tie.homeSeed !== null || tie.awaySeed !== null),
    );
    assert.ok(
      first.every((tie) => tie.homeSource === null && tie.awaySource === null),
    );
    const slots = first.flatMap((tie) => [tie.homeSeed, tie.awaySeed]);
    assert.ok(slots.indexOf('seed-1') < capacity / 2);
    assert.ok(slots.indexOf('seed-2') >= capacity / 2);
    let nextPosition = 1;
    for (const [index, round] of rounds.entries()) {
      assert.equal(round.roundNumber, index + 1);
      assert.equal(round.ties.length, capacity / 2 ** (index + 1));
      for (const tie of round.ties) assert.equal(tie.position, nextPosition++);
      if (index > 0) {
        assert.deepEqual(
          round.ties.flatMap((tie) => [tie.homeSource, tie.awaySource]),
          rounds[index - 1]!.ties.map((tie) => tie.position),
        );
        assert.ok(
          round.ties.every(
            (tie) => tie.homeSeed === null && tie.awaySeed === null,
          ),
        );
      }
    }
    assert.equal(nextPosition - 1, capacity - 1);
    assert.equal(capacity - 1 - byes.length, size - 1);
    assert.deepEqual(buildEliminationBracket(seeds), rounds);
    assert.deepEqual(seeds, seedsFor(size));
    const randomized = randomizeEliminationSeeds(seeds);
    assert.notEqual(randomized, seeds);
    assert.deepEqual(randomized.sort(), [...seeds].sort());
  });
}

test('eliminación: siembra estándar manual de ocho, sin alterar el orden recibido', () => {
  assert.deepEqual(
    buildEliminationBracket(seedsFor(8))[0]!.ties.map((tie) => [
      tie.homeSeed,
      tie.awaySeed,
    ]),
    [
      ['seed-1', 'seed-8'],
      ['seed-4', 'seed-5'],
      ['seed-2', 'seed-7'],
      ['seed-3', 'seed-6'],
    ],
  );
});

test('eliminación: rechaza tamaños, identificadores vacíos y duplicados', () => {
  for (const seeds of [
    [],
    ['a'],
    seedsFor(65),
    ['a', 'a'],
    ['a', ''],
    ['a', '  '],
  ]) {
    assert.throws(() => buildEliminationBracket(seeds));
    assert.throws(() => randomizeEliminationSeeds(seeds));
  }
});

test('eliminación: global invierte la vuelta y permite remontadas, sin gol visitante', () => {
  assert.deepEqual(resolveEliminationSeries(score(3, 0), score(2, 0)), {
    winner: 'home',
    homeAggregate: 3,
    awayAggregate: 2,
    needsAdditionalMatch: false,
  });
  assert.equal(
    resolveEliminationSeries(score(3, 0), score(4, 0)).winner,
    'away',
  );
  assert.deepEqual(resolveEliminationSeries(score(2, 1), score(1, 0)), {
    winner: null,
    homeAggregate: 2,
    awayAggregate: 2,
    needsAdditionalMatch: true,
  });
  assert.equal(
    resolveEliminationSeries(score(0, 1), score(0, 2)).winner,
    'home',
  );
});

test('eliminación: empates adicionales se repiten y el decisivo no se suma al global', () => {
  const draws = Array.from({ length: 100 }, () => Object.freeze(score(3, 3)));
  assert.equal(
    resolveEliminationSeries(score(0, 0), score(0, 0), draws)
      .needsAdditionalMatch,
    true,
  );
  for (const [decisive, winner] of [
    [score(1, 0), 'home'],
    [score(0, 1), 'away'],
  ] as const) {
    assert.deepEqual(
      resolveEliminationSeries(score(2, 1), score(1, 0), [...draws, decisive]),
      {
        winner,
        homeAggregate: 2,
        awayAggregate: 2,
        needsAdditionalMatch: false,
      },
    );
  }
});

test('eliminación: global exhaustivo 0–4 goles y simetría de participantes', () => {
  for (let firstHome = 0; firstHome <= 4; firstHome++) {
    for (let firstAway = 0; firstAway <= 4; firstAway++) {
      for (let returnHome = 0; returnHome <= 4; returnHome++) {
        for (let returnAway = 0; returnAway <= 4; returnAway++) {
          const result = resolveEliminationSeries(
            score(firstHome, firstAway),
            score(returnHome, returnAway),
          );
          const difference = firstHome + returnAway - firstAway - returnHome;
          assert.equal(
            result.winner,
            difference === 0 ? null : difference > 0 ? 'home' : 'away',
          );
          assert.equal(result.needsAdditionalMatch, difference === 0);
          const reversed = resolveEliminationSeries(
            score(firstAway, firstHome),
            score(returnAway, returnHome),
          );
          assert.equal(reversed.homeAggregate, result.awayAggregate);
          assert.equal(reversed.awayAggregate, result.homeAggregate);
          assert.equal(
            reversed.winner,
            result.winner === null
              ? null
              : result.winner === 'home'
                ? 'away'
                : 'home',
          );
        }
      }
    }
  }
});

test('eliminación: resolver no muta marcadores ni historial', () => {
  const first = Object.freeze(score(1, 1));
  const second = Object.freeze(score(1, 1));
  const extras = Object.freeze([
    Object.freeze(score(0, 0)),
    Object.freeze(score(0, 1)),
  ]);
  const before = structuredClone({ first, second, extras });
  resolveEliminationSeries(first, second, extras);
  assert.deepEqual({ first, second, extras }, before);
});

test('eliminación: rechaza goles inválidos, overflow e historiales ya resueltos', () => {
  for (const invalid of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    for (const bad of [score(invalid, 0), score(0, invalid)]) {
      assert.throws(
        () => resolveEliminationSeries(bad, score(0, 0)),
        RangeError,
      );
      assert.throws(
        () => resolveEliminationSeries(score(0, 0), bad),
        RangeError,
      );
      assert.throws(
        () => resolveEliminationSeries(score(0, 0), score(0, 0), [bad]),
        RangeError,
      );
    }
  }
  assert.throws(
    () =>
      resolveEliminationSeries(score(Number.MAX_SAFE_INTEGER, 0), score(0, 1)),
    RangeError,
  );
  assert.throws(
    () => resolveEliminationSeries(score(1, 0), score(0, 0), [score(0, 0)]),
    TypeError,
  );
  assert.throws(
    () =>
      resolveEliminationSeries(score(0, 0), score(0, 0), [
        score(1, 0),
        score(0, 0),
      ]),
    TypeError,
  );
});
