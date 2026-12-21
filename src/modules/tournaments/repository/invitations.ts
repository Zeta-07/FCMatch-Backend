import type { Pool, PoolClient } from 'pg';
import type { TournamentFormat, TournamentStatus } from '../types.js';

export type TournamentInvitationStatus =
  'pending' | 'accepted' | 'rejected' | 'revoked' | 'invalidated';

export type InvitationInvalidationReason =
  | 'blocked'
  | 'tournament_closed'
  | 'tournament_cancelled'
  | 'member_ineligible'
  | 'account_deleted';

export type InvitationParticipantSummary = {
  id: string;
  tournament_id: string;
  inviter_user_id: string;
  invitee_user_id: string;
  organizer_id: string;
  status: TournamentInvitationStatus;
};

export type TournamentInvitationRow = {
  id: string;
  status: TournamentInvitationStatus;
  invalidation_reason: InvitationInvalidationReason | null;
  created_at: Date;
  responded_at: Date | null;
  tournament_id: string;
  tournament_name: string | null;
  tournament_format: TournamentFormat | null;
  tournament_status: TournamentStatus;
  max_participants: number | null;
  occupied_slots: number;
  already_member: boolean;
  ineligible_member: boolean;
  inviter_id: string;
  inviter_public_id: string;
  inviter_public_number: string | number;
  inviter_username: string;
  inviter_league_name: string | null;
  inviter_avatar_key: string | null;
  organizer_id: string;
  organizer_public_id: string;
  organizer_public_number: string | number;
  organizer_username: string;
  organizer_league_name: string | null;
  organizer_avatar_key: string | null;
  invitee_id: string;
  invitee_public_id: string;
  invitee_public_number: string | number;
  invitee_username: string;
  invitee_league_name: string | null;
  invitee_avatar_key: string | null;
};

const invitationSelect = `
  SELECT
    i.id,
    i.status,
    i.invalidation_reason,
    i.created_at,
    i.responded_at,
    t.id AS tournament_id,
    t.name AS tournament_name,
    t.format AS tournament_format,
    t.status AS tournament_status,
    t.max_participants,
    (
      SELECT count(*)::int
      FROM fcmatch.tournament_members m
      WHERE m.tournament_id = t.id AND m.is_participant AND m.status = 'active'
    ) AS occupied_slots,
    EXISTS (
      SELECT 1
      FROM fcmatch.tournament_members m
      WHERE m.tournament_id = t.id
        AND m.user_id = i.invitee_user_id
        AND m.is_participant
        AND m.status = 'active'
    ) AS already_member,
    EXISTS (
      SELECT 1
      FROM fcmatch.tournament_members m
      WHERE m.tournament_id = t.id
        AND m.user_id = i.invitee_user_id
        AND m.status IN ('expelled', 'disqualified')
    ) AS ineligible_member,
    inv.id AS inviter_id,
    inv.public_id AS inviter_public_id,
    inv.public_number AS inviter_public_number,
    inv.username AS inviter_username,
    inv.league_name AS inviter_league_name,
    inv.avatar_key AS inviter_avatar_key,
    org.id AS organizer_id,
    org.public_id AS organizer_public_id,
    org.public_number AS organizer_public_number,
    org.username AS organizer_username,
    org.league_name AS organizer_league_name,
    org.avatar_key AS organizer_avatar_key,
    iee.id AS invitee_id,
    iee.public_id AS invitee_public_id,
    iee.public_number AS invitee_public_number,
    iee.username AS invitee_username,
    iee.league_name AS invitee_league_name,
    iee.avatar_key AS invitee_avatar_key
  FROM fcmatch.tournament_invitations i
  JOIN fcmatch.tournaments t ON t.id = i.tournament_id
  JOIN fcmatch.users inv ON inv.id = i.inviter_user_id
  JOIN fcmatch.users org ON org.id = t.organizer_id
  JOIN fcmatch.users iee ON iee.id = i.invitee_user_id
`;

export class TournamentInvitationsRepository {
  constructor(private readonly pool: Pool) {}

