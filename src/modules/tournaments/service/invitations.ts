import type { PoolClient } from 'pg';
import { ApiError } from '../../../shared/errors/api-error.js';
import type { SocialLimitsConfig } from '../../../shared/config/social.js';
import type { AvatarStorage } from '../../../shared/storage/avatars.js';
import type { BrowserContext } from '../../../shared/types/browser-context.js';
import type { SessionsService } from '../../users/service/sessions.js';
import type {
  FriendsService,
  SocialUserSummary,
} from '../../friends/service/friends.js';
import { emit } from '../../notifications/service/notifications.js';
import {
  defaultContentModerationReadPort,
  MODERATED_LEAGUE_NAME,
  MODERATED_TOURNAMENT_DESCRIPTION,
  MODERATED_TOURNAMENT_NAME,
  type ContentModerationReadPort,
  type TournamentContentModerationFlags,
  type UserContentModerationFlags,
} from '../../safety/service/content-moderation.js';
import { TournamentsRepository } from '../repository/tournaments.js';
import {
  TournamentInvitationsRepository,
  type TournamentInvitationRow,
  type TournamentInvitationStatus,
} from '../repository/invitations.js';
import type {
  EligibleFriendsQuery,
  InvitationsQuery,
} from '../dto/invitations.js';
import type {
  TournamentFormat,
  TournamentRow,
  TournamentStatus,
} from '../types.js';

export type TournamentInvitationItem = {
  id: string;
  status: TournamentInvitationStatus;
  tournamentId: string;
  tournamentName: string | null;
  tournamentFormat: TournamentFormat | null;
  tournamentStatus: TournamentStatus;
  occupiedSlots: number;
  maxParticipants: number | null;
  alreadyMember: boolean;
  canAccept: boolean;
  inviter: SocialUserSummary;
  currentOrganizer: SocialUserSummary;
  invitee: SocialUserSummary;
  createdAt: string;
  respondedAt: string | null;
};

export type TournamentInvitationsPage = {
  page: number;
  limit: number;
  total: number;
  items: TournamentInvitationItem[];
};

export type AcceptTournamentInvitationResult = {
  outcome: 'joined' | 'already_member';
  invitation: TournamentInvitationItem;
  tournament: {
    id: string;
    name: string | null;
    description: string | null;
    badge: 'generic' | 'shield' | 'trophy';
    format: TournamentFormat | null;
    maxParticipants: number | null;
    advanceMode: 'free' | 'rounds' | null;
    startDate: string | null;
    status: TournamentStatus;
    participantCount: number;
    createdAt: string;
    updatedAt: string;
    inviteCode: string;
    joinLink: string;
  };
};

export type EligibleFriendState =
  | 'eligible'
  | 'pending_invitation'
  | 'already_member'
  | 'cooldown'
  | 'tournament_full'
  | 'tournament_closed';

export type EligibleFriendItem = {
  user: SocialUserSummary;
  state: EligibleFriendState;
  cooldownUntil: string | null;
};

export type EligibleFriendsPage = {
  page: number;
  limit: number;
  total: number;
  tournamentFull: boolean;
  tournamentOpen: boolean;
  items: EligibleFriendItem[];
};

const notFound = (message = 'Invitación no encontrada.') =>
  new ApiError(404, 'NOT_FOUND', message);

const forbidden = (message = 'No tienes permiso para realizar esta acción.') =>
  new ApiError(403, 'FORBIDDEN', message);

function tournamentDetailView(
  row: TournamentRow,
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
    inviteCode: row.invite_code,
    joinLink: `/join/${row.invite_code}`,
  };
}

export class TournamentInvitationsService {
  private contentModeration: ContentModerationReadPort =
    defaultContentModerationReadPort;
  constructor(
    private readonly repo: TournamentInvitationsRepository,
    private readonly tournamentsRepo: TournamentsRepository,
    private readonly sessions: SessionsService,
    private readonly friends: FriendsService,
    private readonly storage: AvatarStorage | null,
    private readonly limits: SocialLimitsConfig,
  ) {}

  setContentModeration(port: ContentModerationReadPort) {
    this.contentModeration = port;
  }

