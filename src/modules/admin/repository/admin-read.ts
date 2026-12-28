import type { PoolClient } from 'pg';
import { escapeLikePrefix } from '../dto/admin-queries.js';

export interface AdminDashboardCountsRow {
  readonly openReportsCount: number;
  readonly receivedReportsCount: number;
  readonly inReviewReportsCount: number;
  readonly inProgressTournamentsCount: number;
  readonly disputedMatchesCount: number;
  readonly totalUsersCount: number;
  readonly activeSuspensionsCount: number;
  readonly activeRestrictedUsersCount: number;
  readonly activeFullBlockUsersCount: number;
  readonly unreadNotificationsCount: number;
}

export interface AdminSystemJobRow {
  readonly job: 'groups_advancement' | 'auto_confirm' | 'evidence_cleanup';
  readonly lastRunAt: string | null;
  readonly succeeded: boolean | null;
  readonly processed: number | null;
}

export interface AdminSystemDbSnapshot {
  readonly databaseOk: boolean;
  readonly jobs: readonly AdminSystemJobRow[];
  readonly pendingReportsCount: number;
  readonly legacyBackfilledCount: number;
  readonly lastReconciledAt: string | null;
}

export interface AdminUserListRow {
  readonly id: string;
  readonly publicId: string;
  readonly publicNumber: string;
  readonly username: string;
  readonly usernameSort: string;
  readonly leagueName: string | null;
  readonly avatarKey: string | null;
  readonly emailVerified: boolean;
  readonly activeMeasureId: string | null;
  readonly activeMeasureNumber: string | null;
  readonly activeMeasureMode: 'restricted' | 'full_block' | null;
  readonly activeMeasureStartsAt: string | null;
  readonly activeMeasureExpiresAt: string | null;
  readonly activeMeasureReason: string | null;
  readonly activeMeasurePrimaryCaseId: string | null;
  readonly activeMeasurePrimaryCaseNumber: string | null;
  readonly openReportsCount: number;
  readonly tournamentsCount: number;
  readonly createdAt: string;
}

export interface AdminUserDetailRow extends AdminUserListRow {
  readonly totalReportsCount: number;
  readonly organizedTournamentsCount: number;
  readonly updatedAt: string;
}

export interface AdminUserTournamentRow {
  readonly tournamentId: string;
  readonly name: string | null;
  readonly format: 'league' | 'knockout' | 'groups' | null;
  readonly status: 'draft' | 'open' | 'in_progress' | 'finished' | 'cancelled';
  readonly isOrganizer: boolean;
  readonly isCollaborator: boolean;
  readonly participationStatus:
    'none' | 'unknown' | 'active' | 'withdrawn' | 'expelled' | 'disqualified';
  readonly updatedAt: string;
}

export interface AdminTournamentListRow {
  readonly id: string;
  readonly name: string | null;
  readonly nameSort: string;
  readonly format: 'league' | 'knockout' | 'groups' | null;
  readonly status: 'draft' | 'open' | 'in_progress' | 'finished' | 'cancelled';
  readonly maxParticipants: number | null;
  readonly activeParticipantsCount: number;
  readonly disputedMatchesCount: number;
  readonly openReportsCount: number;
  readonly organizerId: string;
  readonly organizerPublicId: string;
  readonly organizerPublicNumber: string;
  readonly organizerUsername: string;
  readonly organizerAvatarKey: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly sortTs: string;
}

export interface AdminTournamentDetailRow extends AdminTournamentListRow {
  readonly description: string | null;
  readonly badge: 'generic' | 'shield' | 'trophy';
  readonly advanceMode: 'free' | 'rounds' | null;
  readonly collaboratorsCount: number;
  readonly matchesCount: number;
}

export interface AdminCollaboratorRow {
  readonly id: string;
  readonly publicId: string;
  readonly publicNumber: string;
  readonly username: string;
  readonly avatarKey: string | null;
}

export interface AdminTournamentMemberRow {
  readonly memberId: string;
  readonly userId: string;
  readonly userPublicId: string;
  readonly userPublicNumber: string;
  readonly userUsername: string;
  readonly userAvatarKey: string | null;
  readonly isOrganizer: boolean;
  readonly isCollaborator: boolean;
  readonly isParticipant: boolean;
  readonly participationStatus:
    'none' | 'unknown' | 'active' | 'withdrawn' | 'expelled' | 'disqualified';
  readonly createdAt: string;
}

export interface AdminMatchRow {
  readonly id: string;
  readonly tournamentId: string;
  readonly tournamentName: string | null;
  readonly status:
    | 'blocked'
    | 'pending'
    | 'reported'
    | 'confirmed'
    | 'disputed'
    | 'cancelled'
    | 'wo';
  readonly leg: number;
  readonly phase: 'regular' | 'knockout';
  readonly roundNumber: number | null;
  readonly groupNumber: number | null;
  readonly homeUserId: string | null;
  readonly homePublicId: string | null;
  readonly homePublicNumber: string | null;
  readonly homeUsername: string | null;
  readonly homeAvatarKey: string | null;
  readonly awayUserId: string | null;
  readonly awayPublicId: string | null;
  readonly awayPublicNumber: string | null;
  readonly awayUsername: string | null;
  readonly awayAvatarKey: string | null;
  readonly confirmedHomeScore: number | null;
  readonly confirmedAwayScore: number | null;
  readonly reportedHomeScore: number | null;
  readonly reportedAwayScore: number | null;
  readonly hasActiveDispute: boolean;
  readonly disputeReason: string | null;
  readonly confirmedAt: string | null;
  readonly createdAt: string;
}

export interface AdminMatchDetailRow extends AdminMatchRow {
  readonly tournamentFormat: 'league' | 'knockout' | 'groups' | null;
  readonly tournamentStatus:
    'draft' | 'open' | 'in_progress' | 'finished' | 'cancelled';
  readonly reportedAt: string | null;
  readonly disputeOpenedAt: string | null;
  readonly disputeResolvedAt: string | null;
  readonly evidenceCount: number;
  readonly relatedReportsCount: number;
}

