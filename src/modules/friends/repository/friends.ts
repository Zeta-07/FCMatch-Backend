import type { Pool, PoolClient } from 'pg';

export type SocialUserRow = {
  id: string;
  public_id: string;
  public_number: string | number;
  username: string;
  league_name: string | null;
  avatar_key: string | null;
  email_verified_at: Date | null;
};

export type FriendListRow = {
  friendship_id: string;
  since: Date;
  user_id: string;
  public_id: string;
  public_number: string | number;
  username: string;
  league_name: string | null;
  avatar_key: string | null;
};

export type FriendRequestStatus =
  'pending' | 'accepted' | 'rejected' | 'cancelled' | 'invalidated';

export type FriendRequestRow = {
  id: string;
  sender_id: string;
  recipient_id: string;
  status: FriendRequestStatus;
  invalidation_reason: string | null;
  created_at: Date;
  responded_at: Date | null;
  counterpart_id: string;
  counterpart_public_id: string;
  counterpart_public_number: string | number;
  counterpart_username: string;
  counterpart_league_name: string | null;
  counterpart_avatar_key: string | null;
};

export type FriendRequestParticipants = {
  id: string;
  sender_id: string;
  recipient_id: string;
  status: FriendRequestStatus;
};

export type CooldownRow = {
  recipient_id: string;
  status: 'rejected' | 'cancelled';
  responded_at: Date;
};