  private async userSummary(
    user: {
      publicId: string;
      publicNumber: string | number;
      username: string;
      leagueName: string | null;
      avatarKey: string | null;
    },
    suppressed: boolean,
    moderation?: UserContentModerationFlags,
  ): Promise<SocialUserSummary> {
    const avatarSuppressed = suppressed || Boolean(moderation?.avatarHidden);
    const leagueModerated = Boolean(moderation?.leagueNameHidden);
    let avatar: { url: string; expiresAt: string } | null = null;
    if (!avatarSuppressed && user.avatarKey && this.storage) {
      avatar = await this.storage.sign(user.avatarKey).catch(() => null);
    }
    return {
      publicId: user.publicId,
      publicNumber: String(user.publicNumber),
      username: user.username,
      leagueName: suppressed
        ? null
        : leagueModerated
          ? MODERATED_LEAGUE_NAME
          : user.leagueName,
      avatar,
      avatarSuppressed,
    };
  }

  private async toInvitationItem(
    client: PoolClient,
    viewerId: string,
    row: TournamentInvitationRow,
    viewerBlockedIds?: ReadonlySet<string>,
  ): Promise<TournamentInvitationItem> {
    const policy = this.friends.visibilityPolicy();
    const blockedSet =
      viewerBlockedIds ??
      new Set(await policy.blockedUserIds(client, viewerId));
    const blockedWithInviter =
      row.invitee_id === viewerId
        ? blockedSet.has(row.inviter_id)
        : await policy.isBlockedBetween(client, row.invitee_id, row.inviter_id);
    const blockedWithOrganizer =
      row.invitee_id === viewerId
        ? blockedSet.has(row.organizer_id)
        : await policy.isBlockedBetween(
            client,
            row.invitee_id,
            row.organizer_id,
          );
    const hasSlot =
      row.max_participants !== null &&
      row.occupied_slots < row.max_participants;
    const canAccept =
      row.status === 'pending' &&
      row.tournament_status === 'open' &&
      !row.ineligible_member &&
      !blockedWithInviter &&
      !blockedWithOrganizer &&
      (row.already_member || hasSlot);

    const hiddenUsers = await this.contentModeration.getHiddenUserFields(
      client,
      [
        {
          id: row.inviter_id,
          avatarKey: row.inviter_avatar_key,
          leagueName: row.inviter_league_name,
        },
        {
          id: row.organizer_id,
          avatarKey: row.organizer_avatar_key,
          leagueName: row.organizer_league_name,
        },
        {
          id: row.invitee_id,
          avatarKey: row.invitee_avatar_key,
          leagueName: row.invitee_league_name,
        },
      ],
    );
    const hiddenTournaments =
      await this.contentModeration.getHiddenTournamentFields(client, [
        { id: row.tournament_id, name: row.tournament_name, description: null },
      ]);
    const tournamentMod = hiddenTournaments.get(row.tournament_id);

    const inviter = await this.userSummary(
      {
        publicId: row.inviter_public_id,
        publicNumber: row.inviter_public_number,
        username: row.inviter_username,
        leagueName: row.inviter_league_name,
        avatarKey: row.inviter_avatar_key,
      },
      row.inviter_id !== viewerId && blockedSet.has(row.inviter_id),
      hiddenUsers.get(row.inviter_id),
    );
    const currentOrganizer = await this.userSummary(
      {
        publicId: row.organizer_public_id,
        publicNumber: row.organizer_public_number,
        username: row.organizer_username,
        leagueName: row.organizer_league_name,
        avatarKey: row.organizer_avatar_key,
      },
      row.organizer_id !== viewerId && blockedSet.has(row.organizer_id),
      hiddenUsers.get(row.organizer_id),
    );
    const invitee = await this.userSummary(
      {
        publicId: row.invitee_public_id,
        publicNumber: row.invitee_public_number,
        username: row.invitee_username,
        leagueName: row.invitee_league_name,
        avatarKey: row.invitee_avatar_key,
      },
      row.invitee_id !== viewerId && blockedSet.has(row.invitee_id),
      hiddenUsers.get(row.invitee_id),
    );

    return {
      id: row.id,
      status: row.status,
      tournamentId: row.tournament_id,
      tournamentName:
        tournamentMod?.nameHidden && row.tournament_name !== null
          ? MODERATED_TOURNAMENT_NAME
          : row.tournament_name,
      tournamentFormat: row.tournament_format,
      tournamentStatus: row.tournament_status,
      occupiedSlots: row.occupied_slots,
      maxParticipants: row.max_participants,
      alreadyMember: row.already_member,
      canAccept,
      inviter,
      currentOrganizer,
      invitee,
      createdAt: row.created_at.toISOString(),
      respondedAt: row.responded_at ? row.responded_at.toISOString() : null,
    };
  }