export interface AdminAuditEventRow {
  readonly id: string;
  readonly occurredAt: string;
  readonly actorType: 'owner' | 'operator_cli' | 'system';
  readonly action: string;
  readonly resourceType: string;
  readonly resourceId: string | null;
  readonly caseId: string | null;
  readonly caseNumber: string | null;
  readonly outcome: 'success' | 'failure' | 'denied';
  readonly reason: string | null;
  readonly correlationId: string;
  readonly metadata: Record<string, string | number | boolean | null>;
}

const TRACKED_JOBS = [
  'groups_advancement',
  'auto_confirm',
  'evidence_cleanup',
] as const;

export class AdminReadRepository {
  async dashboardCounts(
    client: PoolClient,
    adminId: string,
    now: Date = new Date(),
  ): Promise<AdminDashboardCountsRow> {
    const nowIso = now.toISOString();
    const res = await client.query<{
      received_reports: string;
      in_review_reports: string;
      in_progress_tournaments: string;
      disputed_matches: string;
      total_users: string;
      active_restricted: string;
      active_full_block: string;
      unread_notifications: string;
    }>(
      `SELECT
         (SELECT count(*) FROM fcmatch.admin_safety_cases WHERE status = 'received')::text AS received_reports,
         (SELECT count(*) FROM fcmatch.admin_safety_cases WHERE status = 'in_review')::text AS in_review_reports,
         (SELECT count(*) FROM fcmatch.tournaments WHERE status = 'in_progress')::text AS in_progress_tournaments,
         (SELECT count(*) FROM fcmatch.matches WHERE status = 'disputed')::text AS disputed_matches,
         (SELECT count(*) FROM fcmatch.users)::text AS total_users,
         (SELECT count(*) FROM fcmatch.admin_account_measures WHERE status = 'active' AND mode = 'restricted' AND expires_at > $2::timestamptz)::text AS active_restricted,
         (SELECT count(*) FROM fcmatch.admin_account_measures WHERE status = 'active' AND mode = 'full_block' AND expires_at > $2::timestamptz)::text AS active_full_block,
         (SELECT count(*) FROM fcmatch.admin_notifications WHERE admin_id = $1::uuid AND read_at IS NULL)::text AS unread_notifications`,
      [adminId, nowIso],
    );
    const r = res.rows[0]!;
    const received = Number(r.received_reports);
    const inReview = Number(r.in_review_reports);
    const restricted = Number(r.active_restricted);
    const fullBlock = Number(r.active_full_block);
    return {
      openReportsCount: received + inReview,
      receivedReportsCount: received,
      inReviewReportsCount: inReview,
      inProgressTournamentsCount: Number(r.in_progress_tournaments),
      disputedMatchesCount: Number(r.disputed_matches),
      totalUsersCount: Number(r.total_users),
      activeSuspensionsCount: restricted + fullBlock,
      activeRestrictedUsersCount: restricted,
      activeFullBlockUsersCount: fullBlock,
      unreadNotificationsCount: Number(r.unread_notifications),
    };
  }

  async systemSnapshot(client: PoolClient): Promise<AdminSystemDbSnapshot> {
    await client.query('SELECT 1');

    // Utiliza el índice competition_job_runs_job_created_idx por cada tarea conocida.
    const jobsRes = await client.query<{
      job: 'groups_advancement' | 'auto_confirm' | 'evidence_cleanup';
      last_run_at: string | null;
      succeeded: boolean | null;
      processed: number | null;
    }>(
      `SELECT
         j.job,
         to_char(latest.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS last_run_at,
         latest.succeeded,
         latest.processed
       FROM unnest($1::text[]) AS j(job)
       LEFT JOIN LATERAL (
         SELECT created_at, succeeded, processed
         FROM fcmatch.competition_job_runs r
         WHERE r.job = j.job
         ORDER BY r.created_at DESC, r.id DESC
         LIMIT 1
       ) latest ON true`,
      [TRACKED_JOBS],
    );

    const reconRes = await client.query<{
      pending_reports: string;
      legacy_backfilled_count: number | null;
      last_reconciled_at: string | null;
    }>(
      `SELECT
         (SELECT count(*) FROM fcmatch.safety_reports sr
          LEFT JOIN fcmatch.admin_safety_cases ac ON ac.safety_report_id = sr.id
          WHERE ac.id IS NULL)::text AS pending_reports,
         ps.legacy_backfilled_count,
         to_char(ps.last_reconciled_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS last_reconciled_at
       FROM (SELECT 1) one
       LEFT JOIN fcmatch.admin_projection_state ps ON ps.singleton_key = 1`,
    );

    const recon = reconRes.rows[0]!;
    return {
      databaseOk: true,
      jobs: jobsRes.rows.map((row) => ({
        job: row.job,
        lastRunAt: row.last_run_at,
        succeeded: row.succeeded,
        processed: row.processed,
      })),
      pendingReportsCount: Number(recon.pending_reports),
      legacyBackfilledCount: recon.legacy_backfilled_count ?? 0,
      lastReconciledAt: recon.last_reconciled_at,
    };
  }

  async userExists(client: PoolClient, userId: string): Promise<boolean> {
    const res = await client.query<{ ok: number }>(
      `SELECT 1 AS ok FROM fcmatch.users WHERE id = $1::uuid`,
      [userId],
    );
    return Boolean(res.rows[0]);
  }

