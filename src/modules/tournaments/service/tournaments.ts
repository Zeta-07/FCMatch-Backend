import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { PoolClient } from 'pg';
import { ApiError } from '../../../shared/errors/api-error.js';
import type { BrowserContext } from '../../../shared/types/browser-context.js';
import type { SessionsService } from '../../users/service/sessions.js';
import {
  defaultVisibilityPolicy,
  type VisibilityPolicy,
} from '../../users/service/visibility.js';
import {
  defaultContentModerationReadPort,
  MODERATED_TOURNAMENT_DESCRIPTION,
  MODERATED_TOURNAMENT_NAME,
  type ContentModerationReadPort,
  type TournamentContentModerationFlags,
} from '../../safety/service/content-moderation.js';
import { TournamentsRepository } from '../repository/tournaments.js';
import { tournamentRemoval } from '../dto/tournaments.js';
import { parseDto } from '../../../shared/utils/parse-dto.js';
import {
  emit,
  removalNotificationAudit,
} from '../../notifications/service/notifications.js';
import type {
  CollaboratorInput,
  ConfirmTournamentInput,
  JoinTournamentInput,
  MemberRow,
  PageQuery,
  RemoveMemberInput,
  RemovalConsequences,
  TournamentConfiguration,
  TournamentInput,
  TournamentRow,
  TransferTournamentInput,
} from '../types.js';

const missing = () => new ApiError(404, 'NOT_FOUND', 'Torneo no encontrado.');
const forbidden = () =>
  new ApiError(
    403,
    'FORBIDDEN',
    'No tienes permiso para realizar esta acción.',
  );
const conflict = (message: string) =>
  new ApiError(409, 'TOURNAMENT_STATE_CONFLICT', message);
const invalid = (message: string) =>
  new ApiError(422, 'VALIDATION_ERROR', message);

export class TournamentsService {
  private visibility: VisibilityPolicy = defaultVisibilityPolicy;
  private contentModeration: ContentModerationReadPort =
    defaultContentModerationReadPort;
  private competition?: {
    start(client: PoolClient, id: string, actor: string): Promise<void>;
    withdraw(
      client: PoolClient,
      id: string,
      userId: string,
      actor: string,
    ): Promise<RemovalConsequences>;
    cancel(client: PoolClient, id: string, actor: string): Promise<void>;
  };
  configureCompetition(
    competition: NonNullable<TournamentsService['competition']>,
  ) {
    this.competition = competition;
  }
  setVisibilityPolicy(policy: VisibilityPolicy) {
    this.visibility = policy;
  }
  setContentModeration(port: ContentModerationReadPort) {
    this.contentModeration = port;
  }
  async invalidatePendingInvitationsForBlock(
    client: PoolClient,
    userA: string,
    userB: string,
  ): Promise<number> {
    return this.repo.invalidatePendingInvitationsForBlock(client, userA, userB);
  }
  async inspectForSafetyReport(
    client: PoolClient,
    actorUserId: string,
    tournamentId: string,
  ) {
    const row = await this.repo.get(client, tournamentId);
    if (!row) return undefined;
    if (row.status === 'draft' && row.organizer_id !== actorUserId) {
      return undefined;
    }
    return {
      id: row.id,
      organizerId: row.organizer_id,
      name: row.name,
      description: row.description,
      status: row.status,
    };
  }
  // Internal service boundary: callers retain the same transaction and parent lock.
  async competitionContext(client: PoolClient, id: string, lock = true) {
    return this.required(client, id, lock);
  }
  async competitionByCode(client: PoolClient, code: string) {
    return this.repo.byCode(client, code);
  }
  constructor(
    private readonly repo: TournamentsRepository,
    private readonly sessions: SessionsService,
  ) {}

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

  private page(query: PageQuery) {
    if (
      !Number.isSafeInteger(query.page) ||
      query.page < 1 ||
      query.page > 100_000 ||
      !Number.isInteger(query.limit) ||
      query.limit < 1 ||
      query.limit > 50
    )
      throw invalid('La paginación no es válida.');
  }