  private async lockTournament(client: PoolClient, tournamentId: string) {
    const locked = await this.tournamentsRepo.get(client, tournamentId, true);
    if (!locked) throw notFound('Torneo no encontrado.');
    // Releer recuento de participantes una vez adquirido el lock del torneo.
    return (await this.tournamentsRepo.get(client, tournamentId))!;
  }

  async listReceived(
    access: string,
    context: BrowserContext,
    query: InvitationsQuery,
  ): Promise<TournamentInvitationsPage> {
    return this.sessions.authorized(
      access,
      context,
      async (client, actor) => {
        const page = await this.repo.listForInvitee(
          client,
          actor.id,
          query.status,
          query.page,
          query.limit,
        );
        const blockedIds = new Set(
          await this.friends
            .visibilityPolicy()
            .blockedUserIds(client, actor.id),
        );
        const items: TournamentInvitationItem[] = [];
        for (const row of page.items) {
          items.push(
            await this.toInvitationItem(client, actor.id, row, blockedIds),
          );
        }
        return {
          page: query.page,
          limit: query.limit,
          total: page.total,
          items,
        };
      },
      true,
    );
  }

  async getInvitation(
    access: string,
    context: BrowserContext,
    id: string,
  ): Promise<TournamentInvitationItem> {
    return this.sessions.authorized(
      access,
      context,
      async (client, actor) => {
        const row = await this.repo.findById(client, id, false);
        if (
          !row ||
          (row.invitee_id !== actor.id && row.organizer_id !== actor.id)
        ) {
          throw notFound();
        }
        return this.toInvitationItem(client, actor.id, row);
      },
      true,
    );
  }

  async listSentForTournament(
    access: string,
    context: BrowserContext,
    tournamentId: string,
    query: InvitationsQuery,
  ): Promise<TournamentInvitationsPage> {
    return this.sessions.authorized(
      access,
      context,
      async (client, actor) => {
        const tournament = await this.tournamentsRepo.get(client, tournamentId);
        if (!tournament) throw notFound('Torneo no encontrado.');
        if (tournament.organizer_id !== actor.id) {
          throw forbidden(
            'Solo el organizador actual puede gestionar invitaciones del torneo.',
          );
        }
        const page = await this.repo.listForTournament(
          client,
          tournamentId,
          query.status,
          query.page,
          query.limit,
        );
        const blockedIds = new Set(
          await this.friends
            .visibilityPolicy()
            .blockedUserIds(client, actor.id),
        );
        const items: TournamentInvitationItem[] = [];
        for (const row of page.items) {
          items.push(
            await this.toInvitationItem(client, actor.id, row, blockedIds),
          );
        }
        return {
          page: query.page,
          limit: query.limit,
          total: page.total,
          items,
        };
      },
      true,
    );
  }

  async listEligibleFriends(
    access: string,
    context: BrowserContext,
    tournamentId: string,
    query: EligibleFriendsQuery,
  ): Promise<EligibleFriendsPage> {
    return this.sessions.authorized(
      access,
      context,
      async (client, actor) => {
        const tournament = await this.tournamentsRepo.get(client, tournamentId);
        if (!tournament) throw notFound('Torneo no encontrado.');
        if (tournament.organizer_id !== actor.id) {
          throw forbidden(
            'Solo el organizador actual puede invitar amigos al torneo.',
          );
        }
        const ineligibleIds = await this.repo.ineligibleMemberUserIds(
          client,
          tournamentId,
        );
        const friendsPage = await this.friends.searchActiveFriendsInTx(
          client,
          actor.id,
          {
            query: query.query,
            excludeUserIds: ineligibleIds,
            page: query.page,
            limit: query.limit,
          },
        );
        const tournamentOpen = tournament.status === 'open';
        const tournamentFull =
          tournamentOpen &&
          tournament.max_participants !== null &&
          tournament.participant_count >= tournament.max_participants;
        const friendIds = friendsPage.items.map((item) => item.id);
        const memberRows = await this.repo.tournamentMemberStatesForUsers(
          client,
          tournamentId,
          friendIds,
        );
        const pendingIds = new Set(
          await this.repo.pendingInviteeIdsForTournament(
            client,
            tournamentId,
            friendIds,
          ),
        );
        const cooldownRows = await this.repo.latestCooldownsForTournament(
          client,
          tournamentId,
          friendIds,
        );
        const activeParticipants = new Set(
          memberRows
            .filter((row) => row.is_participant && row.status === 'active')
            .map((row) => row.user_id),
        );
        const cooldownByUser = new Map(
          cooldownRows.map((row) => [row.invitee_user_id, row.responded_at]),
        );
        const cooldownMs =
          this.limits.tournamentInvitations.cooldownMinutes * 60_000;
        const now = Date.now();

        const items: EligibleFriendItem[] = friendsPage.items.map((entry) => {
          if (!tournamentOpen) {
            return {
              user: entry.summary,
              state: 'tournament_closed',
              cooldownUntil: null,
            };
          }
          if (activeParticipants.has(entry.id)) {
            return {
              user: entry.summary,
              state: 'already_member',
              cooldownUntil: null,
            };
          }
          if (pendingIds.has(entry.id)) {
            return {
              user: entry.summary,
              state: 'pending_invitation',
              cooldownUntil: null,
            };
          }
          if (tournamentFull) {
            return {
              user: entry.summary,
              state: 'tournament_full',
              cooldownUntil: null,
            };
          }
          const lastResponded = cooldownByUser.get(entry.id);
          if (lastResponded) {
            const deadline = lastResponded.getTime() + cooldownMs;
            if (deadline > now) {
              return {
                user: entry.summary,
                state: 'cooldown',
                cooldownUntil: new Date(deadline).toISOString(),
              };
            }
          }
          return {
            user: entry.summary,
            state: 'eligible',
            cooldownUntil: null,
          };
        });

        return {
          page: query.page,
          limit: query.limit,
          total: friendsPage.total,
          tournamentFull,
          tournamentOpen,
          items,
        };
      },
      true,
    );
  }

