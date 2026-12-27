import type { PoolClient } from 'pg';
import { ApiError } from '../../../shared/errors/api-error.js';
import type { SocialLimitsConfig } from '../../../shared/config/social.js';
import type { AvatarStorage } from '../../../shared/storage/avatars.js';
import type { BrowserContext } from '../../../shared/types/browser-context.js';
import type { SessionsService } from '../../users/service/sessions.js';
import type {
  ViewerRelationship,
  VisibilityPolicy,
} from '../../users/service/visibility.js';
import { emit } from '../../notifications/service/notifications.js';
import {
  defaultContentModerationReadPort,
  MODERATED_LEAGUE_NAME,
  type ContentModerationReadPort,
  type UserContentModerationFlags,
} from '../../safety/service/content-moderation.js';
import {
  FriendsRepository,
  type FriendRequestRow,
  type FriendRequestStatus,
} from '../repository/friends.js';
import type { FriendRequestsQuery, SocialPagination } from '../dto/friends.js';

export type SocialUserSummary = {
  publicId: string;
  publicNumber: string;
  username: string;
  leagueName: string | null;
  avatar: { url: string; expiresAt: string } | null;
  avatarSuppressed: boolean;
};

export type FriendItem = {
  friendshipId: string;
  since: string;
  user: SocialUserSummary;
};

export type FriendsPage = {
  page: number;
  limit: number;
  total: number;
  items: FriendItem[];
};

export type FriendRequestItem = {
  id: string;
  direction: 'received' | 'sent';
  status: FriendRequestStatus;
  counterpart: SocialUserSummary;
  createdAt: string;
  respondedAt: string | null;
};

export type FriendRequestsPage = {
  page: number;
  limit: number;
  total: number;
  items: FriendRequestItem[];
};

export type BlockedUserItem = {
  publicId: string;
  publicNumber: string;
  username: string;
  blockedAt: string;
};

export type BlockedUsersPage = {
  page: number;
  limit: number;
  total: number;
  items: BlockedUserItem[];
};

function pairOf(a: string, b: string): [string, string] {
  return a < b ? [a, b] : [b, a];
}

function cooldownDeadline(
  status: 'rejected' | 'cancelled',
  respondedAt: Date,
  limits: SocialLimitsConfig,
): Date {
  const minutes =
    status === 'rejected'
      ? limits.friendRequests.rejectCooldownMinutes
      : limits.friendRequests.cancelCooldownMinutes;
  return new Date(respondedAt.getTime() + minutes * 60_000);
}

const notFound = (message = 'Recurso no encontrado.') =>
  new ApiError(404, 'NOT_FOUND', message);

export class FriendsService {
  private contentModeration: ContentModerationReadPort =
    defaultContentModerationReadPort;
  constructor(
    private readonly repo: FriendsRepository,
    private readonly sessions: SessionsService,
    private readonly storage: AvatarStorage | null,
    private readonly limits: SocialLimitsConfig,
  ) {}

  setContentModeration(port: ContentModerationReadPort) {
    this.contentModeration = port;
  }

  private async toUserSummary(
    user: {
      public_id: string;
      public_number: string | number;
      username: string;
      league_name: string | null;
      avatar_key: string | null;
    },
    suppressed = false,
    moderation?: UserContentModerationFlags,
  ): Promise<SocialUserSummary> {
    const avatarSuppressed = suppressed || Boolean(moderation?.avatarHidden);
    const leagueModerated = Boolean(moderation?.leagueNameHidden);
    let avatar: { url: string; expiresAt: string } | null = null;
    if (!avatarSuppressed && user.avatar_key && this.storage) {
      avatar = await this.storage.sign(user.avatar_key).catch(() => null);
    }
    return {
      publicId: user.public_id,
      publicNumber: String(user.public_number),
      username: user.username,
      leagueName: suppressed
        ? null
        : leagueModerated
          ? MODERATED_LEAGUE_NAME
          : user.league_name,
      avatar,
      avatarSuppressed,
    };
  }