  private configuration(
    input: TournamentInput,
    old?: TournamentRow,
  ): TournamentConfiguration {
    const name =
      input.name === undefined
        ? (old?.name ?? null)
        : input.name === null
          ? null
          : input.name.trim();
    const description =
      input.description === undefined
        ? (old?.description ?? null)
        : input.description?.trim() || null;
    const badge = input.badge ?? old?.badge ?? 'generic';
    const format =
      input.format === undefined ? (old?.format ?? null) : input.format;
    const max =
      input.maxParticipants === undefined
        ? (old?.max_participants ?? null)
        : input.maxParticipants;
    const advance =
      input.advanceMode === undefined
        ? (old?.advance_mode ?? null)
        : input.advanceMode;
    const date =
      input.startDate === undefined
        ? (old?.start_date ?? null)
        : input.startDate === null
          ? null
          : new Date(input.startDate);
    if (name !== null && (name.length < 1 || name.length > 120))
      throw invalid('El nombre debe tener entre 1 y 120 caracteres.');
    if (description !== null && description.length > 2000)
      throw invalid('La descripción no puede superar los 2000 caracteres.');
    if (!['generic', 'shield', 'trophy'].includes(badge))
      throw invalid('La insignia no es válida.');
    if (format !== null && !['league', 'knockout', 'groups'].includes(format))
      throw invalid('El formato no es válido.');
    if (advance !== null && !['free', 'rounds'].includes(advance))
      throw invalid('La modalidad de avance no es válida.');
    if (
      max !== null &&
      (!format ||
        !Number.isInteger(max) ||
        max < 8 ||
        max > (format === 'league' ? 20 : format === 'groups' ? 32 : 64))
    )
      throw invalid(
        'La cantidad de participantes no es válida para el formato.',
      );
    if (advance !== null && (!format || format === 'knockout'))
      throw invalid('La modalidad de avance solo se aplica a Liga y Grupos.');
    if (date !== null && !Number.isFinite(date.getTime()))
      throw invalid('La fecha de inicio no es válida.');
    const complete =
      name !== null &&
      format !== null &&
      max !== null &&
      (format === 'knockout' || advance !== null);
    if (old?.status === 'open' && !complete)
      throw conflict(
        'Un torneo abierto debe mantener una configuración completa.',
      );
    if (
      input.publication !== undefined &&
      !['draft', 'open'].includes(input.publication)
    )
      throw invalid('La intención de publicación no es válida.');
    if (old?.status === 'open' && input.publication === 'draft')
      throw conflict('Un torneo publicado no puede volver a borrador.');
    if (input.publication === 'open' && !complete)
      throw invalid('Completa la configuración antes de publicar el torneo.');
    const publicationMode =
      input.publication !== undefined
        ? 'explicit'
        : (old?.publication_mode ?? 'legacy');
    const status =
      input.publication === 'open'
        ? 'open'
        : input.publication === 'draft'
          ? 'draft'
          : old?.status === 'open'
            ? 'open'
            : publicationMode === 'explicit'
              ? 'draft'
              : complete
                ? 'open'
                : 'draft';
    return {
      name,
      description,
      badge,
      format,
      max_participants: max,
      advance_mode: advance,
      start_date: date,
      status,
      publication_mode: publicationMode,
    };
  }

  private view(
    row: TournamentRow,
    privateView = false,
    moderation?: TournamentContentModerationFlags,
  ) {
    return {
      id: row.id,
      name:
        moderation?.nameHidden && row.name !== null
          ? MODERATED_TOURNAMENT_NAME
          : row.name,
      description:
        moderation?.descriptionHidden && row.description !== null
          ? MODERATED_TOURNAMENT_DESCRIPTION
          : row.description,
      badge: row.badge,
      format: row.format,
      maxParticipants: row.max_participants,
      advanceMode: row.advance_mode,
      startDate: row.start_date?.toISOString() ?? null,
      status: row.status,
      participantCount: row.participant_count,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
      ...(privateView
        ? { inviteCode: row.invite_code, joinLink: `/join/${row.invite_code}` }
        : {}),
    };
  }