  async sendInvitation(
    access: string,
    context: BrowserContext,
    tournamentId: string,
    targetPublicId: string,
  ): Promise<TournamentInvitationItem> {
    const targetId = await this.friends.resolveTargetUserId(targetPublicId);
    if (!targetId) throw notFound('Usuario no encontrado.');
    return this.sessions.authorizedWithUsers(
      access,
      context,
      [targetId],
      async (client, actor) => {
        await this.sessions.assertActorNotRestricted(
          client,
          actor.id,
          'Tu cuenta tiene una restricción temporal y no puede enviar nuevas invitaciones personales.',
        );
        if (actor.id === targetId) {
          throw new ApiError(
            422,
            'VALIDATION_ERROR',
            'No puedes enviarte una invitación a ti mismo.',
          );
        }
        const tournament = await this.lockTournament(client, tournamentId);
        if (tournament.organizer_id !== actor.id) {
          throw forbidden(
            'Solo el organizador actual puede invitar amigos al torneo.',
          );
        }
        if (tournament.status !== 'open') {
          throw new ApiError(
            409,
            'INVITATION_TOURNAMENT_CLOSED',
            'Solo puedes enviar invitaciones cuando las inscripciones están abiertas.',
          );
        }
        if (
          tournament.max_participants === null ||
          tournament.participant_count >= tournament.max_participants
        ) {
          throw new ApiError(
            409,
            'TOURNAMENT_FULL',
            'El torneo ya completó sus cupos disponibles.',
          );
        }
        const policy = this.friends.visibilityPolicy();
        if (await policy.isBlockedBetween(client, actor.id, targetId)) {
          throw new ApiError(
            409,
            'BLOCKED_RELATIONSHIP',
            'No puedes invitar a este usuario.',
          );
        }
        if (
          !(await this.friends.isFriendsBetween(client, actor.id, targetId))
        ) {
          throw new ApiError(
            409,
            'INVITATION_UNAVAILABLE',
            'Solo puedes enviar invitaciones personales a tus amigos.',
          );
        }
        const existingMember = await this.tournamentsRepo.member(
          client,
          tournamentId,
          targetId,
          true,
        );
        if (existingMember) {
          if (
            existingMember.status === 'expelled' ||
            existingMember.status === 'disqualified'
          ) {
            throw new ApiError(
              409,
              'INVITATION_UNAVAILABLE',
              'Este usuario no puede ser invitado tras una expulsión o descalificación.',
            );
          }
          if (
            existingMember.is_participant &&
            existingMember.status === 'active'
          ) {
            throw new ApiError(
              409,
              'INVITATION_UNAVAILABLE',
              'Este usuario ya participa en el torneo.',
            );
          }
        }
        const pending = await this.repo.findPendingForInvitee(
          client,
          tournamentId,
          targetId,
        );
        if (pending) {
          throw new ApiError(
            409,
            'INVITATION_UNAVAILABLE',
            'Ya existe una invitación pendiente para este usuario en este torneo.',
          );
        }
        const cooldown = await this.repo.latestCooldownForInvitee(
          client,
          tournamentId,
          targetId,
        );
        if (cooldown) {
          const deadline =
            cooldown.responded_at.getTime() +
            this.limits.tournamentInvitations.cooldownMinutes * 60_000;
          if (deadline > Date.now()) {
            throw new ApiError(
              409,
              'COOLDOWN_ACTIVE',
              'Debes esperar antes de volver a invitar a este usuario a este torneo.',
              [{ cooldownUntil: new Date(deadline).toISOString() }],
            );
          }
        }
        const sentHour = await this.repo.countInviterSentSince(
          client,
          actor.id,
          60,
        );
        if (sentHour >= this.limits.tournamentInvitations.maxPerHour) {
          throw new ApiError(
            429,
            'RATE_LIMITED',
            'Alcanzaste el límite de invitaciones por hora. Inténtalo más tarde.',
            [{ retryAfter: 3600 }],
          );
        }
        const sentDay = await this.repo.countInviterSentSince(
          client,
          actor.id,
          1_440,
        );
        if (sentDay >= this.limits.tournamentInvitations.maxPerDay) {
          throw new ApiError(
            429,
            'RATE_LIMITED',
            'Alcanzaste el límite diario de invitaciones. Inténtalo mañana.',
            [{ retryAfter: 86_400 }],
          );
        }

        const created = await this.repo.create(
          client,
          tournamentId,
          actor.id,
          targetId,
        );
        await emit(client, {
          eventKey: `tournament_invitation:${created.id}`,
          type: 'tournament_invitation',
          target: { kind: 'tournament_invitation', id: created.id },
          recipientIds: [targetId],
        });
        const fullRow = (await this.repo.findById(client, created.id, false))!;
        return this.toInvitationItem(client, actor.id, fullRow);
      },
    );
  }