  private async toRequestItem(
    client: PoolClient,
    viewerId: string,
    row: FriendRequestRow,
    knownBlocked?: boolean,
    moderation?: UserContentModerationFlags,
  ): Promise<FriendRequestItem> {
    const suppressed =
      knownBlocked ??
      (await this.repo.isBlockedBetween(client, viewerId, row.counterpart_id));
    const effectiveModeration =
      moderation ??
      (
        await this.contentModeration.getHiddenUserFields(client, [
          {
            id: row.counterpart_id,
            avatarKey: row.counterpart_avatar_key,
            leagueName: row.counterpart_league_name,
          },
        ])
      ).get(row.counterpart_id);
    const counterpart = await this.toUserSummary(
      {
        public_id: row.counterpart_public_id,
        public_number: row.counterpart_public_number,
        username: row.counterpart_username,
        league_name: suppressed ? null : row.counterpart_league_name,
        avatar_key: row.counterpart_avatar_key,
      },
      suppressed,
      effectiveModeration,
    );
    return {
      id: row.id,
      direction: row.sender_id === viewerId ? 'sent' : 'received',
      status: row.status,
      counterpart,
      createdAt: row.created_at.toISOString(),
      respondedAt: row.responded_at ? row.responded_at.toISOString() : null,
    };
  }

  visibilityPolicy(): VisibilityPolicy {
    return {
      isBlockedBetween: (client, viewerUserId, targetUserId) =>
        this.repo.isBlockedBetween(client, viewerUserId, targetUserId),
      blockedUserIds: (client, viewerUserId) =>
        this.repo.blockedUserIds(client, viewerUserId),
      relationships: async (client, viewerUserId, targetUserIds) => {
        const result = new Map<string, ViewerRelationship>();
        const uniqueTargets = [...new Set(targetUserIds)];
        if (!uniqueTargets.length) return result;
        const others = uniqueTargets.filter((id) => id !== viewerUserId);
        const friends = await this.repo.activeFriendsWithTargets(
          client,
          viewerUserId,
          others,
        );
        const pending = await this.repo.pendingRequestsWithTargets(
          client,
          viewerUserId,
          others,
        );
        const cooldowns = await this.repo.latestCooldownsWithTargets(
          client,
          viewerUserId,
          others,
        );
        const friendSet = new Set(friends);
        const pendingByOther = new Map(
          pending.map((row) => [
            row.sender_id === viewerUserId ? row.recipient_id : row.sender_id,
            row,
          ]),
        );
        const cooldownByOther = new Map(
          cooldowns.map((row) => [row.recipient_id, row]),
        );
        const now = Date.now();
        for (const id of uniqueTargets) {
          if (id === viewerUserId) {
            result.set(id, {
              status: 'self',
              requestId: null,
              canSendRequest: false,
              cooldownUntil: null,
            });
            continue;
          }
          if (friendSet.has(id)) {
            result.set(id, {
              status: 'friends',
              requestId: null,
              canSendRequest: false,
              cooldownUntil: null,
            });
            continue;
          }
          const req = pendingByOther.get(id);
          if (req) {
            result.set(id, {
              status:
                req.sender_id === viewerUserId
                  ? 'outgoing_request'
                  : 'incoming_request',
              requestId: req.id,
              canSendRequest: false,
              cooldownUntil: null,
            });
            continue;
          }
          const cool = cooldownByOther.get(id);
          const until = cool
            ? cooldownDeadline(cool.status, cool.responded_at, this.limits)
            : null;
          const activeCooldown = until && until.getTime() > now ? until : null;
          result.set(id, {
            status: 'none',
            requestId: null,
            canSendRequest: activeCooldown === null,
            cooldownUntil: activeCooldown ? activeCooldown.toISOString() : null,
          });
        }
        return result;
      },
    };
  }

  async resolveTargetUserId(
    targetPublicId: string,
  ): Promise<string | undefined> {
    return (await this.repo.resolveVerifiedUserByRef(targetPublicId))?.id;
  }

  async isFriendsBetween(
    client: PoolClient,
    userA: string,
    userB: string,
  ): Promise<boolean> {
    if (userA === userB) return false;
    const [low, high] = pairOf(userA, userB);
    return Boolean(await this.repo.findActiveFriendship(client, low, high));
  }

