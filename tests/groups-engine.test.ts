import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildEliminationBracket } from '../src/modules/matches/service/elimination-engine.js';
import {
  buildGroupBracket,
  buildGroupDistribution,
  rankGroupQualifiers,
  type GroupQualifier,
} from '../src/modules/matches/service/groups-engine.js';

const idsFor = (size: number): string[] =>
  Array.from({ length: size }, (_, index) => `user-${index}`);
const qualifier = (
  userId: string,
  groupId = userId,
  position = 1,
  overrides: Partial<GroupQualifier> = {},
): GroupQualifier => ({
  userId,
  groupId,
  position,
  played: 3,
  points: 3,
  goalDifference: 0,
  goalsFor: 3,
  ...overrides,
});
const lotFor = (rows: readonly GroupQualifier[]): string[] =>
  rows.map((row) => row.userId);
const frozen = (rows: GroupQualifier[]): readonly GroupQualifier[] =>
  Object.freeze(rows.map((row) => Object.freeze(row)));

for (let size = 8; size <= 32; size++) {
  test(`grupos: distribución exhaustiva ${size}, mínima, equilibrada e inmutable`, () => {
    const ids = Object.freeze(idsFor(size));
    const groups = buildGroupDistribution(ids);
    assert.equal(groups.length, Math.ceil(size / 4));
    assert.deepEqual(groups.flat(), ids);
    assert.ok(groups.every((group) => group.length >= 3 && group.length <= 4));
    const sizes = groups.map((group) => group.length);
    assert.ok(Math.max(...sizes) - Math.min(...sizes) <= 1);
    assert.deepEqual(buildGroupDistribution(ids), groups);
    assert.deepEqual(ids, idsFor(size));
  });
}

test('grupos: 12 y 24 forman tres y seis grupos de cuatro, no cuatro y ocho de tres', () => {
  for (const size of [12, 24]) {
    assert.deepEqual(
      buildGroupDistribution(idsFor(size)).map((group) => group.length),
      Array.from({ length: size / 4 }, () => 4),
    );
  }
});

test('grupos: rechaza participantes fuera de rango, vacíos y duplicados', () => {
  for (const ids of [
    idsFor(7),
    idsFor(33),
    [...idsFor(7), 'user-0'],
    [...idsFor(7), '  '],
  ]) {
    assert.throws(() => buildGroupDistribution(ids));
  }
});

test('grupos: normaliza por PJ computables; dos partidos superan tres sin usar totales', () => {
  const rows = frozen([
    qualifier('three', 'A', 1, {
      played: 3,
      points: 7,
      goalDifference: 9,
      goalsFor: 12,
    }),
    qualifier('two', 'B', 1, {
      played: 2,
      points: 6,
      goalDifference: 1,
      goalsFor: 2,
    }),
    qualifier('runner', 'C', 2, { played: 2, points: 6, goalsFor: 100 }),
  ]);
  assert.deepEqual(
    rankGroupQualifiers(rows, lotFor(rows)).map((row) => row.userId),
    ['two', 'three', 'runner'],
  );
});

test('grupos: DG y GF normalizados, DG negativa y cero PJ como ratios cero', () => {
  const rows = frozen([
    qualifier('negative', 'A', 1, { played: 2, points: 0, goalDifference: -1 }),
    qualifier('zero', 'B', 1, {
      played: 0,
      points: 0,
      goalDifference: 0,
      goalsFor: 0,
    }),
    qualifier('less-negative', 'C', 1, {
      played: 3,
      points: 0,
      goalDifference: -1,
    }),
  ]);
  assert.deepEqual(
    rankGroupQualifiers(rows, lotFor(rows)).map((row) => row.userId),
    ['zero', 'less-negative', 'negative'],
  );
  const goalRows = [
    qualifier('three', 'A', 1, {
      played: 3,
      points: 3,
      goalDifference: 3,
      goalsFor: 8,
    }),
    qualifier('two', 'B', 1, {
      played: 2,
      points: 2,
      goalDifference: 2,
      goalsFor: 6,
    }),
  ];
  assert.equal(
    rankGroupQualifiers(goalRows, lotFor(goalRows))[0]!.userId,
    'two',
  );
});

test('grupos: racional exacto con productos mayores al entero seguro y floats indistinguibles', () => {
  const maximum = Number.MAX_SAFE_INTEGER;
  // Both quotients round to the same Number; the second fraction is larger.
  const rows = [
    qualifier('lower', 'A', 1, { points: maximum - 2, played: maximum - 1 }),
    qualifier('higher', 'B', 1, { points: maximum - 1, played: maximum }),
  ];
  assert.equal(
    rows[0]!.points / rows[0]!.played,
    rows[1]!.points / rows[1]!.played,
  );
  assert.deepEqual(
    rankGroupQualifiers(rows, lotFor(rows)).map((row) => row.userId),
    ['higher', 'lower'],
  );
});