  async revokeInvitation(
    access: string,
    context: BrowserContext,
    tournamentId: string,
    id: string,
  ): Promise<TournamentInvitationItem> {
    const participants = await this.repo.findParticipants(id);
    if (!participants || participants.tournament_id !== tournamentId) {
      throw notFound();
    }
    return this.sessions.authorizedWithUsers(
      access,
      context,
      [
        participants.inviter_user_id,
        participants.invitee_user_id,
        participants.organizer_id,
      ],
      async (client, actor) => {
        const tournament = await this.lockTournament(client, tournamentId);
        if (tournament.organizer_id !== actor.id) {
          throw forbidden(
            'Solo el organizador actual puede revocar invitaciones del torneo.',
          );
        }
        const row = await this.repo.findById(client, id, true);
        if (!row || row.tournament_id !== tournamentId) throw notFound();
        if (row.status !== 'pending') {
          throw new ApiError(
            409,
            'INVITATION_UNAVAILABLE',
            'La invitación ya no está pendiente.',
          );
        }
        const resolved = await this.repo.resolve(client, id, 'revoked');
        if (!resolved) {
          throw new ApiError(
            409,
            'INVITATION_UNAVAILABLE',
            'La invitación ya no está pendiente.',
          );
        }
        const updated = (await this.repo.findById(client, id, false))!;
        return this.toInvitationItem(client, actor.id, updated);
      },
    );
  }