  // Frontera de servicio para que tournaments consulte amigos activos elegibles
  // dentro de la transacción del llamador sin acceder al repositorio de friends.
  async searchActiveFriendsInTx(
    client: PoolClient,
    userId: string,
    opts: {
      query?: string | undefined;
      excludeUserIds?: readonly string[];
      page: number;
      limit: number;
    },
  ): Promise<{
    total: number;
    items: { id: string; summary: SocialUserSummary }[];
  }> {
    const page = await this.repo.searchActiveFriends(client, userId, opts);
    const moderated = await this.contentModeration.getHiddenUserFields(
      client,
      page.items.map((row) => ({
        id: row.id,
        avatarKey: row.avatar_key,
        leagueName: row.league_name,
      })),
    );
    const items = await Promise.all(
      page.items.map(async (row) => ({
        id: row.id,
        summary: await this.toUserSummary(row, false, moderated.get(row.id)),
      })),
    );
    return { total: page.total, items };
  }

  async listFriends(
    access: string,
    context: BrowserContext,
    query: SocialPagination,
  ): Promise<FriendsPage> {
    return this.sessions.authorized(
      access,
      context,
      async (client, actor) => {
        const page = await this.repo.listFriends(
          client,
          actor.id,
          query.page,
          query.limit,
        );
        const moderated = await this.contentModeration.getHiddenUserFields(
          client,
          page.items.map((row) => ({
            id: row.user_id,
            avatarKey: row.avatar_key,
            leagueName: row.league_name,
          })),
        );
        const items = await Promise.all(
          page.items.map(async (row) => ({
            friendshipId: row.friendship_id,
            since: row.since.toISOString(),
            user: await this.toUserSummary(
              row,
              false,
              moderated.get(row.user_id),
            ),
          })),
        );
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

  async removeFriend(
    access: string,
    context: BrowserContext,
    targetPublicId: string,
  ): Promise<void> {
    const targetId = await this.resolveTargetUserId(targetPublicId);
    if (!targetId) throw notFound('Amistad no encontrada.');
    await this.sessions.authorizedWithUsers(
      access,
      context,
      [targetId],
      async (client, actor) => {
        if (actor.id === targetId) throw notFound('Amistad no encontrada.');
        const [low, high] = pairOf(actor.id, targetId);
        const removed = await this.repo.removeActiveFriendship(
          client,
          low,
          high,
          actor.id,
        );
        if (!removed) throw notFound('Amistad no encontrada.');
      },
    );
  }

  async listRequests(
    access: string,
    context: BrowserContext,
    query: FriendRequestsQuery,
  ): Promise<FriendRequestsPage> {
    return this.sessions.authorized(
      access,
      context,
      async (client, actor) => {
        const page = await this.repo.listRequests(
          client,
          actor.id,
          query.direction,
          query.status,
          query.page,
          query.limit,
        );
        const blockedIds = new Set(
          await this.repo.blockedUserIds(client, actor.id),
        );
        const moderated = await this.contentModeration.getHiddenUserFields(
          client,
          page.items.map((row) => ({
            id: row.counterpart_id,
            avatarKey: row.counterpart_avatar_key,
            leagueName: row.counterpart_league_name,
          })),
        );
        const items = await Promise.all(
          page.items.map((row) =>
            this.toRequestItem(
              client,
              actor.id,
              row,
              blockedIds.has(row.counterpart_id),
              moderated.get(row.counterpart_id),
            ),
          ),
        );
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

  async getRequest(
    access: string,
    context: BrowserContext,
    requestId: string,
  ): Promise<FriendRequestItem> {
    return this.sessions.authorized(
      access,
      context,
      async (client, actor) => {
        const row = await this.repo.findRequestByIdForViewer(
          client,
          requestId,
          actor.id,
          false,
        );
        if (
          !row ||
          (row.sender_id !== actor.id && row.recipient_id !== actor.id)
        ) {
          throw notFound('Solicitud de amistad no encontrada.');
        }
        return this.toRequestItem(client, actor.id, row);
      },
      true,
    );
  }

  async sendRequest(
    access: string,
    context: BrowserContext,
    targetPublicId: string,
  ): Promise<FriendRequestItem> {
    const resolved = await this.repo.resolveVerifiedUserByRef(targetPublicId);
    if (!resolved) throw notFound('Usuario no encontrado.');
    return this.sessions.authorizedWithUsers(
      access,
      context,
      [resolved.id],
      async (client, actor) => {
        await this.sessions.assertActorNotRestricted(
          client,
          actor.id,
          'Tu cuenta tiene una restricción temporal y no puede enviar solicitudes de amistad.',
        );
        if (actor.id === resolved.id) {
          throw new ApiError(
            422,
            'VALIDATION_ERROR',
            'No puedes enviarte una solicitud de amistad a ti mismo.',
          );
        }
        const target = await this.repo.findUserById(client, resolved.id);
        if (!target?.email_verified_at) {
          throw notFound('Usuario no encontrado.');
        }
        if (await this.repo.isBlockedBetween(client, actor.id, target.id)) {
          throw new ApiError(
            409,
            'BLOCKED_RELATIONSHIP',
            'No puedes interactuar con este usuario.',
          );
        }
        const [low, high] = pairOf(actor.id, target.id);
        if (await this.repo.findActiveFriendship(client, low, high)) {
          throw new ApiError(409, 'ALREADY_FRIENDS', 'Ya son amigos.');
        }
        const existing = await this.repo.findPendingRequestBetween(
          client,
          low,
          high,
        );
        if (existing) {
          if (existing.sender_id === actor.id) {
            throw new ApiError(
              409,
              'FRIEND_REQUEST_PENDING',
              'Ya tienes una solicitud de amistad pendiente con este usuario.',
            );
          }
          throw new ApiError(
            409,
            'INCOMING_FRIEND_REQUEST_EXISTS',
            'Este usuario ya te envió una solicitud de amistad pendiente.',
          );
        }
        const latestCooldown = await this.repo.latestCooldownForPair(
          client,
          actor.id,
          target.id,
        );
        if (latestCooldown) {
          const until = cooldownDeadline(
            latestCooldown.status,
            latestCooldown.responded_at,
            this.limits,
          );
          if (until.getTime() > Date.now()) {
            throw new ApiError(
              409,
              'COOLDOWN_ACTIVE',
              'Debes esperar antes de enviar otra solicitud a este usuario.',
              [{ cooldownUntil: until.toISOString() }],
            );
          }
        }
        const pendingCount = await this.repo.countPendingOutgoing(
          client,
          actor.id,
        );
        if (pendingCount >= this.limits.friendRequests.maxPendingSent) {
          throw new ApiError(
            429,
            'RATE_LIMITED',
            'Alcanzaste el límite de solicitudes de amistad pendientes.',
            [{ retryAfter: 3600 }],
          );
        }
        const sentHour = await this.repo.countRequestsSentSince(
          client,
          actor.id,
          60,
        );
        if (sentHour >= this.limits.friendRequests.maxPerHour) {
          throw new ApiError(
            429,
            'RATE_LIMITED',
            'Alcanzaste el límite de solicitudes por hora. Inténtalo más tarde.',
            [{ retryAfter: 3600 }],
          );
        }
        const sentDay = await this.repo.countRequestsSentSince(
          client,
          actor.id,
          1_440,
        );
        if (sentDay >= this.limits.friendRequests.maxPerDay) {
          throw new ApiError(
            429,
            'RATE_LIMITED',
            'Alcanzaste el límite diario de solicitudes. Inténtalo mañana.',
            [{ retryAfter: 86_400 }],
          );
        }

        const created = await this.repo.createRequest(
          client,
          actor.id,
          target.id,
          low,
          high,
        );
        await emit(client, {
          eventKey: `friend_request:${created.id}`,
          type: 'friend_request',
          target: { kind: 'friend_request', id: created.id },
          recipientIds: [target.id],
        });
        const moderated = await this.contentModeration.getHiddenUserFields(
          client,
          [
            {
              id: target.id,
              avatarKey: target.avatar_key,
              leagueName: target.league_name,
            },
          ],
        );
        return {
          id: created.id,
          direction: 'sent',
          status: 'pending',
          counterpart: await this.toUserSummary(
            target,
            false,
            moderated.get(target.id),
          ),
          createdAt: created.created_at.toISOString(),
          respondedAt: null,
        };
      },
    );
  }

  async acceptRequest(
    access: string,
    context: BrowserContext,
    requestId: string,
  ): Promise<FriendRequestItem> {
    const participants = await this.repo.findRequestParticipants(requestId);
    if (!participants) throw notFound('Solicitud de amistad no encontrada.');
    return this.sessions.authorizedWithUsers(
      access,
      context,
      [participants.sender_id, participants.recipient_id],
      async (client, actor) => {
        await this.sessions.assertActorNotRestricted(
          client,
          actor.id,
          'Tu cuenta tiene una restricción temporal y no puede aceptar solicitudes de amistad.',
        );
        const row = await this.repo.findRequestByIdForViewer(
          client,
          requestId,
          actor.id,
          true,
        );
        if (
          !row ||
          (row.sender_id !== actor.id && row.recipient_id !== actor.id)
        ) {
          throw notFound('Solicitud de amistad no encontrada.');
        }
        if (row.recipient_id !== actor.id) {
          throw new ApiError(
            403,
            'FORBIDDEN',
            'Solo la persona destinataria puede aceptar esta solicitud.',
          );
        }
        if (row.status !== 'pending') {
          throw new ApiError(
            409,
            'FRIEND_REQUEST_PENDING',
            'La solicitud ya no está pendiente.',
          );
        }
        if (
          await this.repo.isBlockedBetween(
            client,
            row.sender_id,
            row.recipient_id,
          )
        ) {
          throw new ApiError(
            409,
            'BLOCKED_RELATIONSHIP',
            'No puedes aceptar esta solicitud debido a un bloqueo.',
          );
        }
        const [low, high] = pairOf(row.sender_id, row.recipient_id);
        if (await this.repo.findActiveFriendship(client, low, high)) {
          throw new ApiError(409, 'ALREADY_FRIENDS', 'Ya son amigos.');
        }
        const resolved = await this.repo.resolveRequest(
          client,
          row.id,
          'accepted',
        );
        if (!resolved) {
          throw new ApiError(
            409,
            'FRIEND_REQUEST_PENDING',
            'La solicitud ya no está pendiente.',
          );
        }
        await this.repo.createFriendship(client, low, high, row.id);
        await emit(client, {
          eventKey: `friend_request:${row.id}:accepted`,
          type: 'friend_request_accepted',
          target: { kind: 'friend_request', id: row.id },
          recipientIds: [row.sender_id],
        });
        return this.toRequestItem(
          client,
          actor.id,
          { ...row, status: 'accepted', responded_at: resolved.responded_at },
          false,
        );
      },
    );
  }

  async rejectRequest(
    access: string,
    context: BrowserContext,
    requestId: string,
  ): Promise<FriendRequestItem> {
    const participants = await this.repo.findRequestParticipants(requestId);
    if (!participants) throw notFound('Solicitud de amistad no encontrada.');
    return this.sessions.authorizedWithUsers(
      access,
      context,
      [participants.sender_id, participants.recipient_id],
      async (client, actor) => {
        await this.sessions.assertActorNotRestricted(
          client,
          actor.id,
          'Tu cuenta tiene una restricción temporal y no puede aceptar solicitudes de amistad.',
        );
        const row = await this.repo.findRequestByIdForViewer(
          client,
          requestId,
          actor.id,
          true,
        );
        if (
          !row ||
          (row.sender_id !== actor.id && row.recipient_id !== actor.id)
        ) {
          throw notFound('Solicitud de amistad no encontrada.');
        }
        if (row.recipient_id !== actor.id) {
          throw new ApiError(
            403,
            'FORBIDDEN',
            'Solo la persona destinataria puede rechazar esta solicitud.',
          );
        }
        if (row.status !== 'pending') {
          throw new ApiError(
            409,
            'FRIEND_REQUEST_PENDING',
            'La solicitud ya no está pendiente.',
          );
        }
        const resolved = await this.repo.resolveRequest(
          client,
          row.id,
          'rejected',
        );
        if (!resolved) {
          throw new ApiError(
            409,
            'FRIEND_REQUEST_PENDING',
            'La solicitud ya no está pendiente.',
          );
        }
        return this.toRequestItem(client, actor.id, {
          ...row,
          status: 'rejected',
          responded_at: resolved.responded_at,
        });
      },
    );
  }

  async cancelRequest(
    access: string,
    context: BrowserContext,
    requestId: string,
  ): Promise<FriendRequestItem> {
    const participants = await this.repo.findRequestParticipants(requestId);
    if (!participants) throw notFound('Solicitud de amistad no encontrada.');
    return this.sessions.authorizedWithUsers(
      access,
      context,
      [participants.sender_id, participants.recipient_id],
      async (client, actor) => {
        await this.sessions.assertActorNotRestricted(
          client,
          actor.id,
          'Tu cuenta tiene una restricción temporal y no puede aceptar solicitudes de amistad.',
        );
        const row = await this.repo.findRequestByIdForViewer(
          client,
          requestId,
          actor.id,
          true,
        );
        if (
          !row ||
          (row.sender_id !== actor.id && row.recipient_id !== actor.id)
        ) {
          throw notFound('Solicitud de amistad no encontrada.');
        }
        if (row.sender_id !== actor.id) {
          throw new ApiError(
            403,
            'FORBIDDEN',
            'Solo quien envió la solicitud puede cancelarla.',
          );
        }
        if (row.status !== 'pending') {
          throw new ApiError(
            409,
            'FRIEND_REQUEST_PENDING',
            'La solicitud ya no está pendiente.',
          );
        }
        const resolved = await this.repo.resolveRequest(
          client,
          row.id,
          'cancelled',
        );
        if (!resolved) {
          throw new ApiError(
            409,
            'FRIEND_REQUEST_PENDING',
            'La solicitud ya no está pendiente.',
          );
        }
        return this.toRequestItem(client, actor.id, {
          ...row,
          status: 'cancelled',
          responded_at: resolved.responded_at,
        });
      },
    );
  }

  // Operaciones de bloqueo consumidas y coordinadas por el módulo safety.
  async listBlocks(
    access: string,
    context: BrowserContext,
    query: SocialPagination,
  ): Promise<BlockedUsersPage> {
    return this.sessions.authorized(
      access,
      context,
      async (client, actor) => {
        const page = await this.repo.listBlocks(
          client,
          actor.id,
          query.page,
          query.limit,
        );
        return {
          page: query.page,
          limit: query.limit,
          total: page.total,
          items: page.items.map((row) => ({
            publicId: row.public_id,
            publicNumber: String(row.public_number),
            username: row.username,
            blockedAt: row.blocked_at.toISOString(),
          })),
        };
      },
      true,
    );
  }

  async blockAndCleanupInTx(
    client: PoolClient,
    actorId: string,
    targetId: string,
  ): Promise<BlockedUserItem> {
    if (actorId === targetId) {
      throw new ApiError(
        422,
        'VALIDATION_ERROR',
        'No puedes bloquearte a ti mismo.',
      );
    }
    const target = await this.repo.findUserById(client, targetId);
    if (!target?.email_verified_at) {
      throw notFound('Usuario no encontrado.');
    }
    const existing = await this.repo.findBlock(client, actorId, targetId);
    if (existing) {
      throw new ApiError(
        409,
        'BLOCKED_RELATIONSHIP',
        'Ya bloqueaste a este usuario.',
      );
    }
    const inserted = await this.repo.insertBlock(client, actorId, targetId);
    const [low, high] = pairOf(actorId, targetId);
    await this.repo.removeActiveFriendship(client, low, high, actorId);
    await this.repo.invalidatePendingRequestsForBlock(client, low, high);
    return {
      publicId: target.public_id,
      publicNumber: String(target.public_number),
      username: target.username,
      blockedAt: inserted.created_at.toISOString(),
    };
  }

  async unblockUser(
    access: string,
    context: BrowserContext,
    targetPublicId: string,
  ): Promise<void> {
    const targetId = await this.resolveTargetUserId(targetPublicId);
    if (!targetId) throw notFound('Bloqueo no encontrado.');
    await this.sessions.authorizedWithUsers(
      access,
      context,
      [targetId],
      async (client, actor) => {
        if (actor.id === targetId) throw notFound('Bloqueo no encontrado.');
        const deleted = await this.repo.deleteBlock(client, actor.id, targetId);
        if (!deleted) throw notFound('Bloqueo no encontrado.');
      },
    );
  }
}