test('grupos: igualdad racional usa sorteo persistido, sin depender del orden de entrada', () => {
  const rows = frozen([
    qualifier('a', 'A', 1, {
      played: 2,
      points: 2,
      goalDifference: 2,
      goalsFor: 4,
    }),
    qualifier('b', 'B', 1, {
      played: 3,
      points: 3,
      goalDifference: 3,
      goalsFor: 6,
    }),
  ]);
  const lot = Object.freeze(['withdrawn', 'b', 'a']);
  assert.deepEqual(
    rankGroupQualifiers(rows, lot).map((row) => row.userId),
    ['b', 'a'],
  );
  assert.deepEqual(
    rankGroupQualifiers([...rows].reverse(), lot),
    rankGroupQualifiers(rows, lot),
  );
});

test('grupos: valida sorteo completo único, puestos top2 y estadísticas enteras', () => {
  const a = qualifier('a');
  for (const lot of [[], ['a', 'a'], ['a', '']]) {
    assert.throws(() => rankGroupQualifiers([a], lot));
  }
  for (const override of [
    { played: -1 },
    { points: 0.5 },
    { goalsFor: NaN },
    { goalDifference: Infinity },
    { points: Number.MAX_SAFE_INTEGER + 1 },
    { position: 3 },
    { groupId: '' },
  ]) {
    assert.throws(() => rankGroupQualifiers([{ ...a, ...override }], ['a']));
  }
  assert.throws(() => rankGroupQualifiers([a, a], ['a']));
  assert.throws(() =>
    rankGroupQualifiers([a, qualifier('b', 'a')], ['a', 'b']),
  );
});

function allQualifiers(groups: number): GroupQualifier[] {
  return Array.from({ length: groups }, (_, group) => [
    qualifier(`${group}-first`, `${group}`, 1),
    qualifier(`${group}-second`, `${group}`, 2),
  ]).flat();
}

/** Independent exhaustive oracle (no memoization/greedy matching). */
function bruteCost(rows: readonly GroupQualifier[]): number {
  if (rows.length === 0) return 0;
  const first = rows[0]!;
  let best = Infinity;
  for (let index = 1; index < rows.length; index++) {
    const partner = rows[index]!;
    const cost =
      Number(first.groupId === partner.groupId) * 100 +
      Number(first.position === partner.position);
    best = Math.min(
      best,
      cost +
        bruteCost(
          rows.filter((_, current) => current !== 0 && current !== index),
        ),
    );
  }
  return best;
}

function checkBracket(rows: readonly GroupQualifier[], slots: number): void {
  const lot = Object.freeze(lotFor(rows));
  const snapshot = structuredClone(rows);
  const result = buildGroupBracket(rows, lot, slots);
  const ranked = rankGroupQualifiers(rows, lot);
  assert.deepEqual(
    result.seedIds,
    ranked.map((row) => row.userId),
  );
  const standard = buildEliminationBracket(result.seedIds, slots)[0]!.ties;
  const actualIds = result.firstRound
    .flatMap((tie) => [tie.homeSeed, tie.awaySeed])
    .filter((id) => id !== null);
  assert.deepEqual(actualIds.sort(), [...result.seedIds].sort());
  const contested: string[] = [];
  for (const [index, tie] of standard.entries()) {
    const actual = result.firstRound[index]!;
    if (tie.homeSeed === null || tie.awaySeed === null) {
      assert.deepEqual(actual, {
        homeSeed: tie.homeSeed,
        awaySeed: tie.awaySeed,
      });
    } else {
      assert.notEqual(actual.homeSeed, null);
      assert.notEqual(actual.awaySeed, null);
      contested.push(tie.homeSeed, tie.awaySeed);
    }
  }
  let groupCount = 0;
  let positionCount = 0;
  for (const tie of result.firstRound) {
    if (tie.homeSeed === null || tie.awaySeed === null) continue;
    const home = rows.find((row) => row.userId === tie.homeSeed)!;
    const away = rows.find((row) => row.userId === tie.awaySeed)!;
    groupCount += Number(home.groupId === away.groupId);
    positionCount += Number(home.position === away.position);
  }
  assert.equal(result.sameGroupPairs, groupCount);
  assert.equal(result.samePositionPairs, positionCount);
  if (contested.length <= 8) {
    assert.equal(
      groupCount * 100 + positionCount,
      bruteCost(rows.filter((row) => contested.includes(row.userId))),
    );
  }
  assert.deepEqual(buildGroupBracket([...rows].reverse(), lot, slots), result);
  assert.deepEqual(rows, snapshot);
}