  async acceptInvitation(
    access: string,
    context: BrowserContext,
    id: string,
  ): Promise<AcceptTournamentInvitationResult> {
    const participants = await this.repo.findParticipants(id);
    if (!participants) throw notFound();
    return this.sessions.authorizedWithUsers(
      access,
      context,
      [
        participants.inviter_user_id,
        participants.invitee_user_id,
        participants.organizer_id,
      ],
      async (client, actor) => {
        const tournament = await this.lockTournament(
          client,
          participants.tournament_id,
        );
        const row = await this.repo.findById(client, id, true);
        if (!row) throw notFound();
        if (row.invitee_id !== actor.id) {
          if (tournament.organizer_id === actor.id) {
            throw forbidden(
              'Solo la persona invitada puede aceptar esta invitación.',
            );
          }
          throw notFound();
        }
        if (row.status !== 'pending') {
          throw new ApiError(
            409,
            'INVITATION_UNAVAILABLE',
            'La invitación ya no está disponible.',
          );
        }
        const policy = this.friends.visibilityPolicy();
        const blockedInviter = await policy.isBlockedBetween(
          client,
          actor.id,
          row.inviter_id,
        );
        const blockedOrganizer =
          tournament.organizer_id !== row.inviter_id
            ? await policy.isBlockedBetween(
                client,
                actor.id,
                tournament.organizer_id,
              )
            : blockedInviter;
        if (blockedInviter || blockedOrganizer) {
          throw new ApiError(
            409,
            'BLOCKED_RELATIONSHIP',
            'No puedes aceptar esta invitación debido a un bloqueo.',
          );
        }
        if (tournament.status !== 'open') {
          throw new ApiError(
            409,
            'INVITATION_TOURNAMENT_CLOSED',
            'Las inscripciones de este torneo ya están cerradas.',
          );
        }
        const existingMember = await this.tournamentsRepo.member(
          client,
          tournament.id,
          actor.id,
          true,
        );
        if (
          existingMember &&
          (existingMember.status === 'expelled' ||
            existingMember.status === 'disqualified')
        ) {
          throw new ApiError(
            409,
            'INVITATION_UNAVAILABLE',
            'No puedes volver a inscribirte tras una expulsión o descalificación.',
          );
        }

        const alreadyParticipant = Boolean(
          existingMember?.is_participant && existingMember.status === 'active',
        );
        if (!alreadyParticipant) {
          await this.sessions.assertActorNotRestricted(
            client,
            actor.id,
            'Tu cuenta tiene una restricción temporal y no puede aceptar invitaciones para incorporarse a nuevos torneos.',
          );
          if (
            tournament.max_participants === null ||
            tournament.participant_count >= tournament.max_participants
          ) {
            // Con cupo lleno la invitación permanece pending sin pasar a espectador.
            throw new ApiError(
              409,
              'TOURNAMENT_FULL',
              'El torneo ya completó sus cupos disponibles.',
            );
          }
          await this.tournamentsRepo.join(client, tournament.id, actor.id);
        }

        const resolved = await this.repo.resolve(client, id, 'accepted');
        if (!resolved) {
          throw new ApiError(
            409,
            'INVITATION_UNAVAILABLE',
            'La invitación ya no está disponible.',
          );
        }

        // Notificar únicamente al organizador actual (tras posibles transferencias).
        if (tournament.organizer_id !== actor.id) {
          await emit(client, {
            eventKey: `tournament_invitation:${id}:accepted`,
            type: 'tournament_invitation_accepted',
            target: { kind: 'tournament_invitation', id },
            recipientIds: [tournament.organizer_id],
          });
        }

        const updatedTournament = (await this.tournamentsRepo.get(
          client,
          tournament.id,
        ))!;
        const updatedTournamentMod = (
          await this.contentModeration.getHiddenTournamentFields(client, [
            {
              id: updatedTournament.id,
              name: updatedTournament.name,
              description: updatedTournament.description,
            },
          ])
        ).get(updatedTournament.id);
        const updatedInvitation = (await this.repo.findById(
          client,
          id,
          false,
        ))!;
        return {
          outcome: alreadyParticipant ? 'already_member' : 'joined',
          invitation: await this.toInvitationItem(
            client,
            actor.id,
            updatedInvitation,
          ),
          tournament: tournamentDetailView(
            updatedTournament,
            updatedTournamentMod,
          ),
        };
      },
    );
  }

  async rejectInvitation(
    access: string,
    context: BrowserContext,
    id: string,
  ): Promise<TournamentInvitationItem> {
    const participants = await this.repo.findParticipants(id);
    if (!participants) throw notFound();
    return this.sessions.authorizedWithUsers(
      access,
      context,
      [
        participants.inviter_user_id,
        participants.invitee_user_id,
        participants.organizer_id,
      ],
      async (client, actor) => {
        const tournament = await this.lockTournament(
          client,
          participants.tournament_id,
        );
        const row = await this.repo.findById(client, id, true);
        if (!row) throw notFound();
        if (row.invitee_id !== actor.id) {
          if (tournament.organizer_id === actor.id) {
            throw forbidden(
              'Solo la persona invitada puede rechazar esta invitación.',
            );
          }
          throw notFound();
        }
        if (row.status !== 'pending') {
          throw new ApiError(
            409,
            'INVITATION_UNAVAILABLE',
            'La invitación ya no está pendiente.',
          );
        }
        const resolved = await this.repo.resolve(client, id, 'rejected');
        if (!resolved) {
          throw new ApiError(
            409,
            'INVITATION_UNAVAILABLE',
            'La invitación ya no está pendiente.',
          );
        }
        const updated = (await this.repo.findById(client, id, false))!;
        return this.toInvitationItem(client, actor.id, updated);
      },
    );
  }
}