export type BlockedUserRow = {
  blocked_id: string;
  public_id: string;
  public_number: string | number;
  username: string;
  blocked_at: Date;
};

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class FriendsRepository {
  constructor(private readonly pool: Pool) {}

  async resolveVerifiedUserByRef(
    ref: string,
    client?: PoolClient,
  ): Promise<SocialUserRow | undefined> {
    const queryable = client ?? this.pool;
    const byUuid = uuidPattern.test(ref);
    const result = await queryable.query<SocialUserRow>(
      byUuid
        ? `SELECT id, public_id, public_number, username, league_name, avatar_key, email_verified_at
           FROM fcmatch.users
           WHERE public_id = $1 AND email_verified_at IS NOT NULL`
        : `SELECT id, public_id, public_number, username, league_name, avatar_key, email_verified_at
           FROM fcmatch.users
           WHERE public_number = $1::bigint AND email_verified_at IS NOT NULL`,
      [ref],
    );
    return result.rows[0];
  }

  async findUserById(
    client: PoolClient,
    userId: string,
  ): Promise<SocialUserRow | undefined> {
    const result = await client.query<SocialUserRow>(
      `SELECT id, public_id, public_number, username, league_name, avatar_key, email_verified_at
       FROM fcmatch.users
       WHERE id = $1`,
      [userId],
    );
    return result.rows[0];
  }

  async findRequestParticipants(
    requestId: string,
  ): Promise<FriendRequestParticipants | undefined> {
    const result = await this.pool.query<FriendRequestParticipants>(
      `SELECT id, sender_id, recipient_id, status
       FROM fcmatch.friend_requests
       WHERE id = $1`,
      [requestId],
    );
    return result.rows[0];
  }

  async isBlockedBetween(
    client: PoolClient,
    userA: string,
    userB: string,
  ): Promise<boolean> {
    if (userA === userB) return false;
    const result = await client.query<{ blocked: boolean }>(
      `SELECT EXISTS (
         SELECT 1
         FROM fcmatch.user_blocks
         WHERE (blocker_id = $1 AND blocked_id = $2)
            OR (blocker_id = $2 AND blocked_id = $1)
       ) AS blocked`,
      [userA, userB],
    );
    return result.rows[0]?.blocked ?? false;
  }

  async blockedUserIds(
    client: PoolClient,
    viewerUserId: string,
  ): Promise<string[]> {
    const result = await client.query<{ other_id: string }>(
      `SELECT CASE WHEN blocker_id = $1 THEN blocked_id ELSE blocker_id END AS other_id
       FROM fcmatch.user_blocks
       WHERE blocker_id = $1 OR blocked_id = $1`,
      [viewerUserId],
    );
    return result.rows.map((row) => row.other_id);
  }

  async listFriends(
    client: PoolClient,
    userId: string,
    page: number,
    limit: number,
  ): Promise<{ total: number; items: FriendListRow[] }> {
    const offset = (page - 1) * limit;
    const countResult = await client.query<{ total: number }>(
      `SELECT count(*)::int AS total
       FROM fcmatch.friendships
       WHERE status = 'active'
         AND (user_low_id = $1 OR user_high_id = $1)`,
      [userId],
    );
    const itemsResult = await client.query<FriendListRow>(
      `SELECT
         f.id AS friendship_id,
         f.created_at AS since,
         u.id AS user_id,
         u.public_id,
         u.public_number,
         u.username,
         u.league_name,
         u.avatar_key
       FROM fcmatch.friendships f
       JOIN fcmatch.users u
         ON u.id = CASE WHEN f.user_low_id = $1 THEN f.user_high_id ELSE f.user_low_id END
       WHERE f.status = 'active'
         AND (f.user_low_id = $1 OR f.user_high_id = $1)
       ORDER BY f.created_at DESC, f.id DESC
       LIMIT $2 OFFSET $3`,
      [userId, limit, offset],
    );
    return {
      total: countResult.rows[0]?.total ?? 0,
      items: itemsResult.rows,
    };
  }

  async searchActiveFriends(
    client: PoolClient,
    userId: string,
    opts: {
      query?: string | undefined;
      excludeUserIds?: readonly string[];
      page: number;
      limit: number;
    },
  ): Promise<{ total: number; items: SocialUserRow[] }> {
    const offset = (opts.page - 1) * opts.limit;
    const excluded = opts.excludeUserIds ?? [];
    const term = opts.query?.trim() ?? '';
    const hasQuery = term.length > 0;
    const escaped = term
      .replaceAll('\\', '\\\\')
      .replaceAll('%', '\\%')
      .replaceAll('_', '\\_');
    const likePattern = `%${escaped}%`;
    const isNumber = /^[1-9][0-9]{7}$/.test(term);

    const whereClause = `
      f.status = 'active'
      AND (f.user_low_id = $1 OR f.user_high_id = $1)
      AND (cardinality($2::uuid[]) = 0 OR NOT (u.id = ANY($2::uuid[])))
      AND (
        NOT $3::boolean
        OR lower(u.username) LIKE lower($4) ESCAPE '\\'
        OR ($5::boolean AND u.public_number = $6::bigint)
      )
    `;
    const params = [
      userId,
      excluded,
      hasQuery,
      likePattern,
      isNumber,
      isNumber ? term : null,
    ];
    const countResult = await client.query<{ total: number }>(
      `SELECT count(*)::int AS total
       FROM fcmatch.friendships f
       JOIN fcmatch.users u
         ON u.id = CASE WHEN f.user_low_id = $1 THEN f.user_high_id ELSE f.user_low_id END
       WHERE ${whereClause}`,
      params,
    );
    const itemsResult = await client.query<SocialUserRow>(
      `SELECT u.id, u.public_id, u.public_number, u.username, u.league_name, u.avatar_key, u.email_verified_at
       FROM fcmatch.friendships f
       JOIN fcmatch.users u
         ON u.id = CASE WHEN f.user_low_id = $1 THEN f.user_high_id ELSE f.user_low_id END
       WHERE ${whereClause}
       ORDER BY lower(u.username) ASC, u.id ASC
       LIMIT $7 OFFSET $8`,
      [...params, opts.limit, offset],
    );
    return {
      total: countResult.rows[0]?.total ?? 0,
      items: itemsResult.rows,
    };
  }

  async findActiveFriendship(
    client: PoolClient,
    lowId: string,
    highId: string,
  ): Promise<{ id: string } | undefined> {
    const result = await client.query<{ id: string }>(
      `SELECT id
       FROM fcmatch.friendships
       WHERE user_low_id = $1 AND user_high_id = $2 AND status = 'active'
       FOR UPDATE`,
      [lowId, highId],
    );
    return result.rows[0];
  }

  async createFriendship(
    client: PoolClient,
    lowId: string,
    highId: string,
    originRequestId: string,
  ): Promise<string> {
    const result = await client.query<{ id: string }>(
      `INSERT INTO fcmatch.friendships (user_low_id, user_high_id, origin_request_id)
       VALUES ($1, $2, $3)
       RETURNING id`,
      [lowId, highId, originRequestId],
    );
    return result.rows[0]!.id;
  }

  async removeActiveFriendship(
    client: PoolClient,
    lowId: string,
    highId: string,
    removedBy: string,
  ): Promise<boolean> {
    const result = await client.query<{ id: string }>(
      `UPDATE fcmatch.friendships
       SET status = 'removed',
           removed_by = $3,
           removed_at = clock_timestamp()
       WHERE user_low_id = $1 AND user_high_id = $2 AND status = 'active'
       RETURNING id`,
      [lowId, highId, removedBy],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async listRequests(
    client: PoolClient,
    userId: string,
    direction: 'received' | 'sent',
    status: 'pending' | 'resolved',
    page: number,
    limit: number,
  ): Promise<{ total: number; items: FriendRequestRow[] }> {
    const offset = (page - 1) * limit;
    const ownerColumn =
      direction === 'received' ? 'r.recipient_id' : 'r.sender_id';
    const counterpartColumn =
      direction === 'received' ? 'r.sender_id' : 'r.recipient_id';
    const statusClause =
      status === 'pending' ? `r.status = 'pending'` : `r.status <> 'pending'`;
    const orderClause =
      status === 'pending'
        ? 'r.created_at DESC, r.id DESC'
        : 'COALESCE(r.responded_at, r.created_at) DESC, r.id DESC';

    const countResult = await client.query<{ total: number }>(
      `SELECT count(*)::int AS total
       FROM fcmatch.friend_requests r
       WHERE ${ownerColumn} = $1 AND ${statusClause}`,
      [userId],
    );
    const itemsResult = await client.query<FriendRequestRow>(
      `SELECT
         r.id,
         r.sender_id,
         r.recipient_id,
         r.status,
         r.invalidation_reason,
         r.created_at,
         r.responded_at,
         u.id AS counterpart_id,
         u.public_id AS counterpart_public_id,
         u.public_number AS counterpart_public_number,
         u.username AS counterpart_username,
         u.league_name AS counterpart_league_name,
         u.avatar_key AS counterpart_avatar_key
       FROM fcmatch.friend_requests r
       JOIN fcmatch.users u ON u.id = ${counterpartColumn}
       WHERE ${ownerColumn} = $1 AND ${statusClause}
       ORDER BY ${orderClause}
       LIMIT $2 OFFSET $3`,
      [userId, limit, offset],
    );
    return {
      total: countResult.rows[0]?.total ?? 0,
      items: itemsResult.rows,
    };
  }

  async findRequestByIdForViewer(
    client: PoolClient,
    requestId: string,
    viewerId: string,
    forUpdate = false,
  ): Promise<FriendRequestRow | undefined> {
    const lockClause = forUpdate ? 'FOR UPDATE OF r' : '';
    const result = await client.query<FriendRequestRow>(
      `SELECT
         r.id,
         r.sender_id,
         r.recipient_id,
         r.status,
         r.invalidation_reason,
         r.created_at,
         r.responded_at,
         u.id AS counterpart_id,
         u.public_id AS counterpart_public_id,
         u.public_number AS counterpart_public_number,
         u.username AS counterpart_username,
         u.league_name AS counterpart_league_name,
         u.avatar_key AS counterpart_avatar_key
       FROM fcmatch.friend_requests r
       JOIN fcmatch.users u
         ON u.id = CASE WHEN r.sender_id = $2 THEN r.recipient_id ELSE r.sender_id END
       WHERE r.id = $1
       ${lockClause}`,
      [requestId, viewerId],
    );
    return result.rows[0];
  }

  async findPendingRequestBetween(
    client: PoolClient,
    lowId: string,
    highId: string,
  ): Promise<FriendRequestParticipants | undefined> {
    const result = await client.query<FriendRequestParticipants>(
      `SELECT id, sender_id, recipient_id, status
       FROM fcmatch.friend_requests
       WHERE pair_low_id = $1 AND pair_high_id = $2 AND status = 'pending'
       FOR UPDATE`,
      [lowId, highId],
    );
    return result.rows[0];
  }

  async createRequest(
    client: PoolClient,
    senderId: string,
    recipientId: string,
    lowId: string,
    highId: string,
  ): Promise<{ id: string; created_at: Date }> {
    const result = await client.query<{ id: string; created_at: Date }>(
      `INSERT INTO fcmatch.friend_requests (sender_id, recipient_id, pair_low_id, pair_high_id)
       VALUES ($1, $2, $3, $4)
       RETURNING id, created_at`,
      [senderId, recipientId, lowId, highId],
    );
    return result.rows[0]!;
  }

  async resolveRequest(
    client: PoolClient,
    requestId: string,
    status: 'accepted' | 'rejected' | 'cancelled' | 'invalidated',
    invalidationReason: 'blocked' | 'account_deleted' | null = null,
  ): Promise<{ responded_at: Date } | undefined> {
    const result = await client.query<{ responded_at: Date }>(
      `UPDATE fcmatch.friend_requests
       SET status = $2,
           invalidation_reason = $3,
           responded_at = clock_timestamp()
       WHERE id = $1 AND status = 'pending'
       RETURNING responded_at`,
      [requestId, status, invalidationReason],
    );
    return result.rows[0];
  }

  async countPendingOutgoing(
    client: PoolClient,
    senderId: string,
  ): Promise<number> {
    const result = await client.query<{ total: number }>(
      `SELECT count(*)::int AS total
       FROM fcmatch.friend_requests
       WHERE sender_id = $1 AND status = 'pending'`,
      [senderId],
    );
    return result.rows[0]?.total ?? 0;
  }

  async countRequestsSentSince(
    client: PoolClient,
    senderId: string,
    minutes: number,
  ): Promise<number> {
    const result = await client.query<{ total: number }>(
      `SELECT count(*)::int AS total
       FROM fcmatch.friend_requests
       WHERE sender_id = $1
         AND created_at >= clock_timestamp() - make_interval(mins => $2)`,
      [senderId, minutes],
    );
    return result.rows[0]?.total ?? 0;
  }

  async latestCooldownForPair(
    client: PoolClient,
    senderId: string,
    recipientId: string,
  ): Promise<
    { status: 'rejected' | 'cancelled'; responded_at: Date } | undefined
  > {
    const result = await client.query<{
      status: 'rejected' | 'cancelled';
      responded_at: Date;
    }>(
      `SELECT status, responded_at
       FROM fcmatch.friend_requests
       WHERE sender_id = $1
         AND recipient_id = $2
         AND status IN ('rejected', 'cancelled')
         AND responded_at IS NOT NULL
       ORDER BY responded_at DESC, id DESC
       LIMIT 1`,
      [senderId, recipientId],
    );
    return result.rows[0];
  }

  async activeFriendsWithTargets(
    client: PoolClient,
    viewerId: string,
    targetIds: readonly string[],
  ): Promise<string[]> {
    if (!targetIds.length) return [];
    const result = await client.query<{ other_id: string }>(
      `SELECT CASE WHEN user_low_id = $1 THEN user_high_id ELSE user_low_id END AS other_id
       FROM fcmatch.friendships
       WHERE status = 'active'
         AND ((user_low_id = $1 AND user_high_id = ANY($2::uuid[]))
           OR (user_high_id = $1 AND user_low_id = ANY($2::uuid[])))`,
      [viewerId, targetIds],
    );
    return result.rows.map((row) => row.other_id);
  }

  async pendingRequestsWithTargets(
    client: PoolClient,
    viewerId: string,
    targetIds: readonly string[],
  ): Promise<FriendRequestParticipants[]> {
    if (!targetIds.length) return [];
    const result = await client.query<FriendRequestParticipants>(
      `SELECT id, sender_id, recipient_id, status
       FROM fcmatch.friend_requests
       WHERE status = 'pending'
         AND ((sender_id = $1 AND recipient_id = ANY($2::uuid[]))
           OR (recipient_id = $1 AND sender_id = ANY($2::uuid[])))`,
      [viewerId, targetIds],
    );
    return result.rows;
  }

  async latestCooldownsWithTargets(
    client: PoolClient,
    viewerId: string,
    targetIds: readonly string[],
  ): Promise<CooldownRow[]> {
    if (!targetIds.length) return [];
    const result = await client.query<CooldownRow>(
      `SELECT DISTINCT ON (recipient_id) recipient_id, status, responded_at
       FROM fcmatch.friend_requests
       WHERE sender_id = $1
         AND recipient_id = ANY($2::uuid[])
         AND status IN ('rejected', 'cancelled')
         AND responded_at IS NOT NULL
       ORDER BY recipient_id, responded_at DESC, id DESC`,
      [viewerId, targetIds],
    );
    return result.rows;
  }

  async listBlocks(
    client: PoolClient,
    blockerId: string,
    page: number,
    limit: number,
  ): Promise<{ total: number; items: BlockedUserRow[] }> {
    const offset = (page - 1) * limit;
    const countResult = await client.query<{ total: number }>(
      `SELECT count(*)::int AS total
       FROM fcmatch.user_blocks
       WHERE blocker_id = $1`,
      [blockerId],
    );
    const itemsResult = await client.query<BlockedUserRow>(
      `SELECT
         b.blocked_id,
         u.public_id,
         u.public_number,
         u.username,
         b.created_at AS blocked_at
       FROM fcmatch.user_blocks b
       JOIN fcmatch.users u ON u.id = b.blocked_id
       WHERE b.blocker_id = $1
       ORDER BY b.created_at DESC, b.id DESC
       LIMIT $2 OFFSET $3`,
      [blockerId, limit, offset],
    );
    return {
      total: countResult.rows[0]?.total ?? 0,
      items: itemsResult.rows,
    };
  }

  async findBlock(
    client: PoolClient,
    blockerId: string,
    blockedId: string,
  ): Promise<{ id: string; created_at: Date } | undefined> {
    const result = await client.query<{ id: string; created_at: Date }>(
      `SELECT id, created_at
       FROM fcmatch.user_blocks
       WHERE blocker_id = $1 AND blocked_id = $2`,
      [blockerId, blockedId],
    );
    return result.rows[0];
  }

  async insertBlock(
    client: PoolClient,
    blockerId: string,
    blockedId: string,
  ): Promise<{ id: string; created_at: Date }> {
    const result = await client.query<{ id: string; created_at: Date }>(
      `INSERT INTO fcmatch.user_blocks (blocker_id, blocked_id)
       VALUES ($1, $2)
       RETURNING id, created_at`,
      [blockerId, blockedId],
    );
    return result.rows[0]!;
  }

  async deleteBlock(
    client: PoolClient,
    blockerId: string,
    blockedId: string,
  ): Promise<boolean> {
    const result = await client.query<{ id: string }>(
      `DELETE FROM fcmatch.user_blocks
       WHERE blocker_id = $1 AND blocked_id = $2
       RETURNING id`,
      [blockerId, blockedId],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async invalidatePendingRequestsForBlock(
    client: PoolClient,
    lowId: string,
    highId: string,
  ): Promise<number> {
    const result = await client.query(
      `UPDATE fcmatch.friend_requests
       SET status = 'invalidated',
           invalidation_reason = 'blocked',
           responded_at = clock_timestamp()
       WHERE pair_low_id = $1 AND pair_high_id = $2 AND status = 'pending'`,
      [lowId, highId],
    );
    return result.rowCount ?? 0;
  }
}
