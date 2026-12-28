import type { Pool, PoolClient } from 'pg';
import type {
  MemberRow,
  PageQuery,
  TournamentConfiguration,
  TournamentRow,
} from '../types.js';

const columns = `t.id, t.name, t.description, t.badge, t.format, t.max_participants, t.champion_id, t.runner_up_id, t.completion_reason,
   t.advance_mode, t.start_date, t.status, t.publication_mode, t.organizer_id, t.invite_code, t.created_at, t.updated_at,
  (SELECT count(*)::integer FROM fcmatch.tournament_members p WHERE p.tournament_id = t.id AND p.is_participant AND p.status = 'active') AS participant_count`;
const memberColumns = `m.id, m.tournament_id, m.user_id, m.is_participant, m.is_collaborator,
   m.status, m.participation_status, m.created_at, m.updated_at, u.public_id, u.public_number::text AS public_number, u.username, u.avatar_key`;

export class TournamentsRepository {
  constructor(private readonly pool: Pool) {}

  async publicRead<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN READ ONLY');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async get(client: PoolClient, id: string, lock = false) {
    return (
      await client.query<TournamentRow>(
        `SELECT ${columns} FROM fcmatch.tournaments t WHERE t.id = $1::uuid ${lock ? 'FOR UPDATE OF t' : ''}`,
        [id],
      )
    ).rows[0];
  }

  async byCode(client: PoolClient, code: string) {
    return (
      await client.query<TournamentRow>(
        `SELECT ${columns} FROM fcmatch.tournaments t WHERE t.invite_code = $1`,
        [code],
      )
    ).rows[0];
  }

  async list(client: PoolClient, userId: string, query: PageQuery) {
    const condition = `EXISTS (SELECT 1 FROM fcmatch.tournament_members m WHERE m.tournament_id = t.id AND m.user_id = $1::uuid)`;
    const total = (
      await client.query<{ total: number }>(
        `SELECT count(*)::integer AS total FROM fcmatch.tournaments t WHERE ${condition}`,
        [userId],
      )
    ).rows[0]!.total;
    const items = (
      await client.query<TournamentRow>(
        `SELECT ${columns} FROM fcmatch.tournaments t WHERE ${condition} ORDER BY t.created_at DESC, t.id DESC LIMIT $2 OFFSET $3`,
        [userId, query.limit, (query.page - 1) * query.limit],
      )
    ).rows;
    return { items, total };
  }

  async create(
    client: PoolClient,
    owner: string,
    code: string,
    input: TournamentConfiguration,
  ) {
    await client.query('SAVEPOINT tournament_code');
    try {
      const row = (
        await client.query<{ id: string }>(
          `INSERT INTO fcmatch.tournaments (organizer_id, invite_code, name, description, badge, format, max_participants, advance_mode, start_date, status,publication_mode) VALUES ($1::uuid,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
          [
            owner,
            code,
            input.name,
            input.description,
            input.badge,
            input.format,
            input.max_participants,
            input.advance_mode,
            input.start_date,
            input.status,
            input.publication_mode,
          ],
        )
      ).rows[0]!;
      await client.query(
        `INSERT INTO fcmatch.tournament_members (tournament_id,user_id) VALUES ($1::uuid,$2::uuid)`,
        [row.id, owner],
      );
      const created = (await this.get(client, row.id))!;
      await client.query('RELEASE SAVEPOINT tournament_code');
      return created;
    } catch (error) {
      await client.query('ROLLBACK TO SAVEPOINT tournament_code');
      await client.query('RELEASE SAVEPOINT tournament_code');
      const db = error as { code?: string; constraint?: string };
      if (db.code === '23505' && db.constraint === 'tournaments_invite_code_uq')
        return undefined;
      throw error;
    }
  }

  async update(client: PoolClient, id: string, input: TournamentConfiguration) {
    await client.query(
      `UPDATE fcmatch.tournaments SET name=$2,description=$3,badge=$4,format=$5,max_participants=$6,advance_mode=$7,start_date=$8,status=$9,publication_mode=$10 WHERE id=$1::uuid`,
      [
        id,
        input.name,
        input.description,
        input.badge,
        input.format,
        input.max_participants,
        input.advance_mode,
        input.start_date,
        input.status,
        input.publication_mode,
      ],
    );
    return (await this.get(client, id))!;
  }

  async memberUserId(
    tournamentId: string,
    memberId: string,
  ): Promise<string | undefined> {
    return (
      await this.pool.query<{ user_id: string }>(
        'SELECT user_id FROM fcmatch.tournament_members WHERE tournament_id = $1::uuid AND id = $2::uuid',
        [tournamentId, memberId],
      )
    ).rows[0]?.user_id;
  }

  async member(
    client: PoolClient,
    tournamentId: string,
    id: string,
    byUser = false,
  ) {
    return (
      await client.query<MemberRow>(
        `SELECT ${memberColumns} FROM fcmatch.tournament_members m JOIN fcmatch.users u ON u.id=m.user_id WHERE m.tournament_id=$1::uuid AND ${byUser ? 'm.user_id' : 'm.id'}=$2::uuid`,
        [tournamentId, id],
      )
    ).rows[0];
  }

  async members(client: PoolClient, tournamentId: string, query: PageQuery) {
    const total = (
      await client.query<{ total: number }>(
        `SELECT count(*)::integer AS total FROM fcmatch.tournament_members WHERE tournament_id=$1::uuid`,
        [tournamentId],
      )
    ).rows[0]!.total;
    const items = (
      await client.query<MemberRow>(
        `SELECT ${memberColumns} FROM fcmatch.tournament_members m JOIN fcmatch.users u ON u.id=m.user_id WHERE m.tournament_id=$1::uuid ORDER BY m.created_at,m.id LIMIT $2 OFFSET $3`,
        [tournamentId, query.limit, (query.page - 1) * query.limit],
      )
    ).rows;
    return { items, total };
  }

  async join(client: PoolClient, tournamentId: string, userId: string) {
    await client.query(
      `INSERT INTO fcmatch.tournament_members (tournament_id,user_id,is_participant) VALUES ($1::uuid,$2::uuid,true) ON CONFLICT (tournament_id,user_id) DO UPDATE SET is_participant=true,status='active' WHERE tournament_members.status IN ('active','withdrawn')`,
      [tournamentId, userId],
    );
    return (await this.member(client, tournamentId, userId, true))!;
  }

  async collaborator(client: PoolClient, memberId: string, enabled: boolean) {
    await client.query(
      `UPDATE fcmatch.tournament_members SET is_collaborator=$2 WHERE id=$1::uuid`,
      [memberId, enabled],
    );
  }

  async transfer(client: PoolClient, tournamentId: string, userId: string) {
    await client.query(
      `UPDATE fcmatch.tournaments SET organizer_id=$2::uuid WHERE id=$1::uuid`,
      [tournamentId, userId],
    );
  }

  async remove(
    client: PoolClient,
    memberId: string,
    status: MemberRow['status'],
    retainMembership = false,
  ) {
    await client.query(
      `UPDATE fcmatch.tournament_members SET status=CASE WHEN $3 THEN 'active' ELSE $2 END,
       is_participant=CASE WHEN $3 THEN false ELSE is_participant END,
       is_collaborator=CASE WHEN $3 THEN is_collaborator ELSE false END WHERE id=$1::uuid`,
      [memberId, status, retainMembership],
    );
  }

  async cancel(client: PoolClient, tournamentId: string) {
    await client.query(
      `UPDATE fcmatch.tournaments SET status='cancelled' WHERE id=$1::uuid`,
      [tournamentId],
    );
  }
  async removalAudit(
    client: PoolClient,
    tournamentId: string,
    actorId: string,
    data: object,
  ) {
    return (
      await client.query<{ id: string }>(
        `INSERT INTO fcmatch.audit_log(tournament_id,actor_id,action,data,created_at) VALUES($1,$2,'tournament_member_removed',$3,clock_timestamp()) RETURNING id`,
        [tournamentId, actorId, JSON.stringify(data)],
      )
    ).rows[0]!.id;
  }

  async removalDetail(
    client: PoolClient,
    tournamentId: string,
    memberId: string,
  ) {
    return (
      await client.query<{
        data: {
          reason?: string;
          explanation?: string | null;
        };
        created_at: Date;
      }>(
        `SELECT data, created_at FROM fcmatch.audit_log
         WHERE tournament_id=$1::uuid AND action='tournament_member_removed'
           AND data->>'memberId'=$2
         ORDER BY created_at DESC, id DESC LIMIT 1`,
        [tournamentId, memberId],
      )
    ).rows[0];
  }

  async removalNoticeAudit(
    client: PoolClient,
    tournamentId: string,
    auditId: string,
  ) {
    return (
      await client.query<{
        data: {
          reason?: string;
          explanation?: string | null;
          affectedUserId?: string;
        };
        created_at: Date;
      }>(
        `SELECT data, created_at FROM fcmatch.audit_log
       WHERE id=$1::uuid AND tournament_id=$2::uuid AND action='tournament_member_removed'`,
        [auditId, tournamentId],
      )
    ).rows[0];
  }

  async invalidatePendingInvitationsForBlock(
    client: PoolClient,
    userA: string,
    userB: string,
  ): Promise<number> {
    const result = await client.query(
      `UPDATE fcmatch.tournament_invitations i
       SET status = 'invalidated',
           invalidation_reason = 'blocked',
           responded_at = clock_timestamp()
       FROM fcmatch.tournaments t
       WHERE t.id = i.tournament_id
         AND i.status = 'pending'
         AND (
           (i.inviter_user_id = $1 AND i.invitee_user_id = $2)
           OR (i.inviter_user_id = $2 AND i.invitee_user_id = $1)
           OR (t.organizer_id = $1 AND i.invitee_user_id = $2)
           OR (t.organizer_id = $2 AND i.invitee_user_id = $1)
         )`,
      [userA, userB],
    );
    return result.rowCount ?? 0;
  }

  async invalidatePendingInvitationsForTournament(
    client: PoolClient,
    tournamentId: string,
    reason: 'tournament_closed' | 'tournament_cancelled',
  ): Promise<number> {
    const result = await client.query(
      `UPDATE fcmatch.tournament_invitations
       SET status = 'invalidated',
           invalidation_reason = $2,
           responded_at = clock_timestamp()
       WHERE tournament_id = $1 AND status = 'pending'`,
      [tournamentId, reason],
    );
    return result.rowCount ?? 0;
  }

  async invalidatePendingInvitationsForMember(
    client: PoolClient,
    tournamentId: string,
    userId: string,
    reason: 'member_ineligible' | 'blocked',
  ): Promise<number> {
    const result = await client.query(
      `UPDATE fcmatch.tournament_invitations
       SET status = 'invalidated',
           invalidation_reason = $3,
           responded_at = clock_timestamp()
       WHERE tournament_id = $1 AND invitee_user_id = $2 AND status = 'pending'`,
      [tournamentId, userId, reason],
    );
    return result.rowCount ?? 0;
  }

  async invalidatePendingInvitationsForUsers(
    client: PoolClient,
    tournamentId: string,
    inviteeIds: readonly string[],
    reason: 'blocked',
  ): Promise<number> {
    if (!inviteeIds.length) return 0;
    const result = await client.query(
      `UPDATE fcmatch.tournament_invitations
       SET status = 'invalidated',
           invalidation_reason = $3,
           responded_at = clock_timestamp()
       WHERE tournament_id = $1
         AND invitee_user_id = ANY($2::uuid[])
         AND status = 'pending'`,
      [tournamentId, inviteeIds, reason],
    );
    return result.rowCount ?? 0;
  }
}
