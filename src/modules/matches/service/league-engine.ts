export interface LeagueRound {
  roundNumber: number;
  matches: Array<{ homeId: string; awayId: string }>;
  restingIds: string[];
}

export interface LeagueGame {
  homeId: string;
  awayId: string;
  homeGoals: number;
  awayGoals: number;
}

export interface LeagueStanding {
  userId: string;
  played: number;
  won: number;
  drawn: number;
  lost: number;
  goalsFor: number;
  goalsAgainst: number;
  goalDifference: number;
  points: number;
}

function validateIds(ids: readonly string[]): void {
  if (ids.some((id) => typeof id !== 'string' || id.trim() === '')) {
    throw new TypeError(
      'Los participantes deben tener identificadores no vacíos.',
    );
  }
  if (new Set(ids).size !== ids.length) {
    throw new TypeError('Los participantes no pueden estar duplicados.');
  }
}

/** Circle method. The null slot is a rest, never a match or a scored bye. */
export function buildLeagueSchedule(ids: readonly string[]): LeagueRound[] {
  if (ids.length < 8 || ids.length > 20) {
    throw new RangeError('La liga requiere entre 8 y 20 participantes.');
  }
  return buildRoundRobinSchedule(ids);
}

/** The same circle engine for regular groups, without relaxing League's range. */
export function buildGroupSchedule(ids: readonly string[]): LeagueRound[] {
  if (ids.length !== 3 && ids.length !== 4) {
    throw new RangeError(
      'Los grupos requieren 3 o 4 participantes al iniciar.',
    );
  }
  return buildRoundRobinSchedule(ids);
}

function buildRoundRobinSchedule(ids: readonly string[]): LeagueRound[] {
  validateIds(ids);
  const rotation: Array<string | null> = [...ids];
  if (rotation.length % 2 !== 0) rotation.push(null);
  const rounds: LeagueRound[] = [];
  for (let roundNumber = 1; roundNumber < rotation.length; roundNumber++) {
    const round: LeagueRound = { roundNumber, matches: [], restingIds: [] };
    for (let index = 0; index < rotation.length / 2; index++) {
      const left = rotation[index]!;
      const right = rotation[rotation.length - 1 - index]!;
      if (left === null || right === null) {
        round.restingIds.push((left ?? right)!);
      } else {
        const reverse = (roundNumber + index) % 2 === 0;
        round.matches.push({
          homeId: reverse ? right : left,
          awayId: reverse ? left : right,
        });
      }
    }
    rounds.push(round);
    rotation.splice(1, 0, rotation.pop()!);
  }
  return rounds;
}

function total(
  ids: readonly string[],
  games: readonly LeagueGame[],
): LeagueStanding[] {
  const rows = new Map<string, LeagueStanding>(
    ids.map((userId) => [
      userId,
      {
        userId,
        played: 0,
        won: 0,
        drawn: 0,
        lost: 0,
        goalsFor: 0,
        goalsAgainst: 0,
        goalDifference: 0,
        points: 0,
      },
    ]),
  );
  for (const game of games) {
    const home = rows.get(game.homeId);
    const away = rows.get(game.awayId);
    if (!home || !away) continue;
    home.played++;
    away.played++;
    home.goalsFor += game.homeGoals;
    home.goalsAgainst += game.awayGoals;
    away.goalsFor += game.awayGoals;
    away.goalsAgainst += game.homeGoals;
    if (game.homeGoals === game.awayGoals) {
      home.drawn++;
      away.drawn++;
      home.points++;
      away.points++;
    } else {
      const winner = game.homeGoals > game.awayGoals ? home : away;
      const loser = winner === home ? away : home;
      winner.won++;
      winner.points += 3;
      loser.lost++;
    }
  }
  return [...rows.values()].map((row) => ({
    ...row,
    goalDifference: row.goalsFor - row.goalsAgainst,
  }));
}

function compare(left: LeagueStanding, right: LeagueStanding): number {
  return (
    right.points - left.points ||
    right.goalDifference - left.goalDifference ||
    right.goalsFor - left.goalsFor
  );
}

function split(rows: LeagueStanding[]): LeagueStanding[][] {
  const groups: LeagueStanding[][] = [];
  for (const row of rows.sort(compare)) {
    const last = groups.at(-1);
    if (last && compare(last[0]!, row) === 0) last.push(row);
    else groups.push([row]);
  }
  return groups;
}

/**
 * games must contain only confirmed regular-phase results (caller responsibility).
 * ids are currently eligible players; all games involving anyone else are ignored.
 * lotOrder is an externally persisted/audited permutation, best position first.
 * Ranking supports any active count, including empty tables and groups of 3/4.
 */
export function rankLeague(
  ids: readonly string[],
  games: readonly LeagueGame[],
  lotOrder: readonly string[],
): LeagueStanding[] {
  validateIds(ids);
  validateIds(lotOrder);
  const eligible = new Set(ids);
  if (
    lotOrder.length !== ids.length ||
    lotOrder.some((id) => !eligible.has(id))
  ) {
    throw new TypeError(
      'El sorteo debe ser una permutación de los participantes activos.',
    );
  }
  const activeGames = games.filter(
    (game) => eligible.has(game.homeId) && eligible.has(game.awayId),
  );
  for (const game of activeGames) {
    if (game.homeId === game.awayId)
      throw new TypeError('Un participante no puede jugar contra sí mismo.');
    if (
      ![game.homeGoals, game.awayGoals].every(
        (goals) => Number.isSafeInteger(goals) && goals >= 0,
      )
    ) {
      throw new RangeError(
        'Los marcadores deben ser enteros no negativos seguros.',
      );
    }
  }
  const lot = new Map(lotOrder.map((id, index) => [id, index]));
  const resolve = (tiedIds: string[]): string[] => {
    if (tiedIds.length < 2) return tiedIds;
    const groups = split(total(tiedIds, activeGames));
    // Reapply direct results only after a strict reduction: recursion terminates.
    if (groups.length === 1)
      return [...tiedIds].sort((a, b) => lot.get(a)! - lot.get(b)!);
    return groups.flatMap((group) => resolve(group.map((row) => row.userId)));
  };
  const overall = total(ids, activeGames);
  const byId = new Map(overall.map((row) => [row.userId, row]));
  return split(overall).flatMap((group) =>
    resolve(group.map((row) => row.userId)).map((id) => byId.get(id)!),
  );
}