  async listUsers(
    client: PoolClient,
    filter: {
      q?: string;
      accountStatus:
        | 'all'
        | 'active'
        | 'email_unverified'
        | 'restricted'
        | 'full_block'
        | 'suspended';
      sortBy: 'createdAt' | 'username';
      sortDir: 'asc' | 'desc';
      limit: number;
      page?: number;
      afterCursor?: { readonly v: string; readonly id: string };
      now?: Date;
    },
  ): Promise<{ rows: AdminUserListRow[]; total: number | null }> {
    const nowIso = (filter.now ?? new Date()).toISOString();
    const basePredicates: string[] = [];
    const baseValues: unknown[] = [nowIso];

    if (filter.q) {
      if (/^\d{8}$/.test(filter.q)) {
        baseValues.push(Number.parseInt(filter.q, 10));
        basePredicates.push(`u.public_number = $${baseValues.length}::integer`);
      } else {
        baseValues.push(`${escapeLikePrefix(filter.q.toLowerCase())}%`);
        basePredicates.push(
          `lower(u.username) COLLATE "C" LIKE $${baseValues.length} ESCAPE '\\'`,
        );
      }
    }

    if (filter.accountStatus === 'active') {
      basePredicates.push(
        `u.email_verified_at IS NOT NULL AND am.measure_id IS NULL`,
      );
    } else if (filter.accountStatus === 'email_unverified') {
      basePredicates.push(
        `u.email_verified_at IS NULL AND am.measure_id IS NULL`,
      );
    } else if (filter.accountStatus === 'restricted') {
      basePredicates.push(`am.mode = 'restricted'`);
    } else if (filter.accountStatus === 'full_block') {
      basePredicates.push(`am.mode = 'full_block'`);
    } else if (filter.accountStatus === 'suspended') {
      basePredicates.push(`am.measure_id IS NOT NULL`);
    }

    const activeJoin = `LEFT JOIN fcmatch.admin_account_measures am
      ON am.user_id = u.id AND am.status = 'active' AND am.expires_at > $1::timestamptz`;

    const baseWhere =
      basePredicates.length > 0 ? `WHERE ${basePredicates.join(' AND ')}` : '';

    let total: number | null = null;
    if (!filter.afterCursor) {
      const countRes = await client.query<{ count: string }>(
        `SELECT count(*)::text AS count
         FROM fcmatch.users u
         ${activeJoin}
         ${baseWhere}`,
        baseValues,
      );
      total = Number(countRes.rows[0]!.count);
    }

    const dir = filter.sortDir === 'asc' ? 'ASC' : 'DESC';
    const cmp = filter.sortDir === 'asc' ? '>' : '<';
    const queryPredicates = [...basePredicates];
    const queryValues = [...baseValues];

    if (filter.afterCursor) {
      if (filter.sortBy === 'username') {
        queryValues.push(filter.afterCursor.v, filter.afterCursor.id);
        queryPredicates.push(
          `(lower(u.username) COLLATE "C", u.id) ${cmp} ($${queryValues.length - 1}::text COLLATE "C", $${queryValues.length}::uuid)`,
        );
      } else {
        queryValues.push(filter.afterCursor.v, filter.afterCursor.id);
        queryPredicates.push(
          `(u.created_at, u.id) ${cmp} ($${queryValues.length - 1}::timestamptz, $${queryValues.length}::uuid)`,
        );
      }
    }

    const whereClause =
      queryPredicates.length > 0
        ? `WHERE ${queryPredicates.join(' AND ')}`
        : '';

    const orderBy =
      filter.sortBy === 'username'
        ? `lower(u.username) COLLATE "C" ${dir}, u.id ${dir}`
        : `u.created_at ${dir}, u.id ${dir}`;

    let paginationClause: string;
    if (filter.afterCursor) {
      queryValues.push(filter.limit + 1);
      paginationClause = `LIMIT $${queryValues.length}`;
    } else {
      const offset = ((filter.page ?? 1) - 1) * filter.limit;
      queryValues.push(filter.limit + 1, offset);
      paginationClause = `LIMIT $${queryValues.length - 1} OFFSET $${queryValues.length}`;
    }

    // Proyección explícita: NUNCA selecciona email ni password_hash.
    const rowsRes = await client.query<AdminUserListRow>(
      `SELECT
         u.id,
         u.public_id AS "publicId",
         u.public_number::text AS "publicNumber",
         u.username,
         lower(u.username) AS "usernameSort",
         u.league_name AS "leagueName",
         u.avatar_key AS "avatarKey",
         (u.email_verified_at IS NOT NULL) AS "emailVerified",
         am.measure_id AS "activeMeasureId",
         m.measure_number::text AS "activeMeasureNumber",
         am.mode AS "activeMeasureMode",
         to_char(am.starts_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "activeMeasureStartsAt",
         to_char(am.expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "activeMeasureExpiresAt",
         am.reason AS "activeMeasureReason",
         m.primary_case_id AS "activeMeasurePrimaryCaseId",
         pac.case_number::text AS "activeMeasurePrimaryCaseNumber",
         (SELECT count(*)::int FROM fcmatch.admin_safety_cases ac
          WHERE ac.reported_user_id = u.id AND ac.status IN ('received', 'in_review')) AS "openReportsCount",
         (SELECT count(*)::int FROM fcmatch.tournament_members tm
          WHERE tm.user_id = u.id) AS "tournamentsCount",
         to_char(u.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt"
       FROM fcmatch.users u
       ${activeJoin}
       LEFT JOIN fcmatch.admin_measures m ON m.id = am.measure_id
       LEFT JOIN fcmatch.admin_safety_cases pac ON pac.id = m.primary_case_id
       ${whereClause}
       ORDER BY ${orderBy}
       ${paginationClause}`,
      queryValues,
    );

    return { rows: rowsRes.rows, total };
  }

