import { buildEliminationBracket } from './elimination-engine.js';

export interface GroupQualifier {
  userId: string;
  groupId: string;
  position: number;
  played: number;
  points: number;
  goalDifference: number;
  goalsFor: number;
}

export interface GroupBracket {
  /** Ranked entrants, NOT the flattened order of first-round slots. */
  seedIds: string[];
  firstRound: Array<{ homeSeed: string | null; awaySeed: string | null }>;
  sameGroupPairs: number;
  samePositionPairs: number;
}

function validateIds(ids: readonly string[]): void {
  if (
    ids.some((id) => typeof id !== 'string' || id.trim() === '') ||
    new Set(ids).size !== ids.length
  ) {
    throw new TypeError('Los identificadores deben ser únicos y no vacíos.');
  }
}

/** Input has already been randomized and persisted by the caller. */
export function buildGroupDistribution(ids: readonly string[]): string[][] {
  if (ids.length < 8 || ids.length > 32) {
    throw new RangeError('Los grupos requieren entre 8 y 32 participantes.');
  }
  validateIds(ids);
  const count = Math.ceil(ids.length / 4);
  const minimum = Math.floor(ids.length / count);
  const larger = ids.length % count;
  let offset = 0;
  return Array.from({ length: count }, (_, index) => {
    const size = minimum + (index < larger ? 1 : 0);
    const group = ids.slice(offset, offset + size);
    offset += size;
    return group;
  });
}

function validateQualifiers(
  rows: readonly GroupQualifier[],
  lotOrder: readonly string[],
): Map<string, number> {
  validateIds(rows.map((row) => row.userId));
  validateIds(lotOrder);
  const lots = new Map(lotOrder.map((id, index) => [id, index]));
  const positions = new Set<string>();
  for (const row of rows) {
    const key = JSON.stringify([row.groupId, row.position]);
    if (
      typeof row.groupId !== 'string' ||
      row.groupId.trim() === '' ||
      ![1, 2].includes(row.position) ||
      positions.has(key) ||
      !lots.has(row.userId)
    ) {
      throw new TypeError(
        'Clasificados, puestos o sorteo persistido inválidos.',
      );
    }
    positions.add(key);
    for (const value of [row.played, row.points, row.goalsFor]) {
      if (!Number.isSafeInteger(value) || value < 0) {
        throw new RangeError(
          'Las estadísticas deben ser enteros seguros no negativos.',
        );
      }
    }
    if (!Number.isSafeInteger(row.goalDifference)) {
      throw new RangeError('La diferencia de goles debe ser un entero seguro.');
    }
  }
  return lots;
}

function compareRatio(
  left: GroupQualifier,
  right: GroupQualifier,
  metric: 'points' | 'goalDifference' | 'goalsFor',
): number {
  // BigInt cross products avoid both rounding and unsafe Number multiplication.
  const leftValue = BigInt(left.played === 0 ? 0 : left[metric]);
  const rightValue = BigInt(right.played === 0 ? 0 : right[metric]);
  const difference =
    rightValue * BigInt(left.played || 1) -
    leftValue * BigInt(right.played || 1);
  return difference < 0n ? -1 : difference > 0n ? 1 : 0;
}

/** Only eligible, already classified top-two rows; no standings recalculation. */
export function rankGroupQualifiers(
  rows: readonly GroupQualifier[],
  lotOrder: readonly string[],
): GroupQualifier[] {
  const lots = validateQualifiers(rows, lotOrder);
  return [...rows].sort(
    (left, right) =>
      left.position - right.position ||
      compareRatio(left, right, 'points') ||
      compareRatio(left, right, 'goalDifference') ||
      compareRatio(left, right, 'goalsFor') ||
      lots.get(left.userId)! - lots.get(right.userId)!,
  );
}

interface Matching {
  sameGroupPairs: number;
  samePositionPairs: number;
  pairs: Array<readonly [number, number]>;
}

/**
 * Exact lexicographic matching: same group, then same position, then rank order.
 * Taking the lowest remaining rank and partners in ascending rank makes ties
 * deterministic without relying on input order or generating fresh randomness.
 */
function matchEntrants(entrants: readonly GroupQualifier[]): Matching {
  const memo = new Map<number, Matching>();
  function solve(mask: number): Matching {
    if (mask === 0) {
      return { sameGroupPairs: 0, samePositionPairs: 0, pairs: [] };
    }
    const cached = memo.get(mask);
    if (cached) return cached;
    let first = 0;
    while ((mask & (1 << first)) === 0) first++;
    const remaining = mask ^ (1 << first);
    let best: Matching | undefined;
    for (let partner = first + 1; partner < entrants.length; partner++) {
      if ((remaining & (1 << partner)) === 0) continue;
      const suffix = solve(remaining ^ (1 << partner));
      const left = entrants[first]!;
      const right = entrants[partner]!;
      const candidate: Matching = {
        sameGroupPairs:
          suffix.sameGroupPairs + Number(left.groupId === right.groupId),
        samePositionPairs:
          suffix.samePositionPairs + Number(left.position === right.position),
        pairs: [[first, partner], ...suffix.pairs],
      };
      if (
        !best ||
        candidate.sameGroupPairs < best.sameGroupPairs ||
        (candidate.sameGroupPairs === best.sameGroupPairs &&
          candidate.samePositionPairs < best.samePositionPairs)
      ) {
        best = candidate;
      }
    }
    memo.set(mask, best!);
    return best!;
  }
  return solve((1 << entrants.length) - 1);
}

/**
 * Keeps standard bye recipients/locations and empty branches untouched. Only
 * two-player ties are re-paired. Caller handles zero/one eligible and chooses
 * slots=2 for the two-eligible final; otherwise it supplies the frozen capacity.
 */
export function buildGroupBracket(
  rows: readonly GroupQualifier[],
  lotOrder: readonly string[],
  slots: number,
): GroupBracket {
  if (
    rows.length < 2 ||
    ![2, 4, 8, 16].includes(slots) ||
    slots < rows.length
  ) {
    throw new RangeError(
      'El cuadro requiere al menos dos clasificados y 2, 4, 8 o 16 plazas suficientes.',
    );
  }
  const ranked = rankGroupQualifiers(rows, lotOrder);
  const seedIds = ranked.map((row) => row.userId);
  const firstRound = buildEliminationBracket(seedIds, slots)[0]!.ties.map(
    ({ homeSeed, awaySeed }) => ({ homeSeed, awaySeed }),
  );
  const contested = new Set(
    firstRound.flatMap((tie) =>
      tie.homeSeed !== null && tie.awaySeed !== null
        ? [tie.homeSeed, tie.awaySeed]
        : [],
    ),
  );
  const entrants = ranked.filter((row) => contested.has(row.userId));
  const matching = matchEntrants(entrants);
  let pairIndex = 0;
  for (const tie of firstRound) {
    if (tie.homeSeed === null || tie.awaySeed === null) continue;
    const [home, away] = matching.pairs[pairIndex++]!;
    tie.homeSeed = entrants[home]!.userId;
    tie.awaySeed = entrants[away]!.userId;
  }
  return {
    seedIds,
    firstRound,
    sameGroupPairs: matching.sameGroupPairs,
    samePositionPairs: matching.samePositionPairs,
  };
}