  private async projectedView(
    client: PoolClient,
    row: TournamentRow,
    privateView = false,
  ) {
    const mod = (
      await this.contentModeration.getHiddenTournamentFields(client, [
        { id: row.id, name: row.name, description: row.description },
      ])
    ).get(row.id);
    return this.view(row, privateView, mod);
  }

  private memberView(row: MemberRow, owner: string, avatarSuppressed = false) {
    return {
      id: row.id,
      publicId: row.public_id,
      publicNumber: row.public_number,
      username: row.username,
      isParticipant: row.is_participant,
      isCollaborator: row.is_collaborator,
      isOrganizer: row.user_id === owner,
      status: row.status,
      participationStatus: row.participation_status,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
      ...(avatarSuppressed ? { avatarSuppressed: true } : {}),
    };
  }

  private async required(client: PoolClient, id: string, lock = false) {
    const row = await this.repo.get(client, id, lock);
    if (!row) throw missing();
    // A locking SELECT may evaluate scalar subqueries before waiting for another
    // writer. Read the count again after obtaining the parent lock.
    return lock ? (await this.repo.get(client, id))! : row;
  }

  private owner(row: TournamentRow, userId: string) {
    if (row.organizer_id !== userId) throw forbidden();
  }
  private editable(row: TournamentRow) {
    if (row.status !== 'draft' && row.status !== 'open')
      throw conflict(
        'Esta operación solo está disponible antes de iniciar el torneo.',
      );
  }
  private confirm(input: ConfirmTournamentInput) {
    if (input.confirm !== true) throw invalid('Debes confirmar la operación.');
  }
  private async visible(
    client: PoolClient,
    row: TournamentRow,
    userId: string,
  ) {
    const member = await this.repo.member(client, row.id, userId, true);
    if (!member) throw missing();
    return member;
  }
  private async activeMember(
    client: PoolClient,
    row: TournamentRow,
    memberId: string,
  ) {
    const member = await this.repo.member(client, row.id, memberId);
    if (!member) throw new ApiError(404, 'NOT_FOUND', 'Miembro no encontrado.');
    if (member.status !== 'active')
      throw conflict('El miembro ya no está activo.');
    return member;
  }

  async list(access: string, context: BrowserContext, query: PageQuery) {
    this.page(query);
    return this.safe(() =>
      this.sessions.authorized(
        access,
        context,
        async (client, user) => {
          const result = await this.repo.list(client, user.id, query);
          const hidden = await this.contentModeration.getHiddenTournamentFields(
            client,
            result.items.map((row) => ({
              id: row.id,
              name: row.name,
              description: row.description,
            })),
          );
          return {
            ...query,
            total: result.total,
            items: result.items.map((row) =>
              this.view(row, true, hidden.get(row.id)),
            ),
          };
        },
        true,
      ),
    );
  }

  async create(
    access: string,
    context: BrowserContext,
    input: TournamentInput,
  ) {
    return this.safe(() =>
      this.sessions.authorized(access, context, async (client, user) => {
        await this.sessions.assertActorNotRestricted(
          client,
          user.id,
          'Tu cuenta tiene una restricción temporal y no puede crear nuevos torneos.',
        );
        const configuration = this.configuration(input);
        // Retry an extremely unlikely code collision without aborting the surrounding auth transaction.
        for (let attempt = 0; attempt < 3; attempt++) {
          const code = randomBytes(24).toString('base64url');
          const row = await this.repo.create(
            client,
            user.id,
            code,
            configuration,
          );
          if (row) return this.view(row, true);
        }
        throw new ApiError(
          503,
          'SERVICE_UNAVAILABLE',
          'No se pudo generar el código del torneo. Inténtalo de nuevo.',
        );
      }),
    );
  }