test('grupos: retiros, óptimo global y byes reservados en todos los subconjuntos de ocho', () => {
  const complete = allQualifiers(4);
  for (let mask = 0; mask < 1 << complete.length; mask++) {
    const rows = frozen(complete.filter((_, index) => mask & (1 << index)));
    if (rows.length < 2) continue;
    checkBracket(rows, rows.length === 2 ? 2 : 8);
  }
});

test('grupos: mismo grupo prima sobre puesto opuesto y respeta byes con tres grupos', () => {
  const rows = frozen(allQualifiers(3));
  const result = buildGroupBracket(rows, lotFor(rows), 8);
  assert.equal(result.sameGroupPairs, 0);
  checkBracket(rows, 8);
  const full = buildGroupBracket(rows, lotFor(rows), 16);
  assert.equal(full.sameGroupPairs, 0);
  // Eight entrants give six contested rows after the first two receive byes.
  const difficult = frozen(allQualifiers(4));
  checkBracket(difficult, 8);
  assert.equal(
    buildGroupBracket(difficult, lotFor(difficult), 8).samePositionPairs,
    0,
  );
  checkBracket(
    frozen([
      qualifier('a1', 'A', 1),
      qualifier('a2', 'A', 2),
      qualifier('b1', 'B', 1),
      qualifier('c1', 'C', 1),
    ]),
    4,
  );
});

test('grupos: DP mejora un greedy local que dejaría el último cruce del mismo grupo', () => {
  const rows = frozen(allQualifiers(4));
  const lot = Object.freeze([
    '0-first',
    '1-first',
    '2-first',
    '3-first',
    '1-second',
    '2-second',
    '0-second',
    '3-second',
  ]);
  const remaining = rankGroupQualifiers(rows, lot);
  let greedyGroupPairs = 0;
  while (remaining.length > 0) {
    const home = remaining.shift()!;
    let partnerIndex = 0;
    let bestCost = Infinity;
    for (const [index, away] of remaining.entries()) {
      const cost =
        Number(home.groupId === away.groupId) * 100 +
        Number(home.position === away.position);
      if (cost < bestCost) {
        bestCost = cost;
        partnerIndex = index;
      }
    }
    const [away] = remaining.splice(partnerIndex, 1);
    greedyGroupPairs += Number(home.groupId === away!.groupId);
  }
  assert.equal(greedyGroupPairs, 1);
  const actual = buildGroupBracket(rows, lot, 8);
  assert.equal(actual.sameGroupPairs, 0);
  assert.equal(actual.samePositionPairs, 0);
  assert.deepEqual(buildGroupBracket([...rows].reverse(), lot, 8), actual);
});

test('grupos: 3 elegibles/16 plazas conserva ramas completamente vacías estándar', () => {
  const rows = frozen(allQualifiers(3).slice(0, 3));
  checkBracket(rows, 16);
  const result = buildGroupBracket(rows, lotFor(rows), 16);
  assert.equal(
    result.firstRound.filter(
      (tie) => tie.homeSeed === null && tie.awaySeed === null,
    ).length,
    5,
  );
});

test('grupos: 16 clasificados sin colisiones; 12 clasificados priorizan primeros para byes', () => {
  for (const groups of [6, 8]) {
    const rows = frozen(allQualifiers(groups));
    checkBracket(rows, 16);
    const result = buildGroupBracket(rows, lotFor(rows), 16);
    assert.equal(result.sameGroupPairs, 0);
    assert.equal(result.samePositionPairs, groups === 6 ? 2 : 0);
    const byes = result.firstRound.filter(
      (tie) => tie.homeSeed === null || tie.awaySeed === null,
    );
    assert.deepEqual(
      byes.map((tie) => tie.homeSeed ?? tie.awaySeed).sort(),
      result.seedIds.slice(0, 16 - rows.length).sort(),
    );
    assert.ok(
      byes.every(
        (tie) =>
          rows.find((row) => row.userId === (tie.homeSeed ?? tie.awaySeed))!
            .position === 1,
      ),
    );
  }
});

test('grupos: rechaza menos de dos elegibles y capacidad insuficiente/no potencia/hasta 16', () => {
  for (const rows of [[], [qualifier('a')]]) {
    assert.throws(() => buildGroupBracket(rows, lotFor(rows), 4), RangeError);
  }
  const rows = allQualifiers(3);
  for (const slots of [0, 2, 4, 6, 32, NaN, Infinity]) {
    assert.throws(
      () => buildGroupBracket(rows, lotFor(rows), slots),
      RangeError,
    );
  }
});