  async findParticipants(
    invitationId: string,
  ): Promise<InvitationParticipantSummary | undefined> {
    const result = await this.pool.query<InvitationParticipantSummary>(
      `SELECT
         i.id,
         i.tournament_id,
         i.inviter_user_id,
         i.invitee_user_id,
         t.organizer_id,
         i.status
       FROM fcmatch.tournament_invitations i
       JOIN fcmatch.tournaments t ON t.id = i.tournament_id
       WHERE i.id = $1`,
      [invitationId],
    );
    return result.rows[0];
  }

  async findById(
    client: PoolClient,
    invitationId: string,
    forUpdate = false,
  ): Promise<TournamentInvitationRow | undefined> {
    const lockClause = forUpdate ? 'FOR UPDATE OF i' : '';
    const result = await client.query<TournamentInvitationRow>(
      `${invitationSelect} WHERE i.id = $1 ${lockClause}`,
      [invitationId],
    );
    return result.rows[0];
  }

  async listForInvitee(
    client: PoolClient,
    inviteeUserId: string,
    status: 'pending' | 'history',
    page: number,
    limit: number,
  ): Promise<{ total: number; items: TournamentInvitationRow[] }> {
    const offset = (page - 1) * limit;
    const statusClause =
      status === 'pending' ? `i.status = 'pending'` : `i.status <> 'pending'`;
    const orderClause =
      status === 'pending'
        ? 'i.created_at DESC, i.id DESC'
        : 'COALESCE(i.responded_at, i.created_at) DESC, i.id DESC';
    const countResult = await client.query<{ total: number }>(
      `SELECT count(*)::int AS total
       FROM fcmatch.tournament_invitations i
       WHERE i.invitee_user_id = $1 AND ${statusClause}`,
      [inviteeUserId],
    );
    const itemsResult = await client.query<TournamentInvitationRow>(
      `${invitationSelect}
       WHERE i.invitee_user_id = $1 AND ${statusClause}
       ORDER BY ${orderClause}
       LIMIT $2 OFFSET $3`,
      [inviteeUserId, limit, offset],
    );
    return {
      total: countResult.rows[0]?.total ?? 0,
      items: itemsResult.rows,
    };
  }

  async listForTournament(
    client: PoolClient,
    tournamentId: string,
    status: 'pending' | 'history',
    page: number,
    limit: number,
  ): Promise<{ total: number; items: TournamentInvitationRow[] }> {
    const offset = (page - 1) * limit;
    const statusClause =
      status === 'pending' ? `i.status = 'pending'` : `i.status <> 'pending'`;
    const orderClause =
      status === 'pending'
        ? 'i.created_at DESC, i.id DESC'
        : 'COALESCE(i.responded_at, i.created_at) DESC, i.id DESC';
    const countResult = await client.query<{ total: number }>(
      `SELECT count(*)::int AS total
       FROM fcmatch.tournament_invitations i
       WHERE i.tournament_id = $1 AND ${statusClause}`,
      [tournamentId],
    );
    const itemsResult = await client.query<TournamentInvitationRow>(
      `${invitationSelect}
       WHERE i.tournament_id = $1 AND ${statusClause}
       ORDER BY ${orderClause}
       LIMIT $2 OFFSET $3`,
      [tournamentId, limit, offset],
    );
    return {
      total: countResult.rows[0]?.total ?? 0,
      items: itemsResult.rows,
    };
  }

  async findPendingForInvitee(
    client: PoolClient,
    tournamentId: string,
    inviteeUserId: string,
  ): Promise<{ id: string } | undefined> {
    const result = await client.query<{ id: string }>(
      `SELECT id
       FROM fcmatch.tournament_invitations
       WHERE tournament_id = $1 AND invitee_user_id = $2 AND status = 'pending'
       FOR UPDATE`,
      [tournamentId, inviteeUserId],
    );
    return result.rows[0];
  }

  async create(
    client: PoolClient,
    tournamentId: string,
    inviterUserId: string,
    inviteeUserId: string,
  ): Promise<{ id: string }> {
    const result = await client.query<{ id: string }>(
      `INSERT INTO fcmatch.tournament_invitations (tournament_id, inviter_user_id, invitee_user_id)
       VALUES ($1, $2, $3)
       RETURNING id`,
      [tournamentId, inviterUserId, inviteeUserId],
    );
    return result.rows[0]!;
  }

