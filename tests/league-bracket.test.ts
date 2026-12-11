import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildEliminationBracket } from '../src/modules/matches/service/elimination-engine.js';

test('Liga: el cuadro conserva las ocho plazas con tres elegibles y favorece las mejores siembras', () => {
  const rounds = buildEliminationBracket(['first', 'second', 'third'], 8);
  assert.equal(rounds.length, 3);
  assert.equal(rounds[0]!.ties.length, 4);
  assert.deepEqual(
    rounds[0]!.ties.map((t) => [t.homeSeed, t.awaySeed]),
    [
      ['first', null],
      [null, null],
      ['second', null],
      ['third', null],
    ],
  );
  assert.equal(rounds[2]!.ties.length, 1);
});

test('Liga: cinco elegibles en ocho plazas otorgan tres pases a las mejores siembras', () => {
  const ties = buildEliminationBracket(['1', '2', '3', '4', '5'], 8)[0]!.ties;
  assert.deepEqual(
    ties.filter((t) => t.awaySeed === null).map((t) => t.homeSeed),
    ['1', '2', '3'],
  );
});

test('Liga: dos elegibles reutilizan directamente la final y se rechazan tamaños incompatibles', () => {
  assert.equal(buildEliminationBracket(['1', '2'], 2).length, 1);
  for (const size of [0, 3, 6, 128, 1.5])
    assert.throws(() => buildEliminationBracket(['1', '2'], size), RangeError);
  assert.throws(() => buildEliminationBracket(['1', '2', '3'], 2), RangeError);
});