  async get(access: string, context: BrowserContext, id: string) {
    return this.safe(() =>
      this.sessions.authorized(
        access,
        context,
        async (client, user) => {
          const row = await this.required(client, id);
          await this.visible(client, row, user.id);
          return this.projectedView(client, row, true);
        },
        true,
      ),
    );
  }

  async preview(code: string) {
    return this.safe(() =>
      this.repo.publicRead(async (client) => {
        if (!/^[A-Za-z0-9_-]{32}$/.test(code)) throw missing();
        const row = await this.repo.byCode(client, code);
        if (!row || row.status === 'draft') throw missing();
        return {
          ...(await this.projectedView(client, row)),
          canJoin:
            row.status === 'open' &&
            row.participant_count < row.max_participants!,
          access:
            row.status === 'open' &&
            row.participant_count < row.max_participants!
              ? ('join' as const)
              : ('spectator' as const),
        };
      }),
    );
  }

  async spectator(code: string) {
    return this.preview(code);
  }

  async members(
    access: string,
    context: BrowserContext,
    id: string,
    query: PageQuery,
  ) {
    this.page(query);
    return this.safe(() =>
      this.sessions.authorized(
        access,
        context,
        async (client, user) => {
          const row = await this.required(client, id);
          await this.visible(client, row, user.id);
          const result = await this.repo.members(client, id, query);
          const blockedIds = new Set(
            await this.visibility.blockedUserIds(client, user.id),
          );
          const hiddenUsers = await this.contentModeration.getHiddenUserFields(
            client,
            result.items.map((member) => ({
              id: member.user_id,
              avatarKey: member.avatar_key ?? null,
              leagueName: null,
            })),
          );
          return {
            ...query,
            total: result.total,
            items: result.items.map((member) =>
              this.memberView(
                member,
                row.organizer_id,
                blockedIds.has(member.user_id) ||
                  Boolean(hiddenUsers.get(member.user_id)?.avatarHidden),
              ),
            ),
          };
        },
        true,
      ),
    );
  }

  async update(
    access: string,
    context: BrowserContext,
    id: string,
    input: TournamentInput,
  ) {
    return this.safe(() =>
      this.sessions.authorized(access, context, async (client, user) => {
        const row = await this.required(client, id, true);
        this.owner(row, user.id);
        this.editable(row);
        const configuration = this.configuration(input, row);
        if (row.status === 'draft' && configuration.status === 'open') {
          await this.sessions.assertActorNotRestricted(
            client,
            user.id,
            'Tu cuenta tiene una restricción temporal y no puede publicar borradores.',
          );
        }
        if (row.participant_count > (configuration.max_participants ?? 0))
          throw conflict(
            'La capacidad no puede ser inferior a los participantes inscritos.',
          );
        const updated = await this.repo.update(client, id, configuration);
        return this.projectedView(client, updated, true);
      }),
    );
  }

  async join(
    access: string,
    context: BrowserContext,
    id: string,
    input: JoinTournamentInput,
  ) {
    return this.safe(() =>
      this.sessions.authorized(access, context, async (client, user) => {
        const row = await this.required(client, id, true);
        const supplied = Buffer.from(input.code);
        const expected = Buffer.from(row.invite_code);
        if (
          supplied.length !== expected.length ||
          !timingSafeEqual(supplied, expected)
        )
          throw missing();
        if (row.status !== 'open')
          throw conflict('Las inscripciones no están abiertas.');
        const existing = await this.repo.member(client, id, user.id, true);
        if (existing && ['expelled', 'disqualified'].includes(existing.status))
          throw conflict(
            'No puedes volver a inscribirte tras una expulsión o descalificación.',
          );
        if (existing?.is_participant && existing.status === 'active')
          return {
            outcome: 'joined' as const,
            tournament: await this.projectedView(client, row, true),
            member: this.memberView(existing, row.organizer_id),
          };
        await this.sessions.assertActorNotRestricted(
          client,
          user.id,
          'Tu cuenta tiene una restricción temporal y no puede inscribirse en nuevos torneos.',
        );
        if (row.participant_count >= row.max_participants!)
          return {
            outcome: 'spectator' as const,
            tournament: await this.projectedView(client, row),
          };
        const member = await this.repo.join(client, id, user.id);
        return {
          outcome: 'joined' as const,
          tournament: await this.projectedView(
            client,
            (await this.repo.get(client, id))!,
            true,
          ),
          member: this.memberView(member, row.organizer_id),
        };
      }),
    );
  }

