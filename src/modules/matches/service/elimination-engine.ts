import { randomInt } from 'node:crypto';

export interface EliminationTie {
  /** One-based, unique across the entire bracket. */
  position: number;
  homeSeed: string | null;
  awaySeed: string | null;
  /** Winner of this global tie position, always in the previous round. */
  homeSource: number | null;
  awaySource: number | null;
}

export interface EliminationRound {
  roundNumber: number;
  ties: EliminationTie[];
}

export interface EliminationScore {
  readonly homeGoals: number;
  readonly awayGoals: number;
}

export interface EliminationResolution {
  /** Sides refer to the first leg, not the return leg's venue. */
  winner: 'home' | 'away' | null;
  homeAggregate: number;
  awayAggregate: number;
  needsAdditionalMatch: boolean;
}

function validateSeeds(seeds: readonly string[]): void {
  if (seeds.length < 2 || seeds.length > 64) {
    throw new RangeError('El cuadro requiere entre 2 y 64 participantes.');
  }
  if (seeds.some((seed) => typeof seed !== 'string' || seed.trim() === '')) {
    throw new TypeError('Las siembras deben tener identificadores no vacíos.');
  }
  if (new Set(seeds).size !== seeds.length) {
    throw new TypeError(
      'Las siembras no pueden contener participantes duplicados.',
    );
  }
}

/** Fisher–Yates with unbiased cryptographic randomness; never mutates input. */
export function randomizeEliminationSeeds(seeds: readonly string[]): string[] {
  validateSeeds(seeds);
  const shuffled = [...seeds];
  for (let index = shuffled.length - 1; index > 0; index--) {
    const target = randomInt(index + 1);
    const current = shuffled[index]!;
    shuffled[index] = shuffled[target]!;
    shuffled[target] = current;
  }
  return shuffled;
}

/**
 * Input is already ranked (manual order or randomizeEliminationSeeds output).
 * Standard mirrored seeding keeps seeds 1/2 in opposite halves and gives the
 * missing slots to the best seeds. A first-round tie with exactly one null seed
 * is a bye: advance its sole participant without creating matches or a score.
 * Subsequent rounds contain source references, NOT byes, even with null seeds.
 * Supports 2–64 for reuse; tournament creation enforces its separate 8 minimum.
 */
export function buildEliminationBracket(
  seeds: readonly string[],
  bracketSize?: number,
  firstRoundPairs?: readonly {
    homeSeed: string | null;
    awaySeed: string | null;
  }[],
): EliminationRound[] {
  validateSeeds(seeds);
  const size = bracketSize ?? 2 ** Math.ceil(Math.log2(seeds.length));
  if (![2, 4, 8, 16, 32, 64].includes(size) || size < seeds.length) {
    throw new RangeError(
      'El tamaño del cuadro debe ser una potencia de dos suficiente.',
    );
  }
  let ranking = [1, 2];
  for (let width = 4; width <= size; width *= 2) {
    ranking = ranking.flatMap((seed) => [seed, width + 1 - seed]);
  }

  const rounds: EliminationRound[] = [];
  let position = 1;
  const firstRound: EliminationRound = { roundNumber: 1, ties: [] };
  for (let index = 0; index < size; index += 2) {
    firstRound.ties.push({
      position: position++,
      homeSeed: seeds[ranking[index]! - 1] ?? null,
      awaySeed: seeds[ranking[index + 1]! - 1] ?? null,
      homeSource: null,
      awaySource: null,
    });
  }
  rounds.push(firstRound);
  if (firstRoundPairs) {
    const supplied = firstRoundPairs
      .flatMap((pair) => [pair.homeSeed, pair.awaySeed])
      .filter((id): id is string => id !== null);
    if (
      firstRoundPairs.length !== size / 2 ||
      supplied.length !== seeds.length ||
      new Set(supplied).size !== seeds.length ||
      supplied.some((id) => !seeds.includes(id))
    ) {
      throw new TypeError(
        'Los cruces deben conservar exactamente las siembras y plazas del cuadro.',
      );
    }
    firstRound.ties.forEach((tie, index) => {
      tie.homeSeed = firstRoundPairs[index]!.homeSeed;
      tie.awaySeed = firstRoundPairs[index]!.awaySeed;
    });
  }

  let previous = firstRound;
  while (previous.ties.length > 1) {
    const next: EliminationRound = {
      roundNumber: previous.roundNumber + 1,
      ties: [],
    };
    for (let index = 0; index < previous.ties.length; index += 2) {
      next.ties.push({
        position: position++,
        homeSeed: null,
        awaySeed: null,
        homeSource: previous.ties[index]!.position,
        awaySource: previous.ties[index + 1]!.position,
      });
    }
    rounds.push(next);
    previous = next;
  }
  return rounds;
}

function validateScore(score: EliminationScore): void {
  if (
    !Number.isSafeInteger(score.homeGoals) ||
    !Number.isSafeInteger(score.awayGoals) ||
    score.homeGoals < 0 ||
    score.awayGoals < 0
  ) {
    throw new RangeError('Los goles deben ser enteros no negativos seguros.');
  }
}

/**
 * Pure resolution of two completed legs (including the final). The return leg
 * reverses the first leg's home/away participants. Additional matches use the
 * FIRST leg's orientation: callers must normalize any reversed venue themselves.
 * Drawn additional matches require a repeat, without a fixed limit; the first
 * decisive additional match wins independently of the original aggregate.
 * Rejects impossible histories (extras after resolution or a non-tied aggregate).
 * Confirmation, permissions and match availability belong to the calling service.
 */
export function resolveEliminationSeries(
  firstLeg: EliminationScore,
  returnLeg: EliminationScore,
  additionalMatches: readonly EliminationScore[] = [],
): EliminationResolution {
  validateScore(firstLeg);
  validateScore(returnLeg);
  const homeAggregate = firstLeg.homeGoals + returnLeg.awayGoals;
  const awayAggregate = firstLeg.awayGoals + returnLeg.homeGoals;
  if (
    !Number.isSafeInteger(homeAggregate) ||
    !Number.isSafeInteger(awayAggregate)
  ) {
    throw new RangeError(
      'El marcador global excede el rango de enteros seguros.',
    );
  }
  let winner: EliminationResolution['winner'] =
    homeAggregate === awayAggregate
      ? null
      : homeAggregate > awayAggregate
        ? 'home'
        : 'away';
  for (const match of additionalMatches) {
    if (winner !== null) {
      throw new TypeError(
        'No puede haber partidos adicionales después de resolver la serie.',
      );
    }
    validateScore(match);
    if (match.homeGoals !== match.awayGoals) {
      winner = match.homeGoals > match.awayGoals ? 'home' : 'away';
    }
  }
  return {
    winner,
    homeAggregate,
    awayAggregate,
    needsAdditionalMatch: winner === null,
  };
}
