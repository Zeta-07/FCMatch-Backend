import type { PoolClient } from 'pg';
import { createHash, randomBytes } from 'node:crypto';
import { ApiError } from '../../../shared/errors/api-error.js';
import type { BrowserContext } from '../../../shared/types/browser-context.js';
import type { DeletionCoordinator } from '../../../shared/types/deletion-coordinator.js';
import {
  createEvidenceKey,
  validateEvidenceImages,
  type EvidenceStorage,
  type EvidenceImageInput,
} from '../../../shared/storage/evidence.js';
import type { SessionsService } from '../../users/service/sessions.js';
import type { TournamentsService } from '../../tournaments/service/tournaments.js';
import {
  emit,
  emitPhaseStarted,
  refreshReportNotification,
} from '../../notifications/service/notifications.js';
import { MatchesRepository } from '../repository/matches.js';
import { GroupsRepository } from '../repository/groups.js';
import {
  buildGroupDistribution,
  buildGroupBracket,
  rankGroupQualifiers,
  type GroupQualifier,
} from './groups-engine.js';
import {
  buildEliminationBracket,
  randomizeEliminationSeeds,
  resolveEliminationSeries,
} from './elimination-engine.js';
import type { MatchQuery, MatchRow, Score } from '../types.js';
import {
  buildLeagueSchedule,
  buildGroupSchedule,
  rankLeague,
} from './league-engine.js';

const conflict = (
  message = 'El estado o la versión del partido ha cambiado.',
) => new ApiError(409, 'MATCH_STATE_CONFLICT', message);
const forbidden = () =>
  new ApiError(
    403,
    'FORBIDDEN',
    'No tienes permiso para realizar esta acción.',
  );
const missing = () => new ApiError(404, 'NOT_FOUND', 'Recurso no encontrado.');
const invalid = () =>
  new ApiError(422, 'VALIDATION_ERROR', 'Los datos no son válidos.');

export class MatchesService {
  private readonly groupsRepo = new GroupsRepository();
  private deletionCoordinator: DeletionCoordinator | null = null;
  constructor(
    private readonly repo: MatchesRepository,
    private readonly sessions: SessionsService,
    private readonly tournaments: TournamentsService,
    private readonly storage: EvidenceStorage | null,
  ) {}

  setDeletionCoordinator(coordinator: DeletionCoordinator | null) {
    this.deletionCoordinator = coordinator;
  }

  private async deleteWithCoordination(key: string): Promise<void> {
    const storage = this.storage!;
    let claim: { token: string } | null = null;
    if (this.deletionCoordinator) {
      try {
        claim = await this.deletionCoordinator.claimForDelete(key);
      } catch {
        console.error(
          'No se pudo persistir la coordinación de borrado de evidencia; prevalece el borrado ordinario.',
        );
      }
    }
    await storage.delete(key);
    if (this.deletionCoordinator && claim) {
      try {
        await this.deletionCoordinator.markDeleted(key, claim.token);
      } catch {
        console.error(
          'No se pudo confirmar la coordinación de borrado de evidencia.',
        );
      }
    }
  }