  async findUserDetail(
    client: PoolClient,
    userId: string,
    now: Date = new Date(),
  ): Promise<AdminUserDetailRow | undefined> {
    // Proyección explícita: NUNCA expone email.
    const res = await client.query<AdminUserDetailRow>(
      `SELECT
         u.id,
         u.public_id AS "publicId",
         u.public_number::text AS "publicNumber",
         u.username,
         lower(u.username) AS "usernameSort",
         u.league_name AS "leagueName",
         u.avatar_key AS "avatarKey",
         (u.email_verified_at IS NOT NULL) AS "emailVerified",
         am.measure_id AS "activeMeasureId",
         m.measure_number::text AS "activeMeasureNumber",
         am.mode AS "activeMeasureMode",
         to_char(am.starts_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "activeMeasureStartsAt",
         to_char(am.expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "activeMeasureExpiresAt",
         am.reason AS "activeMeasureReason",
         m.primary_case_id AS "activeMeasurePrimaryCaseId",
         pac.case_number::text AS "activeMeasurePrimaryCaseNumber",
         (SELECT count(*)::int FROM fcmatch.admin_safety_cases ac
          WHERE ac.reported_user_id = u.id AND ac.status IN ('received', 'in_review')) AS "openReportsCount",
         (SELECT count(*)::int FROM fcmatch.admin_safety_cases ac
          WHERE ac.reported_user_id = u.id) AS "totalReportsCount",
         (SELECT count(*)::int FROM fcmatch.tournament_members tm
          WHERE tm.user_id = u.id) AS "tournamentsCount",
         (SELECT count(*)::int FROM fcmatch.tournaments t
          WHERE t.organizer_id = u.id) AS "organizedTournamentsCount",
         to_char(u.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt",
         to_char(u.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "updatedAt"
       FROM fcmatch.users u
       LEFT JOIN fcmatch.admin_account_measures am
         ON am.user_id = u.id AND am.status = 'active' AND am.expires_at > $2::timestamptz
       LEFT JOIN fcmatch.admin_measures m ON m.id = am.measure_id
       LEFT JOIN fcmatch.admin_safety_cases pac ON pac.id = m.primary_case_id
       WHERE u.id = $1::uuid`,
      [userId, now.toISOString()],
    );
    return res.rows[0];
  }

  async listUserTournaments(
    client: PoolClient,
    userId: string,
    filter: {
      status:
        'all' | 'draft' | 'open' | 'in_progress' | 'finished' | 'cancelled';
      limit: number;
      page?: number;
      afterCursor?: { readonly ts: string; readonly id: string };
    },
  ): Promise<{ rows: AdminUserTournamentRow[]; total: number | null }> {
    const basePredicates = ['tm.user_id = $1::uuid'];
    const baseValues: unknown[] = [userId];

    if (filter.status !== 'all') {
      baseValues.push(filter.status);
      basePredicates.push(`t.status = $${baseValues.length}`);
    }

    const baseWhere = `WHERE ${basePredicates.join(' AND ')}`;
    let total: number | null = null;
    if (!filter.afterCursor) {
      const countRes = await client.query<{ count: string }>(
        `SELECT count(*)::text AS count
         FROM fcmatch.tournament_members tm
         JOIN fcmatch.tournaments t ON t.id = tm.tournament_id
         ${baseWhere}`,
        baseValues,
      );
      total = Number(countRes.rows[0]!.count);
    }

    const queryPredicates = [...basePredicates];
    const queryValues = [...baseValues];
    if (filter.afterCursor) {
      queryValues.push(filter.afterCursor.ts, filter.afterCursor.id);
      queryPredicates.push(
        `(t.updated_at, t.id) < ($${queryValues.length - 1}::timestamptz, $${queryValues.length}::uuid)`,
      );
    }

    let paginationClause: string;
    if (filter.afterCursor) {
      queryValues.push(filter.limit + 1);
      paginationClause = `LIMIT $${queryValues.length}`;
    } else {
      const offset = ((filter.page ?? 1) - 1) * filter.limit;
      queryValues.push(filter.limit + 1, offset);
      paginationClause = `LIMIT $${queryValues.length - 1} OFFSET $${queryValues.length}`;
    }

    const res = await client.query<AdminUserTournamentRow>(
      `SELECT
         t.id AS "tournamentId",
         t.name,
         t.format,
         t.status,
         (t.organizer_id = tm.user_id) AS "isOrganizer",
         tm.is_collaborator AS "isCollaborator",
         tm.participation_status AS "participationStatus",
         to_char(t.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "updatedAt"
       FROM fcmatch.tournament_members tm
       JOIN fcmatch.tournaments t ON t.id = tm.tournament_id
       WHERE ${queryPredicates.join(' AND ')}
       ORDER BY t.updated_at DESC, t.id DESC
       ${paginationClause}`,
      queryValues,
    );
    return { rows: res.rows, total };
  }

  async tournamentExists(
    client: PoolClient,
    tournamentId: string,
  ): Promise<boolean> {
    const res = await client.query<{ ok: number }>(
      `SELECT 1 AS ok FROM fcmatch.tournaments WHERE id = $1::uuid`,
      [tournamentId],
    );
    return Boolean(res.rows[0]);
  }

  async findTournamentFormat(
    client: PoolClient,
    tournamentId: string,
  ): Promise<{ format: 'league' | 'knockout' | 'groups' | null } | undefined> {
    const res = await client.query<{
      format: 'league' | 'knockout' | 'groups' | null;
    }>(`SELECT format FROM fcmatch.tournaments WHERE id = $1::uuid`, [
      tournamentId,
    ]);
    return res.rows[0];
  }