  async collaborator(
    access: string,
    context: BrowserContext,
    id: string,
    memberId: string,
    input: CollaboratorInput,
  ) {
    return this.safe(async () => {
      const targetUserId = input.enabled
        ? await this.repo.memberUserId(id, memberId)
        : undefined;
      return this.sessions.authorizedWithUsers(
        access,
        context,
        targetUserId ? [targetUserId] : [],
        async (client, user) => {
          const row = await this.required(client, id, true);
          this.owner(row, user.id);
          if (row.status !== 'in_progress') this.editable(row);
          const member = await this.activeMember(client, row, memberId);
          if (member.user_id === row.organizer_id)
            throw conflict('El organizador ya tiene permisos de moderación.');
          if (
            input.enabled &&
            !member.is_collaborator &&
            !member.is_participant
          )
            throw conflict(
              'Los nuevos colaboradores deben ser jugadores activos del torneo.',
            );
          if (input.enabled && !member.is_collaborator) {
            await this.sessions.assertTargetNotRestricted(
              client,
              member.user_id,
              'El usuario seleccionado no puede ser designado colaborador en este momento.',
            );
          }
          await this.repo.collaborator(client, memberId, input.enabled);
          return this.memberView(
            (await this.repo.member(client, id, memberId))!,
            row.organizer_id,
          );
        },
      );
    });
  }

  async transfer(
    access: string,
    context: BrowserContext,
    id: string,
    input: TransferTournamentInput,
  ) {
    return this.safe(async () => {
      const recipientUserId = await this.repo.memberUserId(id, input.memberId);
      return this.sessions.authorizedWithUsers(
        access,
        context,
        recipientUserId ? [recipientUserId] : [],
        async (client, user) => {
          const row = await this.required(client, id, true);
          this.owner(row, user.id);
          if (row.status !== 'in_progress') this.editable(row);
          this.confirm(input);
          const member = await this.activeMember(client, row, input.memberId);
          if (member.user_id === user.id)
            throw conflict('Ya eres el organizador.');
          if (!member.is_participant && !member.is_collaborator)
            throw conflict(
              'El nuevo organizador debe ser participante o colaborador.',
            );
          await this.sessions.assertTargetNotRestricted(
            client,
            member.user_id,
            'El usuario seleccionado no puede asumir la organización en este momento.',
          );
          await this.repo.transfer(client, id, member.user_id);
          const blockedWithNewOrganizer = await this.visibility.blockedUserIds(
            client,
            member.user_id,
          );
          if (blockedWithNewOrganizer.length) {
            await this.repo.invalidatePendingInvitationsForUsers?.(
              client,
              id,
              blockedWithNewOrganizer,
              'blocked',
            );
          }
          return this.projectedView(
            client,
            (await this.repo.get(client, id))!,
            true,
          );
        },
      );
    });
  }