  private async safe<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(
        503,
        'SERVICE_UNAVAILABLE',
        'El servicio no está disponible. Inténtalo más tarde.',
      );
    }
  }
  private async context(
    c: PoolClient,
    id: string,
    actor?: string,
    lock = true,
  ) {
    const tournament = await this.tournaments.competitionContext(c, id, lock);
    const members = await this.repo.participants(c, id);
    const member = members.find((m) => m.user_id === actor);
    const moderator =
      !!member &&
      member.status === 'active' &&
      (member.is_collaborator || actor === tournament.organizer_id);
    return { tournament, members, member, moderator };
  }
  private async locked(c: PoolClient, id: string, actor: string | null) {
    const first = await this.repo.match(c, id);
    if (!first) throw missing();
    const ctx = await this.context(c, first.tournament_id, actor ?? undefined);
    const match = (await this.repo.match(c, id))!;
    if (ctx.tournament.status !== 'in_progress')
      throw conflict('El torneo no está en curso.');
    return { ...ctx, match };
  }
  private score(score: Score) {
    if (
      !Number.isInteger(score.homeScore) ||
      !Number.isInteger(score.awayScore) ||
      score.homeScore < 0 ||
      score.awayScore < 0 ||
      score.homeScore > 999 ||
      score.awayScore > 999
    )
      throw invalid();
  }
  private player(m: MatchRow, actor: string) {
    if (actor !== m.home_id && actor !== m.away_id) throw forbidden();
  }
  private actionable(match: MatchRow) {
    if (match.status === 'blocked')
      throw new ApiError(
        409,
        'MATCH_BLOCKED',
        'Este partido todavía está bloqueado. Deben completarse y confirmarse los partidos previos que lo habilitan. Puedes consultar su información mientras esperas.',
      );
  }
  private async reportVersion(c: PoolClient, match: MatchRow, version: number) {
    const report = await this.repo.report(c, match.id);
    if (!report || report.version !== version) throw conflict();
    return report;
  }
  private async notify(
    c: PoolClient,
    m: MatchRow,
    type:
      | 'match_created'
      | 'result_reported'
      | 'result_confirmed'
      | 'match_disputed',
    key: string,
    recipients: string[],
  ) {
    await emit(c, {
      eventKey: key,
      type,
      target: { kind: 'match', id: m.id },
      recipientIds: recipients,
    });
  }
  private moderators(ctx: Awaited<ReturnType<MatchesService['context']>>) {
    return ctx.members
      .filter(
        (m) =>
          m.status === 'active' &&
          (m.is_collaborator || m.user_id === ctx.tournament.organizer_id),
      )
      .map((m) => m.user_id);
  }

  async seeding(
    access: string,
    context: BrowserContext,
    id: string,
    input: { mode: 'random' | 'manual'; memberIds?: string[] | undefined },
  ) {
    return this.safe(() =>
      this.sessions.authorized(access, context, async (c, user) => {
        const ctx = await this.context(c, id, user.id);
        if (ctx.tournament.organizer_id !== user.id) throw forbidden();
        if (
          ctx.tournament.status !== 'open' ||
          ctx.tournament.format !== 'knockout'
        )
          throw conflict();
        const players = ctx.members.filter(
          (m) => m.is_participant && m.status === 'active',
        );
        if (players.length < 2) throw invalid();
        let ids: string[];
        if (input.mode === 'random') {
          if (input.memberIds !== undefined) throw invalid();
          ids = randomizeEliminationSeeds(players.map((m) => m.user_id));
        } else {
          if (
            !input.memberIds ||
            input.memberIds.length !== players.length ||
            new Set(input.memberIds).size !== players.length
          )
            throw invalid();
          ids = input.memberIds.map((id) => {
            const m = players.find((m) => m.id === id);
            if (!m) throw invalid();
            return m.user_id;
          });
        }
        await this.repo.seed(c, id, ids);
        return {
          mode: input.mode,
          memberIds: ids.map(
            (uid) => players.find((m) => m.user_id === uid)!.id,
          ),
        };
      }),
    );
  }
  // Called only by the tournament service after owner authorization, under its parent lock.
  async start(c: PoolClient, id: string, actor: string) {
    const ctx = await this.context(c, id, actor);
    if (ctx.tournament.format === 'groups') {
      await this.startGroups(c, id, actor);
      return;
    }
    if (ctx.tournament.format === 'league') {
      await this.startLeague(c, id, actor);
      return;
    }
    if (
      ctx.tournament.format !== 'knockout' ||
      ctx.tournament.status !== 'open'
    )
      throw conflict();
    const players = ctx.members.filter(
      (m) => m.status === 'active' && m.is_participant,
    );
    if (
      players.length < 8 ||
      players.length > 64 ||
      players.length > ctx.tournament.max_participants!
    )
      throw invalid();
    const manual =
      players.every((m) => m.seed !== null) &&
      new Set(players.map((m) => m.seed)).size === players.length;
    if (!manual && players.some((m) => m.seed !== null))
      throw conflict(
        'La inscripción cambió. Actualiza la siembra antes de iniciar.',
      );
    const ids = manual
      ? players.map((m) => m.user_id)
      : randomizeEliminationSeeds(players.map((m) => m.user_id));
    await this.repo.seed(c, id, ids);
    const stage = await this.createBracket(c, id, ids);
    await this.repo.start(c, id);
    await emitPhaseStarted(c, {
      tournamentId: id,
      phaseId: stage,
      moderatorIds: this.moderators(ctx),
      participantIds: ids,
    });
    await this.advance(c, id);
  }

  private async createBracket(
    c: PoolClient,
    id: string,
    ids: string[],
    size?: number,
    firstRound?: readonly {
      homeSeed: string | null;
      awaySeed: string | null;
    }[],
  ) {
    const stage = await this.repo.stage(c, id);
    const positions = new Map<number, string>();
    for (const round of buildEliminationBracket(ids, size, firstRound)) {
      const rid = await this.repo.round(c, stage, round.roundNumber);
      for (const tie of round.ties)
        positions.set(
          tie.position,
          await this.repo.tie(
            c,
            rid,
            tie.position,
            tie.homeSeed,
            tie.awaySeed,
            tie.homeSource === null ? null : positions.get(tie.homeSource)!,
            tie.awaySource === null ? null : positions.get(tie.awaySource)!,
          ),
        );
    }
    return stage;
  }

  private async startLeague(c: PoolClient, id: string, actor: string) {
    const ctx = await this.context(c, id, actor);
    const ids = ctx.members
      .filter((m) => m.is_participant && m.status === 'active')
      .map((m) => m.user_id);
    if (ctx.tournament.status !== 'open') throw conflict();
    if (
      ids.length < 8 ||
      ids.length > 20 ||
      ids.length > ctx.tournament.max_participants! ||
      !ctx.tournament.advance_mode
    )
      throw invalid();
    const stage = await this.repo.stage(c, id, 'regular');
    const seed = randomBytes(32).toString('hex');
    const hash = (uid: string) =>
      createHash('sha256')
        .update(
          `${seed}:${ctx.members.find((m) => m.user_id === uid)!.public_id}`,
        )
        .digest('hex');
    const order = [...ids].sort(
      (a, b) => hash(a).localeCompare(hash(b)) || a.localeCompare(b),
    );
    await this.repo.createLeague(
      c,
      id,
      stage,
      ids,
      ids.length <= 12 ? 4 : 8,
      seed,
      order,
    );
    await this.repo.tournamentAudit(c, id, actor, 'league_lottery_committed', {
      algorithm: 'sha256-v1',
      seed,
      order,
    });
    for (const round of buildLeagueSchedule(ids)) {
      const rid = await this.repo.round(c, stage, round.roundNumber);
      for (const match of round.matches)
        await this.repo.regularMatch(c, id, rid, match.homeId, match.awayId);
      for (const uid of round.restingIds) await this.repo.rest(c, rid, uid);
    }
    await this.repo.start(c, id);
    await emitPhaseStarted(c, {
      tournamentId: id,
      phaseId: stage,
      moderatorIds: this.moderators(ctx),
      participantIds: ids,
    });
    await this.advanceLeague(c, id);
  }

  private async leagueTable(c: PoolClient, id: string) {
    const state = await this.repo.league(c, id);
    if (!state) return { state, rows: [] };
    if (state.final_table) return { state, rows: state.final_table };
    const ids = (await this.repo.participants(c, id))
      .filter((m) => m.status === 'active' && m.is_participant)
      .map((m) => m.user_id);
    const games = (await this.repo.matches(c, id))
      .filter((m) => m.regular_round_id !== null && m.status === 'confirmed')
      .map((m) => ({
        homeId: m.home_id,
        awayId: m.away_id,
        homeGoals: m.home_score!,
        awayGoals: m.away_score!,
      }));
    return {
      state,
      rows: rankLeague(
        ids,
        games,
        state.lot_order.filter((uid) => ids.includes(uid)),
      ),
    };
  }

  private async advanceLeague(c: PoolClient, id: string) {
    const { state, rows } = await this.leagueTable(c, id);
    if (!state || state.qualified_ids !== null) return;
    const ctx = await this.context(c, id);
    const games = (await this.repo.matches(c, id)).filter(
      (m) => m.regular_round_id !== null,
    );
    const terminal = (m: MatchRow) =>
      ['confirmed', 'cancelled'].includes(m.status);
    const unresolved = games.filter((m) => !terminal(m));
    if (!unresolved.length) {
      const ids = rows.slice(0, state.qualification_slots).map((r) => r.userId);
      await this.repo.qualifyLeague(c, id, ids, rows);
      await this.repo.tournamentAudit(c, id, null, 'league_qualified', {
        qualifiedIds: ids,
        table: rows,
        lotteryOrder: state.lot_order,
      });
      if (ids.length < 2) {
        const reason = ids.length
          ? 'sole_eligible_player'
          : 'no_eligible_players';
        await this.repo.finish(c, id, ids[0] ?? null, null, reason);
        await this.repo.tournamentAudit(c, id, null, 'league_finished', {
          reason,
          championId: ids[0] ?? null,
        });
        return;
      }
      const stage = await this.createBracket(
        c,
        id,
        ids,
        ids.length === 2 ? 2 : state.qualification_slots,
      );
      await emitPhaseStarted(c, {
        tournamentId: id,
        phaseId: stage,
        moderatorIds: this.moderators(ctx),
        participantIds: ids,
      });
      await this.advance(c, id);
      return;
    }
    await this.unlockRegular(c, id, games, ctx.tournament.advance_mode);
  }

  private async unlockRegular(
    c: PoolClient,
    id: string,
    games: MatchRow[],
    mode: 'free' | 'rounds' | null,
  ) {
    const unresolved = games.filter(
      (m) => !['confirmed', 'cancelled'].includes(m.status),
    );
    const earliest = Math.min(...unresolved.map((m) => m.round_number));
    for (const m of unresolved.filter((m) => m.status === 'blocked')) {
      const ready =
        mode === 'rounds'
          ? m.round_number === earliest
          : !unresolved.some(
              (p) =>
                p.round_number < m.round_number &&
                (p.home_id === m.home_id ||
                  p.away_id === m.home_id ||
                  p.home_id === m.away_id ||
                  p.away_id === m.away_id),
            );
      if (!ready) continue;
      await this.repo.status(c, m.id, 'pending');
      await this.notify(c, m, 'match_created', `match:${m.id}`, [
        m.home_id,
        m.away_id,
      ]);
      await emit(c, {
        eventKey: `round:${m.regular_round_id}`,
        type: 'round_started',
        target: { kind: 'tournament', id, section: 'matches' },
        recipientIds: [m.home_id, m.away_id],
      });
    }
  }

  private checkGroupVersion(version: number, current: number) {
    if (!Number.isSafeInteger(version) || version < 0 || version > 2147483647)
      throw invalid();
    if (version !== current)
      throw conflict(
        'Los grupos o clasificados cambiaron. Actualiza la vista antes de continuar.',
      );
  }
  private validGroups(
    groups: readonly (readonly string[])[],
    ids: readonly string[],
  ) {
    const sizes = groups.map((g) => g.length);
    const assigned = groups.flat();
    return (
      ids.length >= 8 &&
      ids.length <= 32 &&
      groups.length === Math.ceil(ids.length / 4) &&
      sizes.every((n) => n === 3 || n === 4) &&
      Math.max(...sizes) - Math.min(...sizes) <= 1 &&
      assigned.length === ids.length &&
      new Set(assigned).size === ids.length &&
      assigned.every((uid) => ids.includes(uid))
    );
  }
  private async prepareGroups(
    c: PoolClient,
    id: string,
    actor: string,
    version: number,
    manual?: readonly { memberIds: string[] }[],
  ) {
    const ctx = await this.context(c, id, actor);
    if (ctx.tournament.organizer_id !== actor) throw forbidden();
    if (ctx.tournament.format !== 'groups' || ctx.tournament.status !== 'open')
      throw conflict();
    const state = await this.groupsRepo.state(c, id);
    this.checkGroupVersion(version, state?.version ?? 0);
    const players = ctx.members.filter(
      (m) => m.status === 'active' && m.is_participant,
    );
    const ids = players.map((m) => m.user_id);
    if (
      ids.length < 8 ||
      ids.length > 32 ||
      ids.length > ctx.tournament.max_participants!
    )
      throw invalid();
    const distribution = manual
      ? manual.map((g) =>
          g.memberIds.map((mid) => {
            const member = players.find((m) => m.id === mid);
            if (!member) throw invalid();
            return member.user_id;
          }),
        )
      : buildGroupDistribution(randomizeEliminationSeeds(ids));
    if (!this.validGroups(distribution, ids)) throw invalid();
    await this.groupsRepo.replace(c, id, distribution);
    await this.repo.tournamentAudit(
      c,
      id,
      actor,
      manual ? 'groups_edited' : 'groups_drawn',
      { distribution, version: (state?.version ?? 0) + 1 },
    );
  }
  async drawGroups(
    access: string,
    context: BrowserContext,
    id: string,
    version: number,
  ) {
    return this.safe(() =>
      this.sessions.authorized(access, context, async (c, u) => {
        await this.prepareGroups(c, id, u.id, version);
        return this.groupsView(c, id);
      }),
    );
  }
  async editGroups(
    access: string,
    context: BrowserContext,
    id: string,
    input: { version: number; groups: { memberIds: string[] }[] },
  ) {
    return this.safe(() =>
      this.sessions.authorized(access, context, async (c, u) => {
        await this.prepareGroups(c, id, u.id, input.version, input.groups);
        return this.groupsView(c, id);
      }),
    );
  }
  private async startGroups(c: PoolClient, id: string, actor: string) {
    let ctx = await this.context(c, id, actor);
    if (ctx.tournament.status !== 'open' || ctx.tournament.format !== 'groups')
      throw conflict();
    const ids = ctx.members
      .filter((m) => m.status === 'active' && m.is_participant)
      .map((m) => m.user_id);
    if (
      ids.length < 8 ||
      ids.length > 32 ||
      ids.length > ctx.tournament.max_participants! ||
      !ctx.tournament.advance_mode
    )
      throw invalid();
    let state = await this.groupsRepo.state(c, id);
    if (!state) {
      await this.prepareGroups(c, id, actor, 0);
      state = (await this.groupsRepo.state(c, id))!;
      ctx = await this.context(c, id, actor);
    }
    const groups = await this.groupsRepo.groups(c, id);
    if (
      state.stage_id ||
      !this.validGroups(
        groups.map((g) => g.user_ids),
        ids,
      )
    )
      throw conflict(
        'La inscripción cambió. Actualiza los grupos antes de iniciar.',
      );
    const stage = await this.repo.stage(c, id, 'regular');
    const seed = randomBytes(32).toString('hex');
    const digest = (uid: string) =>
      createHash('sha256')
        .update(
          `${seed}:${ctx.members.find((m) => m.user_id === uid)!.public_id}`,
        )
        .digest('hex');
    const order = [...ids].sort(
      (a, b) => digest(a).localeCompare(digest(b)) || a.localeCompare(b),
    );
    const slots = 2 ** Math.ceil(Math.log2(groups.length * 2));
    await this.groupsRepo.start(c, id, stage, ids.length, slots, seed, order);
    await this.repo.tournamentAudit(c, id, actor, 'groups_lottery_committed', {
      algorithm: 'sha256-v1',
      seed,
      order,
      slots,
    });
    const rounds = new Map<number, string>();
    for (const group of groups)
      for (const round of buildGroupSchedule(group.user_ids)) {
        let rid = rounds.get(round.roundNumber);
        if (!rid) {
          rid = await this.repo.round(c, stage, round.roundNumber);
          rounds.set(round.roundNumber, rid);
        }
        for (const match of round.matches)
          await this.repo.regularMatch(
            c,
            id,
            rid,
            match.homeId,
            match.awayId,
            group.id,
          );
        for (const uid of round.restingIds) await this.repo.rest(c, rid, uid);
      }
    await this.repo.start(c, id);
    await emitPhaseStarted(c, {
      tournamentId: id,
      phaseId: stage,
      moderatorIds: this.moderators(ctx),
      participantIds: ids,
    });
    await this.advanceGroups(c, id);
  }
  private async groupTables(c: PoolClient, id: string) {
    const state = await this.groupsRepo.state(c, id);
    const groups = await this.groupsRepo.groups(c, id);
    if (state?.final_tables)
      return { state, groups, tables: state.final_tables };
    const active = new Set(
      (await this.repo.participants(c, id))
        .filter((m) => m.status === 'active' && m.is_participant)
        .map((m) => m.user_id),
    );
    const games = (await this.repo.matches(c, id))
      .filter((m) => m.regular_round_id !== null && m.status === 'confirmed')
      .map((m) => ({
        homeId: m.home_id,
        awayId: m.away_id,
        homeGoals: m.home_score!,
        awayGoals: m.away_score!,
      }));
    return {
      state,
      groups,
      tables: groups.map((g) => {
        const ids = g.user_ids.filter((uid) => active.has(uid));
        return {
          groupId: g.id,
          rows: state?.stage_id
            ? rankLeague(
                ids,
                games,
                state.lot_order!.filter((uid) => ids.includes(uid)),
              )
            : [],
        };
      }),
    };
  }
  private async groupEligible(
    c: PoolClient,
    id: string,
    qualifiers: GroupQualifier[],
  ) {
    const active = new Set(
      (await this.repo.participants(c, id))
        .filter((m) => m.status === 'active' && m.is_participant)
        .map((m) => m.user_id),
    );
    return qualifiers.filter((q) => active.has(q.userId));
  }
  private async finishReducedGroups(
    c: PoolClient,
    id: string,
    qualifiers: GroupQualifier[],
  ) {
    const eligible = await this.groupEligible(c, id, qualifiers);
    if (eligible.length >= 2) return false;
    const reason = eligible.length
      ? 'sole_eligible_player'
      : 'no_eligible_players';
    await this.repo.finish(c, id, eligible[0]?.userId ?? null, null, reason);
    await this.repo.tournamentAudit(c, id, null, 'groups_finished', {
      reason,
      championId: eligible[0]?.userId ?? null,
    });
    return true;
  }
  private async advanceGroups(c: PoolClient, id: string) {
    const { state, tables } = await this.groupTables(c, id);
    if (!state?.stage_id) return;
    if (state.closed_at) {
      await this.transitionGroups(c, id);
      return;
    }
    const ctx = await this.context(c, id);
    const games = (await this.repo.matches(c, id)).filter(
      (m) => m.regular_round_id !== null,
    );
    if (games.every((m) => ['confirmed', 'cancelled'].includes(m.status))) {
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
      await this.groupsRepo.close(c, id, tables, qualifiers);
      await this.repo.tournamentAudit(c, id, null, 'groups_closed', {
        tables,
        qualifiers,
        lotteryOrder: state.lot_order,
      });
      await this.transitionGroups(c, id);
      return;
    }
    await this.unlockRegular(c, id, games, ctx.tournament.advance_mode);
  }
  private async transitionGroups(c: PoolClient, id: string) {
    const ctx = await this.context(c, id);
    const state = await this.groupsRepo.state(c, id);
    if (
      ctx.tournament.format !== 'groups' ||
      ctx.tournament.status !== 'in_progress' ||
      !state?.stage_id ||
      !state.closed_at ||
      state.validated_at
    )
      return false;
    const regular = (await this.repo.matches(c, id)).filter(
      (m) => m.regular_round_id !== null,
    );
    if (
      !regular.length ||
      regular.some((m) => !['confirmed', 'cancelled'].includes(m.status))
    )
      return false;
    if (await this.finishReducedGroups(c, id, state.qualifiers!)) return true;
    const eligible = await this.groupEligible(c, id, state.qualifiers!);
    const slots = eligible.length === 2 ? 2 : state.bracket_slots!;
    const plan = buildGroupBracket(eligible, state.lot_order!, slots);
    await this.groupsRepo.validate(c, id, null, plan);
    const stage = await this.createBracket(
      c,
      id,
      plan.seedIds,
      slots,
      plan.firstRound,
    );
    await this.repo.tournamentAudit(c, id, null, 'groups_knockout_started', {
      automatic: true,
      version: state.version,
      plan,
      normalization: 'computable-match-ratios-v1',
    });
    await emitPhaseStarted(c, {
      tournamentId: id,
      phaseId: stage,
      moderatorIds: this.moderators(ctx),
      participantIds: plan.seedIds,
    });
    await this.advance(c, id);
    return true;
  }
  async validateGroupSeeding(
    access: string,
    context: BrowserContext,
    id: string,
    input: { version: number; confirm: true },
  ) {
    return this.safe(() =>
      this.sessions.authorized(access, context, async (c, u) => {
        const ctx = await this.context(c, id, u.id);
        if (ctx.tournament.organizer_id !== u.id) throw forbidden();
        const state = await this.groupsRepo.state(c, id);
        if (
          ctx.tournament.format !== 'groups' ||
          !['in_progress', 'finished'].includes(ctx.tournament.status) ||
          !state?.closed_at
        )
          throw conflict();
        if (input.confirm !== true) throw invalid();
        if (state.validated_at || ctx.tournament.status === 'finished')
          return this.groupsView(c, id);
        this.checkGroupVersion(input.version, state.version);
        if (!(await this.transitionGroups(c, id))) throw conflict();
        return this.groupsView(c, id);
      }),
    );
  }

  private async advance(c: PoolClient, id: string) {
    // Parent tournament lock serializes the entire dependency graph, never just one match.
    const ties = await this.repo.ties(c, id);
    const matches = await this.repo.matches(c, id);
    const active = new Set(
      (await this.repo.participants(c, id))
        .filter((p) => p.is_participant && p.status === 'active')
        .map((p) => p.user_id),
    );
    for (const tie of ties) {
      if (['resolved', 'bye', 'wo', 'empty'].includes(tie.status)) continue;
      if (tie.status === 'waiting') {
        const source = (sid: string | null) =>
          sid === null ? undefined : ties.find((t) => t.id === sid)!;
        const hs = source(tie.home_source),
          as = source(tie.away_source);
        if (
          (hs && !['resolved', 'bye', 'wo', 'empty'].includes(hs.status)) ||
          (as && !['resolved', 'bye', 'wo', 'empty'].includes(as.status))
        )
          continue;
        tie.home_id = hs ? hs.winner_id : tie.home_id;
        tie.away_id = as ? as.winner_id : tie.away_id;
        if (tie.home_id && !active.has(tie.home_id)) tie.home_id = null;
        if (tie.away_id && !active.has(tie.away_id)) tie.away_id = null;
        if (!tie.home_id || !tie.away_id) {
          tie.winner_id = tie.home_id ?? tie.away_id;
          // A structurally vacant branch is a bye, not a withdrawal/W.O.
          const vacant = (source: typeof hs): boolean =>
            !source ||
            (source.status === 'empty' &&
              (source.home_source || source.away_source
                ? vacant(ties.find((t) => t.id === source.home_source)) &&
                  vacant(ties.find((t) => t.id === source.away_source))
                : source.home_id === null && source.away_id === null));
          tie.status = tie.winner_id
            ? vacant(tie.home_id ? as : hs)
              ? 'bye'
              : 'wo'
            : 'empty';
          await this.repo.setTie(
            c,
            tie.id,
            tie.home_id,
            tie.away_id,
            tie.status,
            tie.winner_id,
          );
          continue;
        }
        tie.status = 'playing';
        await this.repo.setTie(
          c,
          tie.id,
          tie.home_id,
          tie.away_id,
          'playing',
          null,
        );
        const first = await this.repo.createMatch(
          c,
          id,
          tie.id,
          1,
          tie.home_id,
          tie.away_id,
          'pending',
        );
        const second = await this.repo.createMatch(
          c,
          id,
          tie.id,
          2,
          tie.away_id,
          tie.home_id,
          'blocked',
        );
        matches.push(first, second);
        if (tie.number > 1)
          await emit(c, {
            eventKey: `round:${tie.round_id}`,
            type: 'round_started',
            target: { kind: 'tournament', id, section: 'matches' },
            recipientIds: [first.home_id, first.away_id],
          });
        await this.notify(c, first, 'match_created', `match:${first.id}`, [
          first.home_id,
          first.away_id,
        ]);
      }
      const games = matches
        .filter((m) => m.tie_id === tie.id)
        .sort((a, b) => a.leg - b.leg);
      const first = games[0];
      const second = games[1];
      if (!first || !second || first.leg !== 1 || second.leg !== 2) {
        console.error(
          'Inconsistencia estructural: cruce eliminatorio sin partidos de ida y vuelta.',
        );
        throw new ApiError(500, 'INTERNAL_ERROR', 'Ocurrió un error interno.');
      }
      if (first.status !== 'confirmed') continue;
      if (second.status === 'blocked') {
        await this.repo.status(c, second.id, 'pending');
        second.status = 'pending';
        await this.notify(c, second, 'match_created', `match:${second.id}`, [
          second.home_id,
          second.away_id,
        ]);
      }
      if (games.some((m) => m.status !== 'confirmed')) continue;
      const score = (m: MatchRow) => ({
        homeGoals: m.home_score!,
        awayGoals: m.away_score!,
      });
      const result = resolveEliminationSeries(
        score(first),
        score(second),
        games.slice(2).map(score),
      );
      if (result.winner) {
        tie.winner_id = result.winner === 'home' ? tie.home_id : tie.away_id;
        tie.status = 'resolved';
        await this.repo.setTie(
          c,
          tie.id,
          tie.home_id,
          tie.away_id,
          'resolved',
          tie.winner_id,
        );
      } else {
        const extra = await this.repo.createMatch(
          c,
          id,
          tie.id,
          games.length + 1,
          tie.home_id!,
          tie.away_id!,
          'pending',
        );
        matches.push(extra);
        await this.notify(c, extra, 'match_created', `match:${extra.id}`, [
          extra.home_id,
          extra.away_id,
        ]);
      }
    }
    const final = ties[ties.length - 1];
    if (final?.winner_id)
      await this.repo.finish(
        c,
        id,
        final.winner_id,
        final.home_id === final.winner_id ? final.away_id : final.home_id,
      );
    else if (
      final?.status === 'empty' &&
      ((await this.repo.league(c, id)) ||
        (await this.groupsRepo.state(c, id))?.stage_id)
    ) {
      await this.repo.finish(c, id, null, null, 'no_eligible_players');
      await this.repo.tournamentAudit(
        c,
        id,
        null,
        (await this.groupsRepo.state(c, id))?.stage_id
          ? 'groups_finished'
          : 'league_finished',
        {
          reason: 'no_eligible_players',
        },
      );
    }
  }

  private async confirmed(
    c: PoolClient,
    m: MatchRow,
    score: Score,
    actor: string | null,
    action: string,
  ) {
    if (
      m.status === 'confirmed' ||
      ['cancelled', 'wo', 'blocked'].includes(m.status)
    )
      throw conflict();
    this.score(score);
    await this.repo.confirm(c, m.id, score);
    await this.repo.audit(c, m.id, actor, action, score);
    const ctx = await this.context(c, m.tournament_id, actor ?? undefined);
    await this.notify(c, m, 'result_confirmed', `confirmed:${m.id}`, [
      m.home_id,
      m.away_id,
      ...this.moderators(ctx),
    ]);
    if (m.regular_round_id) {
      if (ctx.tournament.format === 'groups')
        await this.advanceGroups(c, m.tournament_id);
      else await this.advanceLeague(c, m.tournament_id);
    } else await this.advance(c, m.tournament_id);
  }
  async confirm(
    access: string,
    context: BrowserContext,
    id: string,
    version: number,
  ) {
    return this.safe(() =>
      this.sessions.authorized(access, context, async (c, user) => {
        const { match: m } = await this.locked(c, id, user.id);
        this.player(m, user.id);
        this.actionable(m);
        if (m.status !== 'reported') throw conflict();
        const r = await this.reportVersion(c, m, version);
        if (r.reporter_id === user.id) throw forbidden();
        await this.confirmed(
          c,
          m,
          { homeScore: r.home_score, awayScore: r.away_score },
          user.id,
          'confirmed',
        );
        return { id, status: 'confirmed' as const };
      }),
    );
  }
  async dispute(
    access: string,
    context: BrowserContext,
    id: string,
    version: number,
    reason: string,
  ) {
    return this.safe(() =>
      this.sessions.authorized(access, context, async (c, user) => {
        const ctx = await this.locked(c, id, user.id);
        const m = ctx.match;
        this.player(m, user.id);
        this.actionable(m);
        if (m.status !== 'reported') throw conflict();
        const r = await this.reportVersion(c, m, version);
        if (r.reporter_id === user.id) throw forbidden();
        const clean = reason.trim();
        if (!clean || clean.length > 500) throw invalid();
        const disputeId = await this.repo.openDispute(c, id, user.id, clean);
        await this.repo.status(c, id, 'disputed');
        await this.repo.audit(c, id, user.id, 'disputed', { reason: clean });
        await this.notify(c, m, 'match_disputed', `dispute:${disputeId}`, [
          m.home_id,
          m.away_id,
          ...this.moderators(ctx).filter(
            (u) => u !== m.home_id && u !== m.away_id,
          ),
        ]);
        return { id: disputeId };
      }),
    );
  }
  async result(
    access: string,
    context: BrowserContext,
    id: string,
    score: Score,
    resolve = false,
  ) {
    return this.safe(() =>
      this.sessions.authorized(access, context, async (c, user) => {
        const ctx = await this.locked(c, id, user.id);
        const m = ctx.match;
        const delegated =
          resolve && (await this.repo.delegated(c, id, user.id));
        if (!ctx.moderator && !delegated) throw forbidden();
        // A playing moderator cannot bypass rival confirmation or resolve their own dispute.
        if (user.id === m.home_id || user.id === m.away_id) throw forbidden();
        this.actionable(m);
        if (resolve) {
          if (m.status !== 'disputed') throw conflict();
          await this.repo.resolve(c, id, user.id);
        } else if (!['pending', 'reported'].includes(m.status))
          throw conflict();
        await this.confirmed(
          c,
          m,
          score,
          user.id,
          resolve ? 'resolved' : 'direct_result',
        );
        return { id, status: 'confirmed' as const };
      }),
    );
  }
  async delegation(
    access: string,
    context: BrowserContext,
    id: string,
    publicId: string,
  ) {
    return this.safe(async () => {
      const targetUserId = await this.repo.transaction((c) =>
        this.repo.userByPublicId(c, publicId),
      );
      return this.sessions.authorizedWithUsers(
        access,
        context,
        targetUserId ? [targetUserId] : [],
        async (c, user) => {
          const ctx = await this.locked(c, id, user.id),
            m = ctx.match;
          if (ctx.tournament.organizer_id !== user.id) throw forbidden();
          this.actionable(m);
          const moderators = this.moderators(ctx);
          if (
            m.status !== 'disputed' ||
            moderators.length !== 2 ||
            !moderators.includes(m.home_id) ||
            !moderators.includes(m.away_id)
          )
            throw conflict(
              'No corresponde un tercero temporal para esta disputa.',
            );
          const target = await this.repo.userByPublicId(c, publicId);
          if (!target || [m.home_id, m.away_id].includes(target))
            throw invalid();
          await this.sessions.assertTargetNotRestricted(
            c,
            target,
            'El usuario seleccionado no puede ser designado tercero temporal en este momento.',
          );
          const dispute = (await this.repo.dispute(c, id))!;
          await this.repo.delegate(c, dispute.id, user.id, target);
          await this.repo.audit(c, id, user.id, 'delegated', { publicId });
          await this.notify(
            c,
            m,
            'match_disputed',
            `delegated:${dispute.id}:${target}`,
            [target],
          );
          return { disputeId: dispute.id, publicId };
        },
      );
    });
  }

  async report(
    access: string,
    context: BrowserContext,
    id: string,
    score: Score,
    images: EvidenceImageInput[],
    version?: number,
  ) {
    this.score(score);
    const storage = this.storage;
    const check = async (c: PoolClient, actor: string) => {
      const ctx = await this.locked(c, id, actor);
      this.player(ctx.match, actor);
      this.actionable(ctx.match);
      if (version === undefined) {
        if (ctx.match.status !== 'pending') throw conflict();
      } else {
        if (ctx.match.status !== 'reported') throw conflict();
        const r = await this.reportVersion(c, ctx.match, version);
        if (r.reporter_id !== actor) throw forbidden();
      }
      return ctx;
    };
    return this.safe(async () => {
      await this.sessions.authorized(access, context, async (c, u) => {
        await check(c, u.id);
      });
      if (!storage)
        throw new ApiError(
          503,
          'STORAGE_UNAVAILABLE',
          'El almacenamiento no está disponible.',
        );
      const valid = await validateEvidenceImages(images);
      const keys = valid.map(() => createEvidenceKey());
      // Durable pre-upload journal survives crashes and rolled-back report transactions.
      await this.repo.reserveUploads(keys);
      const uploadedSizes: number[] = [];
      for (let i = 0; i < valid.length; i++)
        uploadedSizes.push(
          (
            await storage.upload(
              keys[i]!,
              valid[i]!.body,
              valid[i]!.contentType,
              valid[i]!,
            )
          )?.size ?? valid[i]!.size,
        );
      return this.sessions.authorized(access, context, async (c, u) => {
        const ctx = await check(c, u.id),
          m = ctx.match;
        const r = await this.repo.saveReport(c, id, u.id, score);
        if (version !== undefined) await this.repo.obsolete(c, r.id);
        for (let i = 0; i < keys.length; i++)
          await this.repo.addEvidence(
            c,
            r.id,
            keys[i]!,
            valid[i]!.contentType,
            uploadedSizes[i]!,
          );
        await this.repo.consumeUploads(c, keys);
        await this.repo.status(c, id, 'reported');
        await this.repo.audit(
          c,
          id,
          u.id,
          version === undefined ? 'reported' : 'report_edited',
          { ...score, version: r.version },
        );
        await refreshReportNotification(c, {
          eventKey: `report:${r.id}:v${r.version}`,
          type: 'result_reported',
          target: { kind: 'match', id: m.id },
          recipientIds: [
            m.home_id === u.id ? m.away_id : m.home_id,
            ...this.moderators(ctx),
          ],
        });
        return {
          id,
          status: 'reported' as const,
          version: r.version,
          autoConfirmAt: r.auto_confirm_at.toISOString(),
        };
      });
    });
  }
  async reportAccess(
    access: string,
    context: BrowserContext,
    id: string,
    editing = false,
  ) {
    return this.safe(() =>
      this.sessions.authorized(access, context, async (c, u) => {
        const { match } = await this.locked(c, id, u.id);
        this.player(match, u.id);
        this.actionable(match);
        if (match.status !== (editing ? 'reported' : 'pending'))
          throw conflict();
        if (editing && (await this.repo.report(c, id))?.reporter_id !== u.id)
          throw forbidden();
      }),
    );
  }

  async withdraw(c: PoolClient, id: string, userId: string, actor: string) {
    const ctx = await this.tournaments.competitionContext(c, id, true);
    const before = await this.repo.matches(c, id);
    const ties = await this.repo.ties(c, id);
    const groups = await this.groupsRepo.state(c, id);
    const league = await this.repo.league(c, id);
    const classificationFrozen =
      ctx.format === 'groups'
        ? !!groups?.closed_at
        : ctx.format === 'league'
          ? !!league?.qualified_ids
          : false;
    const regularResultsExcluded =
      ctx.format !== 'knockout' && !classificationFrozen;
    await this.applyWithdrawal(c, id, userId, actor);
    const after = await this.repo.matches(c, id);
    const afterTies = await this.repo.ties(c, id);
    const relevant = before.filter(
      (m) =>
        (m.home_id === userId || m.away_id === userId) &&
        !['cancelled', 'wo'].includes(m.status),
    );
    const changed = after.filter((m) =>
      before.some((old) => old.id === m.id && old.status !== m.status),
    );
    const affectedGames = regularResultsExcluded
      ? relevant
      : relevant.filter((m) => changed.some((updated) => updated.id === m.id));
    const activePlayers = new Set(
      (await this.repo.participants(c, id))
        .filter((m) => m.is_participant && m.status === 'active')
        .map((m) => m.user_id),
    );
    const woTies = afterTies.filter(
      (t) =>
        t.status === 'wo' &&
        ties.some((old) => old.id === t.id && old.status !== 'wo'),
    );
    return {
      affectedPlayerIds: [
        ...new Set([
          userId,
          ...affectedGames
            .flatMap((m) => [m.home_id, m.away_id])
            .filter((uid) => activePlayers.has(uid)),
          ...woTies
            .flatMap((t) => [t.home_id, t.away_id])
            .filter(
              (uid): uid is string => uid !== null && activePlayers.has(uid),
            ),
        ]),
      ],
      cancelledMatchIds: changed
        .filter((m) => m.status === 'cancelled')
        .map((m) => m.id),
      woMatchIds: changed.filter((m) => m.status === 'wo').map((m) => m.id),
      woTieIds: woTies.map((t) => t.id),
      confirmedMatchIdsPreserved: relevant
        .filter((m) => m.status === 'confirmed')
        .map((m) => m.id),
      regularResultsExcluded,
      classificationFrozen,
    };
  }
  private async applyWithdrawal(
    c: PoolClient,
    id: string,
    userId: string,
    actor: string,
  ) {
    const current = await this.tournaments.competitionContext(c, id, true);
    const groupState = await this.groupsRepo.state(c, id);
    if (
      current.format === 'groups' &&
      groupState?.stage_id &&
      !groupState.validated_at
    ) {
      if (!groupState.closed_at)
        await this.cancelRegularPlayer(c, id, userId, actor, 'groups');
      else await this.groupsRepo.revise(c, id);
      if (groupState.closed_at) await this.transitionGroups(c, id);
      else await this.advanceGroups(c, id);
      return;
    }
    const state = await this.repo.league(c, id);
    if (state && state.qualified_ids === null) {
      await this.cancelRegularPlayer(c, id, userId, actor, 'league');
      await this.advanceLeague(c, id);
      return;
    }
    const ties = await this.repo.ties(c, id);
    const games = await this.repo.matches(c, id);
    for (const tie of ties.filter(
      (t) =>
        ['playing', 'waiting'].includes(t.status) &&
        (t.home_id === userId || t.away_id === userId),
    )) {
      const winner = tie.home_id === userId ? tie.away_id : tie.home_id;
      await this.repo.setTie(
        c,
        tie.id,
        tie.home_id,
        tie.away_id,
        winner ? 'wo' : 'empty',
        winner,
      );
      for (const m of games.filter(
        (m) => m.tie_id === tie.id && m.status !== 'confirmed',
      )) {
        await this.repo.status(c, m.id, 'wo');
        await this.repo.endDelegation(c, m.id);
        await this.repo.audit(c, m.id, actor, 'wo');
      }
    }
    await this.advance(c, id);
  }
  private async cancelRegularPlayer(
    c: PoolClient,
    id: string,
    userId: string,
    actor: string,
    kind: 'league' | 'groups',
  ) {
    for (const m of await this.repo.matches(c, id))
      if (
        m.regular_round_id &&
        (m.home_id === userId || m.away_id === userId) &&
        !['confirmed', 'cancelled'].includes(m.status)
      ) {
        await this.repo.status(c, m.id, 'cancelled');
        await this.repo.endDelegation(c, m.id);
        await this.repo.audit(c, m.id, actor, `${kind}_withdrawal_cancelled`);
      }
  }
  async cancel(c: PoolClient, id: string, actor: string) {
    for (const m of await this.repo.matches(c, id))
      if (!['confirmed', 'wo', 'cancelled'].includes(m.status)) {
        await this.repo.status(c, m.id, 'cancelled');
        await this.repo.endDelegation(c, m.id);
        await this.repo.audit(c, m.id, actor, 'cancelled');
      }
  }

  private async projections(c: PoolClient, id: string) {
    const ctx = await this.context(c, id, undefined, false);
    const identity = (uid: string | null) =>
      ctx.members.find((m) => m.user_id === uid);
    const view = (m: MatchRow) => ({
      id: m.id,
      tournamentId: m.tournament_id,
      tieId: m.tie_id,
      groupId: m.group_id,
      stage: m.stage_kind,
      round: m.round_number,
      leg: m.leg,
      homePublicId: identity(m.home_id)!.public_id,
      awayPublicId: identity(m.away_id)!.public_id,
      homeUsername: identity(m.home_id)!.username,
      awayUsername: identity(m.away_id)!.username,
      status: m.status,
      homeScore: m.home_score,
      awayScore: m.away_score,
      confirmedAt: m.confirmed_at?.toISOString() ?? null,
    });
    return { ...ctx, identity, view };
  }
  private async read<T>(
    access: string,
    context: BrowserContext,
    id: string,
    work: (
      c: PoolClient,
      ctx: Awaited<ReturnType<MatchesService['projections']>>,
      actor: string,
    ) => Promise<T>,
  ) {
    return this.safe(() =>
      this.sessions.authorized(
        access,
        context,
        async (c, u) => {
          const ctx = await this.projections(c, id);
          if (!ctx.members.some((m) => m.user_id === u.id)) throw missing();
          return work(c, ctx, u.id);
        },
        true,
      ),
    );
  }
  async bracket(access: string, context: BrowserContext, id: string) {
    return this.read(access, context, id, (c) => this.bracketView(c, id));
  }
  async groups(access: string, context: BrowserContext, id: string) {
    return this.read(access, context, id, (c) => this.groupsView(c, id));
  }
  async spectatorGroups(code: string) {
    return this.safe(() =>
      this.repo.transaction(async (c) => {
        const t = await this.tournaments.competitionByCode(c, code);
        if (!t || t.status === 'draft') throw missing();
        return this.groupsView(c, t.id);
      }),
    );
  }
  private async groupsView(c: PoolClient, id: string) {
    const t = await this.tournaments.competitionContext(c, id, true);
    if (t.format !== 'groups')
      throw conflict(
        'La vista de grupos solo está disponible para ese formato.',
      );
    const ctx = await this.projections(c, id);
    const { state, groups, tables } = await this.groupTables(c, id);
    const ids = ctx.members
      .filter((m) => m.status === 'active' && m.is_participant)
      .map((m) => m.user_id);
    const active = new Set(ids);
    const qualifiers = state?.qualifiers;
    const eligible = qualifiers?.filter((q) => active.has(q.userId)) ?? [];
    const plan =
      state?.bracket_plan ??
      (eligible.length >= 2
        ? buildGroupBracket(
            eligible,
            state!.lot_order!,
            eligible.length === 2 ? 2 : state!.bracket_slots!,
          )
        : null);
    const status =
      t.status === 'cancelled'
        ? 'cancelled'
        : t.status === 'finished'
          ? 'finished'
          : !state
            ? 'unprepared'
            : !state.stage_id
              ? 'prepared'
              : state.validated_at
                ? 'knockout'
                : state.closed_at
                  ? 'awaiting_validation'
                  : 'regular';
    return {
      version: state?.version ?? 0,
      status,
      needsRedistribution:
        t.status === 'open' &&
        !!state &&
        !this.validGroups(
          groups.map((g) => g.user_ids),
          ids,
        ),
      qualificationSlots: state?.stage_id ? state.group_count * 2 : null,
      bracketSlots: state?.bracket_slots ?? null,
      groups: groups.map((g) => ({
        id: g.id,
        number: g.number,
        participantPublicIds: g.user_ids.map(
          (uid) => ctx.identity(uid)!.public_id,
        ),
        rows: (tables.find((table) => table.groupId === g.id)?.rows ?? []).map(
          ({ userId, ...row }, index) => ({
            ...row,
            publicId: ctx.identity(userId)!.public_id,
            username: ctx.identity(userId)!.username,
            position: index + 1,
          }),
        ),
      })),
      lottery: state?.lot_seed
        ? {
            algorithm: 'sha256-v1' as const,
            seed: state.lot_seed,
            orderPublicIds: state.lot_order!.map(
              (uid) => ctx.identity(uid)!.public_id,
            ),
          }
        : null,
      closedAt: state?.closed_at?.toISOString() ?? null,
      validatedAt: state?.validated_at?.toISOString() ?? null,
      seeding: qualifiers
        ? {
            qualifiers: rankGroupQualifiers(qualifiers, state!.lot_order!).map(
              ({ userId, ...q }) => ({
                ...q,
                publicId: ctx.identity(userId)!.public_id,
                eligible: active.has(userId),
              }),
            ),
            firstRound:
              plan?.firstRound.map((pair) => ({
                homePublicId: ctx.identity(pair.homeSeed)?.public_id ?? null,
                awayPublicId: ctx.identity(pair.awaySeed)?.public_id ?? null,
              })) ?? [],
            sameGroupPairs: plan?.sameGroupPairs ?? 0,
            samePositionPairs: plan?.samePositionPairs ?? 0,
          }
        : null,
      completionReason: t.completion_reason,
    };
  }
  async standings(access: string, context: BrowserContext, id: string) {
    return this.read(access, context, id, (c) => this.standingsView(c, id));
  }
  private async standingsView(c: PoolClient, id: string) {
    await this.tournaments.competitionContext(c, id, true);
    const ctx = await this.projections(c, id);
    if (ctx.tournament.format !== 'league')
      throw conflict(
        'La clasificación regular solo está disponible para Liga.',
      );
    const { state, rows } = await this.leagueTable(c, id);
    return {
      stageId: state?.stage_id ?? null,
      qualificationSlots: state?.qualification_slots ?? null,
      qualifiedPublicIds:
        state?.qualified_ids?.map((uid) => ctx.identity(uid)!.public_id) ??
        null,
      rows: rows.map(({ userId, ...row }, index) => ({
        ...row,
        publicId: ctx.identity(userId)!.public_id,
        username: ctx.identity(userId)!.username,
        position: index + 1,
      })),
      lottery: state
        ? {
            algorithm: 'sha256-v1' as const,
            seed: state.lot_seed,
            orderPublicIds: state.lot_order.map(
              (uid) => ctx.identity(uid)!.public_id,
            ),
          }
        : null,
      completionReason: ctx.tournament.completion_reason,
    };
  }
  async schedule(access: string, context: BrowserContext, id: string) {
    return this.read(access, context, id, (c) => this.scheduleView(c, id));
  }
  private async scheduleView(c: PoolClient, id: string, spectator = false) {
    await this.tournaments.competitionContext(c, id, true);
    const ctx = await this.projections(c, id);
    if (!['league', 'groups'].includes(ctx.tournament.format ?? ''))
      throw conflict(
        'El calendario regular solo está disponible para Liga y Grupos.',
      );
    const games = (await this.repo.matches(c, id)).filter(
      (m) =>
        m.regular_round_id !== null &&
        m.status !== 'cancelled' &&
        (!spectator || m.status === 'confirmed'),
    );
    return {
      rounds: (await this.repo.regularRounds(c, id)).map((r) => ({
        number: r.number,
        restingPublicIds: r.resting_ids.map(
          (uid) => ctx.identity(uid)!.public_id,
        ),
        matches: games.filter((m) => m.regular_round_id === r.id).map(ctx.view),
      })),
    };
  }
  async spectatorLeague(code: string, view: 'standings' | 'schedule') {
    return this.safe(() =>
      this.repo.transaction(async (c) => {
        const t = await this.tournaments.competitionByCode(c, code);
        if (!t || t.status === 'draft') throw missing();
        return view === 'standings'
          ? this.standingsView(c, t.id)
          : this.scheduleView(c, t.id, true);
      }),
    );
  }
  private async bracketView(c: PoolClient, id: string) {
    const ctx = await this.projections(c, id);
    const ties = await this.repo.ties(c, id);
    const rounds = [...new Set(ties.map((t) => t.number))].map((number) => ({
      number,
      ties: ties
        .filter((t) => t.number === number)
        .map((t) => ({
          id: t.id,
          position: t.position,
          homePublicId: ctx.identity(t.home_id)?.public_id ?? null,
          awayPublicId: ctx.identity(t.away_id)?.public_id ?? null,
          winnerPublicId: ctx.identity(t.winner_id)?.public_id ?? null,
          status: t.status,
        })),
    }));
    const t = ctx.tournament as typeof ctx.tournament & {
      champion_id?: string;
      runner_up_id?: string;
    };
    return {
      rounds,
      championPublicId: ctx.identity(t.champion_id ?? null)?.public_id ?? null,
      runnerUpPublicId: ctx.identity(t.runner_up_id ?? null)?.public_id ?? null,
      completionReason: ctx.tournament.completion_reason,
    };
  }
  private async listView(
    c: PoolClient,
    id: string,
    q: MatchQuery,
    spectator = false,
  ) {
    const ctx = await this.projections(c, id);
    let rows = await this.repo.matches(c, id);
    if (q.phase) rows = rows.filter((m) => m.stage_kind === q.phase);
    if (q.group) rows = rows.filter((m) => m.group_id === q.group);
    rows = rows.filter(
      (m) => m.regular_round_id === null || m.status !== 'cancelled',
    );
    if (q.participant) {
      const uid = ctx.members.find(
        (m) => m.public_id === q.participant,
      )?.user_id;
      rows = rows.filter((m) => m.home_id === uid || m.away_id === uid);
    }
    if (q.status) rows = rows.filter((m) => m.status === q.status);
    if (q.round) rows = rows.filter((m) => m.round_number === q.round);
    if (spectator)
      rows = rows.filter((m) =>
        ['confirmed', 'wo', 'cancelled'].includes(m.status),
      );
    return {
      page: q.page,
      limit: q.limit,
      total: rows.length,
      items: rows.slice((q.page - 1) * q.limit, q.page * q.limit).map(ctx.view),
    };
  }
  async list(
    access: string,
    context: BrowserContext,
    id: string,
    q: MatchQuery,
  ) {
    return this.read(access, context, id, (c) => this.listView(c, id, q));
  }
  async spectator(code: string, q?: MatchQuery) {
    return this.safe(() =>
      this.repo.transaction(async (c) => {
        const t = await this.tournaments.competitionByCode(c, code);
        if (!t || t.status === 'draft') throw missing();
        return q ? this.listView(c, t.id, q, true) : this.bracketView(c, t.id);
      }),
    );
  }
  async detail(access: string, context: BrowserContext, id: string) {
    return this.safe(() =>
      this.sessions.authorized(
        access,
        context,
        async (c, u) => {
          const m = await this.repo.match(c, id);
          if (!m) throw missing();
          const ctx = await this.projections(c, m.tournament_id);
          const member = ctx.members.find((p) => p.user_id === u.id),
            delegated = await this.repo.delegated(c, id, u.id);
          if (!member && !delegated) throw missing();
          const moderator =
            member?.status === 'active' &&
            (member.is_collaborator || u.id === ctx.tournament.organizer_id);
          const privateView =
            moderator || delegated || m.home_id === u.id || m.away_id === u.id;
          const r = privateView ? await this.repo.report(c, id) : undefined;
          const d = privateView ? await this.repo.dispute(c, id) : undefined;
          return {
            ...ctx.view(m),
            ...(r
              ? {
                  report: {
                    version: r.version,
                    homeScore: r.home_score,
                    awayScore: r.away_score,
                    autoConfirmAt: r.auto_confirm_at.toISOString(),
                    reporterPublicId: ctx.identity(r.reporter_id)!.public_id,
                  },
                }
              : {}),
            ...(d
              ? {
                  dispute: {
                    id: d.id,
                    reason: await this.repo.disputeReason(c, id),
                  },
                }
              : {}),
          };
        },
        true,
      ),
    );
  }
  async evidence(access: string, context: BrowserContext, id: string) {
    return this.safe(() =>
      this.sessions.authorized(
        access,
        context,
        async (c, u) => {
          const m = await this.repo.match(c, id);
          if (!m) throw missing();
          const ctx = await this.context(c, m.tournament_id, u.id, false);
          if (
            !ctx.moderator &&
            u.id !== m.home_id &&
            u.id !== m.away_id &&
            !(await this.repo.delegated(c, id, u.id))
          )
            throw forbidden();
          if (ctx.tournament.status === 'finished') return { items: [] };
          if (!this.storage)
            throw new ApiError(
              503,
              'STORAGE_UNAVAILABLE',
              'El almacenamiento no está disponible.',
            );
          const items = [];
          for (const e of await this.repo.evidence(c, id))
            items.push({
              id: e.id,
              contentType: e.content_type,
              size: e.size,
              ...(await this.storage.signedUrl(e.object_key)),
            });
          return { items };
        },
        true,
      ),
    );
  }
  async inspectEvidenceForSafetyReport(
    client: PoolClient,
    actorUserId: string,
    evidenceId: string,
  ) {
    const row = await this.repo.evidenceById(client, evidenceId);
    if (!row) return undefined;
    const m = await this.repo.match(client, row.match_id);
    if (!m) return undefined;
    const ctx = await this.context(client, m.tournament_id, actorUserId, false);
    if (
      !ctx.moderator &&
      actorUserId !== m.home_id &&
      actorUserId !== m.away_id &&
      !(await this.repo.delegated(client, m.id, actorUserId))
    ) {
      throw forbidden();
    }
    if (ctx.tournament.status === 'finished') return undefined;
    return {
      evidenceId: row.id,
      matchId: m.id,
      tournamentId: m.tournament_id,
      reporterId: row.reporter_id,
      objectKey: row.object_key,
      contentType: row.content_type,
      size: row.size,
      createdAt: row.created_at.toISOString(),
    };
  }
  async audit(
    access: string,
    context: BrowserContext,
    id: string,
    q: { page: number; limit: number },
  ) {
    return this.safe(() =>
      this.sessions.authorized(
        access,
        context,
        async (c, u) => {
          const m = await this.repo.match(c, id);
          if (!m) throw missing();
          const ctx = await this.context(c, m.tournament_id, u.id, false);
          if (!ctx.moderator && u.id !== m.home_id && u.id !== m.away_id)
            throw forbidden();
          return {
            page: q.page,
            limit: q.limit,
            items: (
              await this.repo.audits(c, id, q.limit, (q.page - 1) * q.limit)
            ).map((a) => ({
              id: a.id,
              action: a.action,
              data: a.data,
              actorPublicId: a.actor_public_id,
              createdAt: a.created_at.toISOString(),
            })),
          };
        },
        true,
      ),
    );
  }
  async autoConfirm() {
    return this.safe(async () => {
      const due = await this.repo.transaction((c) => this.repo.due(c));
      let confirmed = 0;
      for (const { id } of due)
        await this.repo.transaction(async (c) => {
          const ctx = await this.lockedForJob(c, id);
          if (!ctx) return;
          const r = await this.repo.report(c, id);
          if (
            ctx.status !== 'reported' ||
            !r ||
            !(await this.repo.expired(c, id))
          )
            return;
          await this.confirmed(
            c,
            ctx,
            { homeScore: r.home_score, awayScore: r.away_score },
            null,
            'auto_confirmed',
          );
          confirmed++;
        });
      return { confirmed };
    });
  }
  private async lockedForJob(c: PoolClient, id: string) {
    const m = await this.repo.match(c, id);
    if (!m) return;
    const t = await this.tournaments.competitionContext(c, m.tournament_id);
    if (t.status !== 'in_progress') return;
    return this.repo.match(c, id);
  }
  async cleanupEvidence() {
    if (!this.storage) return { deleted: 0 };
    let deleted = 0;
    const garbage = await this.repo.transaction((c) => this.repo.garbage(c));
    for (const e of garbage) {
      await this.deleteWithCoordination(e.object_key);
      await this.repo.transaction((c) => this.repo.deleted(c, e.id));
      deleted++;
    }
    const orphans = await this.repo.transaction((c) =>
      this.repo.orphanUploads(c),
    );
    for (const key of orphans) {
      await this.deleteWithCoordination(key);
      await this.repo.transaction((c) => this.repo.consumeUploads(c, [key]));
      deleted++;
    }
    return { deleted };
  }
  async recoverGroupTransitions() {
    const pending = await this.repo.transaction((c) =>
      this.groupsRepo.pending(c),
    );
    let advanced = 0;
    for (const { tournament_id: id } of pending)
      await this.repo.transaction(async (c) => {
        if (await this.transitionGroups(c, id)) advanced++;
      });
    return { advanced };
  }
  async runJob(
    job: 'auto_confirm' | 'evidence_cleanup' | 'groups_advancement',
  ) {
    try {
      const result =
        job === 'auto_confirm'
          ? await this.autoConfirm()
          : job === 'groups_advancement'
            ? await this.recoverGroupTransitions()
            : await this.cleanupEvidence();
      await this.repo.jobRun(
        job,
        true,
        'confirmed' in result
          ? result.confirmed
          : 'advanced' in result
            ? result.advanced
            : result.deleted,
      );
      return result;
    } catch (error) {
      await this.repo.jobRun(job, false, 0);
      throw error;
    }
  }
}