  async resolve(
    client: PoolClient,
    invitationId: string,
    status: 'accepted' | 'rejected' | 'revoked' | 'invalidated',
    invalidationReason: InvitationInvalidationReason | null = null,
  ): Promise<{ responded_at: Date } | undefined> {
    const result = await client.query<{ responded_at: Date }>(
      `UPDATE fcmatch.tournament_invitations
       SET status = $2,
           invalidation_reason = $3,
           responded_at = clock_timestamp()
       WHERE id = $1 AND status = 'pending'
       RETURNING responded_at`,
      [invitationId, status, invalidationReason],
    );
    return result.rows[0];
  }

  async countInviterSentSince(
    client: PoolClient,
    inviterUserId: string,
    minutes: number,
  ): Promise<number> {
    const result = await client.query<{ total: number }>(
      `SELECT count(*)::int AS total
       FROM fcmatch.tournament_invitations
       WHERE inviter_user_id = $1
         AND created_at >= clock_timestamp() - make_interval(mins => $2)`,
      [inviterUserId, minutes],
    );
    return result.rows[0]?.total ?? 0;
  }

  async latestCooldownForInvitee(
    client: PoolClient,
    tournamentId: string,
    inviteeUserId: string,
  ): Promise<
    { status: 'rejected' | 'revoked'; responded_at: Date } | undefined
  > {
    const result = await client.query<{
      status: 'rejected' | 'revoked';
      responded_at: Date;
    }>(
      `SELECT status, responded_at
       FROM fcmatch.tournament_invitations
       WHERE tournament_id = $1
         AND invitee_user_id = $2
         AND status IN ('rejected', 'revoked')
         AND responded_at IS NOT NULL
       ORDER BY responded_at DESC, id DESC
       LIMIT 1`,
      [tournamentId, inviteeUserId],
    );
    return result.rows[0];
  }

  async tournamentMemberStatesForUsers(
    client: PoolClient,
    tournamentId: string,
    userIds: readonly string[],
  ): Promise<
    {
      user_id: string;
      is_participant: boolean;
      status: 'active' | 'withdrawn' | 'expelled' | 'disqualified';
    }[]
  > {
    if (!userIds.length) return [];
    const result = await client.query<{
      user_id: string;
      is_participant: boolean;
      status: 'active' | 'withdrawn' | 'expelled' | 'disqualified';
    }>(
      `SELECT user_id, is_participant, status
       FROM fcmatch.tournament_members
       WHERE tournament_id = $1 AND user_id = ANY($2::uuid[])`,
      [tournamentId, userIds],
    );
    return result.rows;
  }

  async ineligibleMemberUserIds(
    client: PoolClient,
    tournamentId: string,
  ): Promise<string[]> {
    const result = await client.query<{ user_id: string }>(
      `SELECT user_id
       FROM fcmatch.tournament_members
       WHERE tournament_id = $1 AND status IN ('expelled', 'disqualified')`,
      [tournamentId],
    );
    return result.rows.map((row) => row.user_id);
  }

  async pendingInviteeIdsForTournament(
    client: PoolClient,
    tournamentId: string,
    userIds: readonly string[],
  ): Promise<string[]> {
    if (!userIds.length) return [];
    const result = await client.query<{ invitee_user_id: string }>(
      `SELECT invitee_user_id
       FROM fcmatch.tournament_invitations
       WHERE tournament_id = $1
         AND invitee_user_id = ANY($2::uuid[])
         AND status = 'pending'`,
      [tournamentId, userIds],
    );
    return result.rows.map((row) => row.invitee_user_id);
  }

  async latestCooldownsForTournament(
    client: PoolClient,
    tournamentId: string,
    userIds: readonly string[],
  ): Promise<{ invitee_user_id: string; responded_at: Date }[]> {
    if (!userIds.length) return [];
    const result = await client.query<{
      invitee_user_id: string;
      responded_at: Date;
    }>(
      `SELECT DISTINCT ON (invitee_user_id) invitee_user_id, responded_at
       FROM fcmatch.tournament_invitations
       WHERE tournament_id = $1
         AND invitee_user_id = ANY($2::uuid[])
         AND status IN ('rejected', 'revoked')
         AND responded_at IS NOT NULL
       ORDER BY invitee_user_id, responded_at DESC, id DESC`,
      [tournamentId, userIds],
    );
    return result.rows;
  }
}