  async remove(
    access: string,
    context: BrowserContext,
    id: string,
    memberId: string,
    input: RemoveMemberInput,
  ) {
    return this.safe(() =>
      this.sessions.authorized(access, context, async (client, user) => {
        const row = await this.required(client, id, true);
        if (row.status !== 'in_progress') this.editable(row);
        input = parseDto(tournamentRemoval, input);
        this.confirm(input);
        if (row.status !== 'open' && row.status !== 'in_progress')
          throw conflict(
            'La gestión de retiros requiere inscripciones abiertas.',
          );
        const member = await this.activeMember(client, row, memberId);
        if (input.reason === 'withdrawn') {
          if (member.user_id !== user.id) throw forbidden();
        } else {
          this.owner(row, user.id);
          if (!['expelled', 'disqualified'].includes(input.reason))
            throw invalid('El motivo no es válido.');
        }
        if (member.user_id === row.organizer_id && input.reason !== 'withdrawn')
          throw conflict('No puedes expulsar o descalificar al organizador.');
        if (!member.is_participant)
          throw conflict('El miembro no participa en el torneo.');
        if (row.status === 'in_progress' && !this.competition)
          throw conflict('La competición no está disponible.');
        await this.repo.remove(
          client,
          memberId,
          input.reason,
          input.reason === 'withdrawn' &&
            (member.user_id === row.organizer_id || member.is_collaborator),
        );
        if (input.reason === 'expelled' || input.reason === 'disqualified') {
          await this.repo.invalidatePendingInvitationsForMember?.(
            client,
            id,
            member.user_id,
            'member_ineligible',
          );
        }
        const consequences: RemovalConsequences = (row.status === 'in_progress'
          ? await this.competition!.withdraw(
              client,
              id,
              member.user_id,
              user.id,
            )
          : undefined) ?? {
          affectedPlayerIds: [member.user_id],
          cancelledMatchIds: [],
          woMatchIds: [],
          woTieIds: [],
          confirmedMatchIdsPreserved: [],
          regularResultsExcluded: false,
          classificationFrozen: false,
        };
        const after = (await this.repo.member(client, id, memberId))!;
        const terminal = (await this.repo.get(client, id))!;
        const auditId = await this.repo.removalAudit(client, id, user.id, {
          memberId,
          affectedUserId: member.user_id,
          reason: input.reason,
          explanation: input.explanation ?? null,
          format: row.format,
          tournamentStatusBefore: row.status,
          tournamentStatusAfter: terminal.status,
          participationStatusBefore: member.participation_status,
          participationStatusAfter: after.participation_status,
          administrativePermissionsRetained:
            after.status === 'active' &&
            (after.is_collaborator || after.user_id === terminal.organizer_id),
          consequences: {
            ...consequences,
            releasedSlot: true,
            completionReason: terminal.completion_reason,
          },
        });
        await emit(client, {
          type:
            input.reason === 'withdrawn'
              ? 'participation_withdrawn'
              : input.reason === 'disqualified'
                ? 'participation_disqualified'
                : 'participation_expelled',
          eventKey: `member-removal:${auditId}`,
          target: { kind: 'tournament', id, section: 'overview' },
          recipientIds: consequences.affectedPlayerIds.filter(
            (recipient) =>
              input.reason !== 'withdrawn' || recipient !== user.id,
          ),
        });
        return this.memberView(after, row.organizer_id);
      }),
    );
  }

  private async removalView(
    client: PoolClient,
    tournamentId: string,
    member: MemberRow,
  ) {
    if (
      !['withdrawn', 'expelled', 'disqualified'].includes(
        member.participation_status,
      )
    )
      throw missing();
    const detail = await this.repo.removalDetail(
      client,
      tournamentId,
      member.id,
    );
    if (!detail) throw missing();
    const reason = detail.data.reason;
    if (
      reason !== 'withdrawn' &&
      reason !== 'expelled' &&
      reason !== 'disqualified'
    )
      throw missing();
    return {
      memberId: member.id,
      reason,
      explanation:
        typeof detail.data.explanation === 'string'
          ? detail.data.explanation
          : null,
      createdAt: detail.created_at.toISOString(),
    };
  }

  async selfRemoval(access: string, context: BrowserContext, id: string) {
    return this.safe(() =>
      this.sessions.authorized(
        access,
        context,
        async (client, user) => {
          await this.required(client, id);
          const member = await this.repo.member(client, id, user.id, true);
          if (!member) throw missing();
          return this.removalView(client, id, member);
        },
        true,
      ),
    );
  }