  async listTournaments(
    client: PoolClient,
    filter: {
      q?: string;
      status:
        'all' | 'draft' | 'open' | 'in_progress' | 'finished' | 'cancelled';
      format: 'all' | 'league' | 'knockout' | 'groups' | 'unassigned';
      sortBy: 'updatedAt' | 'createdAt' | 'name';
      sortDir: 'asc' | 'desc';
      limit: number;
      page?: number;
      afterCursor?: { readonly v: string; readonly id: string };
    },
  ): Promise<{ rows: AdminTournamentListRow[]; total: number | null }> {
    const basePredicates: string[] = [];
    const baseValues: unknown[] = [];

    if (filter.q) {
      baseValues.push(`%${escapeLikePrefix(filter.q.toLowerCase())}%`);
      basePredicates.push(
        `lower(COALESCE(t.name, '')) LIKE $${baseValues.length} ESCAPE '\\'`,
      );
    }
    if (filter.status !== 'all') {
      baseValues.push(filter.status);
      basePredicates.push(`t.status = $${baseValues.length}`);
    }
    if (filter.format === 'unassigned') {
      basePredicates.push(`t.format IS NULL`);
    } else if (filter.format !== 'all') {
      baseValues.push(filter.format);
      basePredicates.push(`t.format = $${baseValues.length}`);
    }

    const baseWhere =
      basePredicates.length > 0 ? `WHERE ${basePredicates.join(' AND ')}` : '';
    let total: number | null = null;
    if (!filter.afterCursor) {
      const countRes = await client.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM fcmatch.tournaments t ${baseWhere}`,
        baseValues,
      );
      total = Number(countRes.rows[0]!.count);
    }

    const dir = filter.sortDir === 'asc' ? 'ASC' : 'DESC';
    const cmp = filter.sortDir === 'asc' ? '>' : '<';
    const queryPredicates = [...basePredicates];
    const queryValues = [...baseValues];

    if (filter.afterCursor) {
      if (filter.sortBy === 'name') {
        queryValues.push(filter.afterCursor.v, filter.afterCursor.id);
        queryPredicates.push(
          `(lower(COALESCE(t.name, '')), t.id) ${cmp} ($${queryValues.length - 1}::text, $${queryValues.length}::uuid)`,
        );
      } else {
        const col =
          filter.sortBy === 'createdAt' ? 't.created_at' : 't.updated_at';
        queryValues.push(filter.afterCursor.v, filter.afterCursor.id);
        queryPredicates.push(
          `(${col}, t.id) ${cmp} ($${queryValues.length - 1}::timestamptz, $${queryValues.length}::uuid)`,
        );
      }
    }

    const whereClause =
      queryPredicates.length > 0
        ? `WHERE ${queryPredicates.join(' AND ')}`
        : '';

    const sortCol =
      filter.sortBy === 'createdAt'
        ? 't.created_at'
        : filter.sortBy === 'name'
          ? "lower(COALESCE(t.name, ''))"
          : 't.updated_at';

    const sortTsCol =
      filter.sortBy === 'createdAt' ? 't.created_at' : 't.updated_at';

    let paginationClause: string;
    if (filter.afterCursor) {
      queryValues.push(filter.limit + 1);
      paginationClause = `LIMIT $${queryValues.length}`;
    } else {
      const offset = ((filter.page ?? 1) - 1) * filter.limit;
      queryValues.push(filter.limit + 1, offset);
      paginationClause = `LIMIT $${queryValues.length - 1} OFFSET $${queryValues.length}`;
    }

    const res = await client.query<AdminTournamentListRow>(
      `SELECT
         t.id,
         t.name,
         lower(COALESCE(t.name, '')) AS "nameSort",
         t.format,
         t.status,
         t.max_participants AS "maxParticipants",
         (SELECT count(*)::int FROM fcmatch.tournament_members tm
          WHERE tm.tournament_id = t.id AND tm.is_participant AND tm.status = 'active') AS "activeParticipantsCount",
         (SELECT count(*)::int FROM fcmatch.matches m
          WHERE m.tournament_id = t.id AND m.status = 'disputed') AS "disputedMatchesCount",
         (SELECT count(*)::int FROM fcmatch.admin_safety_cases ac
          WHERE ac.tournament_id = t.id AND ac.status IN ('received', 'in_review')) AS "openReportsCount",
         u.id AS "organizerId",
         u.public_id AS "organizerPublicId",
         u.public_number::text AS "organizerPublicNumber",
         u.username AS "organizerUsername",
         u.avatar_key AS "organizerAvatarKey",
         to_char(t.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt",
         to_char(t.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "updatedAt",
         to_char(${sortTsCol} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "sortTs"
       FROM fcmatch.tournaments t
       JOIN fcmatch.users u ON u.id = t.organizer_id
       ${whereClause}
       ORDER BY ${sortCol} ${dir}, t.id ${dir}
       ${paginationClause}`,
      queryValues,
    );

    return { rows: res.rows, total };
  }

  async findTournamentDetail(
    client: PoolClient,
    tournamentId: string,
  ): Promise<
    | {
        tournament: AdminTournamentDetailRow;
        collaborators: readonly AdminCollaboratorRow[];
      }
    | undefined
  > {
    const res = await client.query<AdminTournamentDetailRow>(
      `SELECT
         t.id,
         t.name,
         lower(COALESCE(t.name, '')) AS "nameSort",
         t.description,
         t.badge,
         t.format,
         t.advance_mode AS "advanceMode",
         t.status,
         t.max_participants AS "maxParticipants",
         (SELECT count(*)::int FROM fcmatch.tournament_members tm
          WHERE tm.tournament_id = t.id AND tm.is_participant AND tm.status = 'active') AS "activeParticipantsCount",
         (SELECT count(*)::int FROM fcmatch.tournament_members tm
          WHERE tm.tournament_id = t.id AND tm.is_collaborator) AS "collaboratorsCount",
         (SELECT count(*)::int FROM fcmatch.matches m
          WHERE m.tournament_id = t.id) AS "matchesCount",
         (SELECT count(*)::int FROM fcmatch.matches m
          WHERE m.tournament_id = t.id AND m.status = 'disputed') AS "disputedMatchesCount",
         (SELECT count(*)::int FROM fcmatch.admin_safety_cases ac
          WHERE ac.tournament_id = t.id AND ac.status IN ('received', 'in_review')) AS "openReportsCount",
         u.id AS "organizerId",
         u.public_id AS "organizerPublicId",
         u.public_number::text AS "organizerPublicNumber",
         u.username AS "organizerUsername",
         u.avatar_key AS "organizerAvatarKey",
         to_char(t.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt",
         to_char(t.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "updatedAt",
         to_char(t.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "sortTs"
       FROM fcmatch.tournaments t
       JOIN fcmatch.users u ON u.id = t.organizer_id
       WHERE t.id = $1::uuid`,
      [tournamentId],
    );
    const tournament = res.rows[0];
    if (!tournament) return undefined;

    const collabRes = await client.query<AdminCollaboratorRow>(
      `SELECT
         u.id,
         u.public_id AS "publicId",
         u.public_number::text AS "publicNumber",
         u.username,
         u.avatar_key AS "avatarKey"
       FROM fcmatch.tournament_members tm
       JOIN fcmatch.users u ON u.id = tm.user_id
       WHERE tm.tournament_id = $1::uuid AND tm.is_collaborator = true
       ORDER BY tm.created_at ASC, u.id ASC`,
      [tournamentId],
    );

    return { tournament, collaborators: collabRes.rows };
  }

  async listTournamentMembers(
    client: PoolClient,
    tournamentId: string,
    filter: {
      participationStatus:
        | 'all'
        | 'active'
        | 'withdrawn'
        | 'expelled'
        | 'disqualified'
        | 'none'
        | 'unknown';
      limit: number;
      page?: number;
      afterCursor?: { readonly ts: string; readonly id: string };
    },
  ): Promise<{ rows: AdminTournamentMemberRow[]; total: number | null }> {
    const basePredicates = ['tm.tournament_id = $1::uuid'];
    const baseValues: unknown[] = [tournamentId];

    if (filter.participationStatus !== 'all') {
      baseValues.push(filter.participationStatus);
      basePredicates.push(`tm.participation_status = $${baseValues.length}`);
    }

    const baseWhere = `WHERE ${basePredicates.join(' AND ')}`;
    let total: number | null = null;
    if (!filter.afterCursor) {
      const countRes = await client.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM fcmatch.tournament_members tm ${baseWhere}`,
        baseValues,
      );
      total = Number(countRes.rows[0]!.count);
    }

    const queryPredicates = [...basePredicates];
    const queryValues = [...baseValues];
    if (filter.afterCursor) {
      queryValues.push(filter.afterCursor.ts, filter.afterCursor.id);
      queryPredicates.push(
        `(tm.created_at, tm.id) > ($${queryValues.length - 1}::timestamptz, $${queryValues.length}::uuid)`,
      );
    }

    let paginationClause: string;
    if (filter.afterCursor) {
      queryValues.push(filter.limit + 1);
      paginationClause = `LIMIT $${queryValues.length}`;
    } else {
      const offset = ((filter.page ?? 1) - 1) * filter.limit;
      queryValues.push(filter.limit + 1, offset);
      paginationClause = `LIMIT $${queryValues.length - 1} OFFSET $${queryValues.length}`;
    }

    const res = await client.query<AdminTournamentMemberRow>(
      `SELECT
         tm.id AS "memberId",
         u.id AS "userId",
         u.public_id AS "userPublicId",
         u.public_number::text AS "userPublicNumber",
         u.username AS "userUsername",
         u.avatar_key AS "userAvatarKey",
         (t.organizer_id = tm.user_id) AS "isOrganizer",
         tm.is_collaborator AS "isCollaborator",
         tm.is_participant AS "isParticipant",
         tm.participation_status AS "participationStatus",
         to_char(tm.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt"
       FROM fcmatch.tournament_members tm
       JOIN fcmatch.tournaments t ON t.id = tm.tournament_id
       JOIN fcmatch.users u ON u.id = tm.user_id
       WHERE ${queryPredicates.join(' AND ')}
       ORDER BY tm.created_at ASC, tm.id ASC
       ${paginationClause}`,
      queryValues,
    );

    return { rows: res.rows, total };
  }

  async listMatches(
    client: PoolClient,
    filter: {
      tournamentId?: string;
      status:
        | 'all'
        | 'blocked'
        | 'pending'
        | 'reported'
        | 'confirmed'
        | 'disputed'
        | 'cancelled'
        | 'wo';
      phase?: 'all' | 'regular' | 'knockout';
      round?: number;
      q?: string;
      sortDir: 'asc' | 'desc';
      limit: number;
      page?: number;
      afterCursor?: { readonly ts: string; readonly id: string };
    },
  ): Promise<{ rows: AdminMatchRow[]; total: number | null }> {
    const basePredicates: string[] = [];
    const baseValues: unknown[] = [];

    if (filter.tournamentId) {
      baseValues.push(filter.tournamentId);
      basePredicates.push(`m.tournament_id = $${baseValues.length}::uuid`);
    }
    if (filter.status !== 'all') {
      baseValues.push(filter.status);
      basePredicates.push(`m.status = $${baseValues.length}`);
    }
    if (filter.phase === 'regular') {
      basePredicates.push(`m.regular_round_id IS NOT NULL`);
    } else if (filter.phase === 'knockout') {
      basePredicates.push(`m.tie_id IS NOT NULL`);
    }
    if (filter.round !== undefined) {
      baseValues.push(filter.round);
      basePredicates.push(
        `COALESCE(rr.number, kr.number) = $${baseValues.length}`,
      );
    }
    if (filter.q) {
      baseValues.push(`%${escapeLikePrefix(filter.q.toLowerCase())}%`);
      const idx = baseValues.length;
      basePredicates.push(
        `(lower(COALESCE(t.name, '')) LIKE $${idx} ESCAPE '\\'
          OR lower(COALESCE(uh.username, '')) LIKE $${idx} ESCAPE '\\'
          OR lower(COALESCE(ua.username, '')) LIKE $${idx} ESCAPE '\\')`,
      );
    }

    const baseWhere =
      basePredicates.length > 0 ? `WHERE ${basePredicates.join(' AND ')}` : '';

    let total: number | null = null;
    if (!filter.afterCursor) {
      const countRes = await client.query<{ count: string }>(
        `SELECT count(*)::text AS count
         FROM fcmatch.matches m
         JOIN fcmatch.tournaments t ON t.id = m.tournament_id
         LEFT JOIN fcmatch.rounds rr ON rr.id = m.regular_round_id
         LEFT JOIN fcmatch.ties ti ON ti.id = m.tie_id
         LEFT JOIN fcmatch.rounds kr ON kr.id = ti.round_id
         LEFT JOIN fcmatch.users uh ON uh.id = m.home_id
         LEFT JOIN fcmatch.users ua ON ua.id = m.away_id
         ${baseWhere}`,
        baseValues,
      );
      total = Number(countRes.rows[0]!.count);
    }

    const dir = filter.sortDir === 'asc' ? 'ASC' : 'DESC';
    const cmp = filter.sortDir === 'asc' ? '>' : '<';
    const queryPredicates = [...basePredicates];
    const queryValues = [...baseValues];

    if (filter.afterCursor) {
      queryValues.push(filter.afterCursor.ts, filter.afterCursor.id);
      queryPredicates.push(
        `(m.created_at, m.id) ${cmp} ($${queryValues.length - 1}::timestamptz, $${queryValues.length}::uuid)`,
      );
    }

    const whereClause =
      queryPredicates.length > 0
        ? `WHERE ${queryPredicates.join(' AND ')}`
        : '';

    let paginationClause: string;
    if (filter.afterCursor) {
      queryValues.push(filter.limit + 1);
      paginationClause = `LIMIT $${queryValues.length}`;
    } else {
      const offset = ((filter.page ?? 1) - 1) * filter.limit;
      queryValues.push(filter.limit + 1, offset);
      paginationClause = `LIMIT $${queryValues.length - 1} OFFSET $${queryValues.length}`;
    }

    const res = await client.query<AdminMatchRow>(
      `SELECT
         m.id,
         m.tournament_id AS "tournamentId",
         t.name AS "tournamentName",
         m.status,
         m.leg,
         CASE WHEN m.regular_round_id IS NOT NULL THEN 'regular' ELSE 'knockout' END AS "phase",
         COALESCE(rr.number, kr.number) AS "roundNumber",
         g.number AS "groupNumber",
         uh.id AS "homeUserId",
         uh.public_id AS "homePublicId",
         uh.public_number::text AS "homePublicNumber",
         uh.username AS "homeUsername",
         uh.avatar_key AS "homeAvatarKey",
         ua.id AS "awayUserId",
         ua.public_id AS "awayPublicId",
         ua.public_number::text AS "awayPublicNumber",
         ua.username AS "awayUsername",
         ua.avatar_key AS "awayAvatarKey",
         CASE WHEN m.status = 'confirmed' THEN m.home_score ELSE NULL END AS "confirmedHomeScore",
         CASE WHEN m.status = 'confirmed' THEN m.away_score ELSE NULL END AS "confirmedAwayScore",
         mr.home_score AS "reportedHomeScore",
         mr.away_score AS "reportedAwayScore",
         (d.id IS NOT NULL AND d.resolved_at IS NULL) AS "hasActiveDispute",
         d.reason AS "disputeReason",
         to_char(m.confirmed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "confirmedAt",
         to_char(m.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt"
       FROM fcmatch.matches m
       JOIN fcmatch.tournaments t ON t.id = m.tournament_id
       LEFT JOIN fcmatch.rounds rr ON rr.id = m.regular_round_id
       LEFT JOIN fcmatch.groups g ON g.id = m.group_id
       LEFT JOIN fcmatch.ties ti ON ti.id = m.tie_id
       LEFT JOIN fcmatch.rounds kr ON kr.id = ti.round_id
       LEFT JOIN fcmatch.users uh ON uh.id = m.home_id
       LEFT JOIN fcmatch.users ua ON ua.id = m.away_id
       LEFT JOIN LATERAL (
         SELECT home_score, away_score
         FROM fcmatch.match_reports r
         WHERE r.match_id = m.id
         ORDER BY r.updated_at DESC, r.id DESC
         LIMIT 1
       ) mr ON true
       LEFT JOIN fcmatch.disputes d ON d.match_id = m.id
       ${whereClause}
       ORDER BY m.created_at ${dir}, m.id ${dir}
       ${paginationClause}`,
      queryValues,
    );

    return { rows: res.rows, total };
  }

  async findMatchDetail(
    client: PoolClient,
    matchId: string,
  ): Promise<AdminMatchDetailRow | undefined> {
    const res = await client.query<AdminMatchDetailRow>(
      `SELECT
         m.id,
         m.tournament_id AS "tournamentId",
         t.name AS "tournamentName",
         t.format AS "tournamentFormat",
         t.status AS "tournamentStatus",
         m.status,
         m.leg,
         CASE WHEN m.regular_round_id IS NOT NULL THEN 'regular' ELSE 'knockout' END AS "phase",
         COALESCE(rr.number, kr.number) AS "roundNumber",
         g.number AS "groupNumber",
         uh.id AS "homeUserId",
         uh.public_id AS "homePublicId",
         uh.public_number::text AS "homePublicNumber",
         uh.username AS "homeUsername",
         uh.avatar_key AS "homeAvatarKey",
         ua.id AS "awayUserId",
         ua.public_id AS "awayPublicId",
         ua.public_number::text AS "awayPublicNumber",
         ua.username AS "awayUsername",
         ua.avatar_key AS "awayAvatarKey",
         CASE WHEN m.status = 'confirmed' THEN m.home_score ELSE NULL END AS "confirmedHomeScore",
         CASE WHEN m.status = 'confirmed' THEN m.away_score ELSE NULL END AS "confirmedAwayScore",
         mr.home_score AS "reportedHomeScore",
         mr.away_score AS "reportedAwayScore",
         to_char(mr.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "reportedAt",
         (d.id IS NOT NULL AND d.resolved_at IS NULL) AS "hasActiveDispute",
         d.reason AS "disputeReason",
         to_char(d.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "disputeOpenedAt",
         to_char(d.resolved_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "disputeResolvedAt",
         (SELECT count(*)::int FROM fcmatch.evidence_files ef
          JOIN fcmatch.match_reports r2 ON r2.id = ef.report_id
          WHERE r2.match_id = m.id AND ef.deleted_at IS NULL) AS "evidenceCount",
         (SELECT count(*)::int FROM fcmatch.admin_safety_cases ac
          WHERE ac.match_id = m.id) AS "relatedReportsCount",
         to_char(m.confirmed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "confirmedAt",
         to_char(m.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt"
       FROM fcmatch.matches m
       JOIN fcmatch.tournaments t ON t.id = m.tournament_id
       LEFT JOIN fcmatch.rounds rr ON rr.id = m.regular_round_id
       LEFT JOIN fcmatch.groups g ON g.id = m.group_id
       LEFT JOIN fcmatch.ties ti ON ti.id = m.tie_id
       LEFT JOIN fcmatch.rounds kr ON kr.id = ti.round_id
       LEFT JOIN fcmatch.users uh ON uh.id = m.home_id
       LEFT JOIN fcmatch.users ua ON ua.id = m.away_id
       LEFT JOIN LATERAL (
         SELECT home_score, away_score, updated_at
         FROM fcmatch.match_reports r
         WHERE r.match_id = m.id
         ORDER BY r.updated_at DESC, r.id DESC
         LIMIT 1
       ) mr ON true
       LEFT JOIN fcmatch.disputes d ON d.match_id = m.id
       WHERE m.id = $1::uuid`,
      [matchId],
    );
    return res.rows[0];
  }

  async listAuditEvents(
    client: PoolClient,
    filter: {
      caseNumber?: number | null;
      q?: string;
      action?: string;
      outcome: 'all' | 'success' | 'failure' | 'denied';
      resourceType?: string;
      from?: Date;
      to?: Date;
      limit: number;
      after?: { readonly occurredAt: string; readonly id: string };
    },
  ): Promise<AdminAuditEventRow[]> {
    const predicates: string[] = [];
    const values: unknown[] = [];

    if (filter.q) {
      if (filter.caseNumber !== undefined && filter.caseNumber !== null) {
        values.push(filter.caseNumber);
        predicates.push(`ac.case_number = $${values.length}::bigint`);
      } else if (
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
          filter.q,
        )
      ) {
        values.push(filter.q);
        const idx = values.length;
        predicates.push(
          `(ae.resource_id = $${idx} OR ae.case_id = $${idx}::uuid OR ae.correlation_id = $${idx}::uuid)`,
        );
      } else {
        values.push(filter.q);
        predicates.push(`ae.resource_id = $${values.length}`);
      }
    }

    if (filter.action) {
      values.push(filter.action);
      predicates.push(`ae.action = $${values.length}`);
    }
    if (filter.outcome !== 'all') {
      values.push(filter.outcome);
      predicates.push(`ae.outcome = $${values.length}`);
    }
    if (filter.resourceType) {
      values.push(filter.resourceType);
      predicates.push(`ae.resource_type = $${values.length}`);
    }
    if (filter.from) {
      values.push(filter.from.toISOString());
      predicates.push(`ae.occurred_at >= $${values.length}::timestamptz`);
    }
    if (filter.to) {
      values.push(filter.to.toISOString());
      predicates.push(`ae.occurred_at < $${values.length}::timestamptz`);
    }
    if (filter.after) {
      values.push(filter.after.occurredAt, filter.after.id);
      predicates.push(
        `(ae.occurred_at, ae.id) < ($${values.length - 1}::timestamptz, $${values.length}::uuid)`,
      );
    }

    const whereClause =
      predicates.length > 0 ? `WHERE ${predicates.join(' AND ')}` : '';
    values.push(filter.limit + 1);

    const res = await client.query<AdminAuditEventRow>(
      `SELECT
         ae.id,
         to_char(ae.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "occurredAt",
         ae.actor_type AS "actorType",
         ae.action,
         ae.resource_type AS "resourceType",
         ae.resource_id AS "resourceId",
         ae.case_id AS "caseId",
         ac.case_number::text AS "caseNumber",
         ae.outcome,
         ae.reason,
         ae.correlation_id AS "correlationId",
         ae.metadata
       FROM fcmatch.admin_audit_events ae
       LEFT JOIN fcmatch.admin_safety_cases ac ON ac.id = ae.case_id
       ${whereClause}
       ORDER BY ae.occurred_at DESC, ae.id DESC
       LIMIT $${values.length}`,
      values,
    );
    return res.rows;
  }

  async findAuditEventById(
    client: PoolClient,
    id: string,
  ): Promise<AdminAuditEventRow | undefined> {
    const res = await client.query<AdminAuditEventRow>(
      `SELECT
         ae.id,
         to_char(ae.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "occurredAt",
         ae.actor_type AS "actorType",
         ae.action,
         ae.resource_type AS "resourceType",
         ae.resource_id AS "resourceId",
         ae.case_id AS "caseId",
         ac.case_number::text AS "caseNumber",
         ae.outcome,
         ae.reason,
         ae.correlation_id AS "correlationId",
         ae.metadata
       FROM fcmatch.admin_audit_events ae
       LEFT JOIN fcmatch.admin_safety_cases ac ON ac.id = ae.case_id
       WHERE ae.id = $1::uuid`,
      [id],
    );
    return res.rows[0];
  }
}