  async removalNotice(
    access: string,
    context: BrowserContext,
    id: string,
    notificationId: string,
  ) {
    return this.safe(() =>
      this.sessions.authorized(
        access,
        context,
        async (client, user) => {
          const event = await removalNotificationAudit(
            client,
            user.id,
            notificationId,
            id,
          );
          const row = await this.required(client, id);
          const audit = await this.repo.removalNoticeAudit(
            client,
            id,
            event.auditId,
          );
          const reason = audit?.data.reason;
          if (
            !audit ||
            !['withdrawn', 'expelled', 'disqualified'].includes(reason ?? '') ||
            !audit.data.affectedUserId ||
            (event.type !== 'participation_ended' &&
              event.type !== `participation_${reason}`)
          )
            throw missing();
          const self = audit.data.affectedUserId === user.id;
          const viewer = await this.repo.member(client, id, user.id, true);
          const organization =
            row.organizer_id === user.id ||
            Boolean(viewer?.status === 'active' && viewer.is_collaborator);
          return {
            reason: reason as 'withdrawn' | 'expelled' | 'disqualified',
            audience: self
              ? ('self' as const)
              : organization
                ? ('organization' as const)
                : ('opponent' as const),
            explanation:
              (self || organization) &&
              typeof audit.data.explanation === 'string'
                ? audit.data.explanation
                : null,
            createdAt: audit.created_at.toISOString(),
          };
        },
        true,
      ),
    );
  }

  async removal(
    access: string,
    context: BrowserContext,
    id: string,
    memberId: string,
  ) {
    return this.safe(() =>
      this.sessions.authorized(
        access,
        context,
        async (client, user) => {
          const row = await this.required(client, id);
          const member = await this.repo.member(client, id, memberId);
          if (!member) throw missing();
          const self = member.user_id === user.id;
          let authorized = self;
          if (!authorized && row.organizer_id === user.id) authorized = true;
          if (!authorized) {
            const viewer = await this.repo.member(client, id, user.id, true);
            authorized = Boolean(
              viewer && viewer.status === 'active' && viewer.is_collaborator,
            );
          }
          if (!authorized) throw missing();
          return this.removalView(client, id, member);
        },
        true,
      ),
    );
  }

  async cancel(
    access: string,
    context: BrowserContext,
    id: string,
    input: ConfirmTournamentInput,
  ) {
    return this.safe(() =>
      this.sessions.authorized(access, context, async (client, user) => {
        const row = await this.required(client, id, true);
        this.owner(row, user.id);
        if (row.status !== 'in_progress') this.editable(row);
        this.confirm(input);
        if (row.status === 'in_progress') {
          if (!this.competition)
            throw conflict('La competición no está disponible.');
          await this.competition.cancel(client, id, user.id);
        }
        await this.repo.cancel(client, id);
        await this.repo.invalidatePendingInvitationsForTournament?.(
          client,
          id,
          'tournament_cancelled',
        );
        return this.projectedView(
          client,
          (await this.repo.get(client, id))!,
          true,
        );
      }),
    );
  }

  async start(access: string, context: BrowserContext, id: string) {
    return this.safe(() =>
      this.sessions.authorized(access, context, async (client, user) => {
        const row = await this.required(client, id, true);
        this.owner(row, user.id);
        if (row.status !== 'open')
          throw conflict('Solo puede iniciarse un torneo abierto.');
        if (
          this.competition &&
          ['knockout', 'league', 'groups'].includes(row.format ?? '')
        ) {
          await this.competition.start(client, id, user.id);
          await this.repo.invalidatePendingInvitationsForTournament?.(
            client,
            id,
            'tournament_closed',
          );
          return this.projectedView(
            client,
            (await this.repo.get(client, id))!,
            true,
          );
        }
        throw new ApiError(
          409,
          'COMPETITION_NOT_AVAILABLE',
          'El inicio de la competición todavía no está disponible.',
        );
      }),
    );
  }
}
