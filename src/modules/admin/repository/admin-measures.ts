import type { Pool, PoolClient } from 'pg';
import type { ContentModerationScope } from '../../safety/service/content-moderation.js';
import type { AdminDurationPreset } from '../dto/admin-measures.js';

export type AdminIdempotencyScope =
  'apply_suspension' | 'lift_suspension' | 'hide_content' | 'restore_content';

export interface StoredIdempotencyRow {
  readonly requestHash: Buffer;
  readonly responseStatus: number;
  readonly responseBody: Record<string, unknown>;
}

export interface LockedUserForMeasureRow {
  readonly id: string;
  readonly emailVerified: boolean;
  readonly username: string;
  readonly leagueName: string | null;
  readonly avatarKey: string | null;
}

export interface LockedTournamentForMeasureRow {
  readonly id: string;
  readonly organizerId: string;
  readonly name: string | null;
  readonly description: string | null;
  readonly status: string;
}

export interface AdminAccountMeasureRow {
  readonly id: string;
  readonly measureNumber: string;
  readonly userId: string;
  readonly mode: 'restricted' | 'full_block';
  readonly status: 'active' | 'lifted' | 'expired';
  readonly durationPreset: AdminDurationPreset;
  readonly durationMinutes: number;
  readonly reason: string;
  readonly startsAt: string;
  readonly expiresAt: string;
  readonly liftedAt: string | null;
  readonly liftReason: string | null;
  readonly primaryCaseId: string | null;
  readonly primaryCaseNumber: string | null;
  readonly createdAt: string;
}

export interface AdminContentModerationRow {
  readonly id: string;
  readonly measureNumber: string;
  readonly caseId: string | null;
  readonly caseNumber: string | null;
  readonly contentScope: ContentModerationScope;
  readonly targetId: string;
  readonly targetUserId: string | null;
  readonly targetTournamentId: string | null;
  readonly caseContentVersion: string | null;
  readonly contentVersion: string;
  readonly status: 'hidden' | 'restored';
  readonly reason: string;
  readonly restoredAt: string | null;
  readonly restoreReason: string | null;
  readonly createdAt: string;
}

export interface AdminCaseMeasureListRow {
  readonly id: string;
  readonly measureNumber: string;
  readonly kind: 'account_restriction' | 'account_full_block' | 'content_hide';
  readonly linkedAt: string;
  readonly createdAt: string;
  readonly accountStatus: 'active' | 'lifted' | 'expired' | null;
  readonly accountExpiresAt: string | null;
  readonly accountReason: string | null;
  readonly contentStatus: 'hidden' | 'restored' | null;
  readonly contentScope: ContentModerationScope | null;
  readonly contentTargetId: string | null;
  readonly contentVersion: string | null;
  readonly contentReason: string | null;
}

export interface SuspensionImpactCommitmentRow {
  readonly kind:
    | 'participant_tournament'
    | 'organizer_tournament'
    | 'collaborator_tournament'
    | 'delegated_dispute'
    | 'open_match'
    | 'open_dispute';
  readonly resourceId: string;
  readonly label: string;
}

export interface FullBlockImpactSnapshot {
  readonly activeParticipatingTournamentsCount: number;
  readonly activeOrganizedTournamentsCount: number;
  readonly activeCollaboratorTournamentsCount: number;
  readonly activeDelegatedDisputesCount: number;
  readonly openMatchesCount: number;
  readonly reportedMatchesCount: number;
  readonly openDisputesCount: number;
  readonly sampleCommitments: readonly SuspensionImpactCommitmentRow[];
}

export interface LockedCaseForMeasureRow {
  readonly id: string;
  readonly caseNumber: string;
  readonly status: 'received' | 'in_review' | 'closed';
  readonly targetType:
    | 'user'
    | 'profile'
    | 'avatar'
    | 'tournament_name'
    | 'tournament_description'
    | 'match_evidence';
  readonly targetId: string;
  readonly reportedUserId: string | null;
  readonly tournamentId: string | null;
  readonly matchId: string | null;
  readonly contentVersion: string;
  readonly contextSnapshot: Record<string, unknown>;
}

export class AdminMeasuresRepository {
  constructor(private readonly pool?: Pool) {}

  async findIdempotency(
    client: PoolClient,
    adminId: string,
    scope: AdminIdempotencyScope,
    key: string,
    now: Date,
  ): Promise<StoredIdempotencyRow | undefined> {
    const res = await client.query<{
      request_hash: Buffer;
      response_status: number;
      response_body: Record<string, unknown>;
    }>(
      `SELECT request_hash, response_status, response_body
       FROM fcmatch.admin_idempotency_keys
       WHERE admin_id = $1::uuid
         AND scope = $2
         AND idempotency_key = $3
         AND expires_at > $4::timestamptz`,
      [adminId, scope, key, now.toISOString()],
    );
    const row = res.rows[0];
    if (!row) return undefined;
    return {
      requestHash: row.request_hash,
      responseStatus: row.response_status,
      responseBody: row.response_body,
    };
  }

  async saveIdempotency(
    client: PoolClient,
    input: {
      adminId: string;
      scope: AdminIdempotencyScope;
      key: string;
      requestHash: Buffer;
      responseStatus: number;
      responseBody: Record<string, unknown>;
      createdAt: Date;
      expiresAt: Date;
    },
  ): Promise<void> {
    await client.query(
      `DELETE FROM fcmatch.admin_idempotency_keys
       WHERE admin_id = $1::uuid
         AND scope = $2
         AND idempotency_key = $3
         AND expires_at <= $4::timestamptz`,
      [input.adminId, input.scope, input.key, input.createdAt.toISOString()],
    );
    await client.query(
      `INSERT INTO fcmatch.admin_idempotency_keys (
         admin_id,
         scope,
         idempotency_key,
         request_hash,
         response_status,
         response_body,
         created_at,
         expires_at
       ) VALUES ($1::uuid, $2, $3, $4, $5, $6::jsonb, $7::timestamptz, $8::timestamptz)`,
      [
        input.adminId,
        input.scope,
        input.key,
        input.requestHash,
        input.responseStatus,
        JSON.stringify(input.responseBody),
        input.createdAt.toISOString(),
        input.expiresAt.toISOString(),
      ],
    );
  }

  async cleanupExpiredIdempotencyKeys(now = new Date()): Promise<number> {
    if (!this.pool) return 0;
    const res = await this.pool.query(
      `DELETE FROM fcmatch.admin_idempotency_keys
       WHERE expires_at <= $1::timestamptz`,
      [now.toISOString()],
    );
    return res.rowCount ?? 0;
  }

  async lockUser(
    client: PoolClient,
    userId: string,
  ): Promise<LockedUserForMeasureRow | undefined> {
    const res = await client.query<LockedUserForMeasureRow>(
      `SELECT
         id,
         (email_verified_at IS NOT NULL) AS "emailVerified",
         username,
         league_name AS "leagueName",
         avatar_key AS "avatarKey"
       FROM fcmatch.users
       WHERE id = $1::uuid
       FOR NO KEY UPDATE`,
      [userId],
    );
    return res.rows[0];
  }

  async userExists(client: PoolClient, userId: string): Promise<boolean> {
    const res = await client.query<{ ok: number }>(
      'SELECT 1 AS ok FROM fcmatch.users WHERE id = $1::uuid',
      [userId],
    );
    return res.rowCount === 1;
  }

  async lockTournament(
    client: PoolClient,
    tournamentId: string,
  ): Promise<LockedTournamentForMeasureRow | undefined> {
    const res = await client.query<LockedTournamentForMeasureRow>(
      `SELECT
         id,
         organizer_id AS "organizerId",
         name,
         description,
         status
       FROM fcmatch.tournaments
       WHERE id = $1::uuid
       FOR UPDATE`,
      [tournamentId],
    );
    return res.rows[0];
  }

  async lockCaseForMeasure(
    client: PoolClient,
    caseId: string,
  ): Promise<LockedCaseForMeasureRow | undefined> {
    const res = await client.query<LockedCaseForMeasureRow>(
      `SELECT
         ac.id,
         ac.case_number::text AS "caseNumber",
         ac.status,
         ac.target_type AS "targetType",
         sr.target_id AS "targetId",
         ac.reported_user_id AS "reportedUserId",
         ac.tournament_id AS "tournamentId",
         ac.match_id AS "matchId",
         sr.content_version AS "contentVersion",
         sr.context_snapshot AS "contextSnapshot"
       FROM fcmatch.admin_safety_cases ac
       JOIN fcmatch.safety_reports sr ON sr.id = ac.safety_report_id
       WHERE ac.id = $1::uuid
       FOR UPDATE OF ac`,
      [caseId],
    );
    return res.rows[0];
  }

  async expireStaleAccountMeasuresInTx(
    client: PoolClient,
    userId: string,
    now: Date,
  ): Promise<number> {
    const res = await client.query(
      `UPDATE fcmatch.admin_account_measures
       SET status = 'expired',
           expired_recorded_at = GREATEST($2::timestamptz, expires_at)
       WHERE user_id = $1::uuid
         AND status = 'active'
         AND expires_at <= $2::timestamptz`,
      [userId, now.toISOString()],
    );
    return res.rowCount ?? 0;
  }

  async findOpenAccountMeasureInTx(
    client: PoolClient,
    userId: string,
  ): Promise<AdminAccountMeasureRow | undefined> {
    const res = await client.query<AdminAccountMeasureRow>(
      `SELECT
         am.measure_id AS id,
         m.measure_number::text AS "measureNumber",
         am.user_id AS "userId",
         am.mode,
         am.status,
         am.duration_preset AS "durationPreset",
         am.duration_minutes AS "durationMinutes",
         am.reason,
         to_char(am.starts_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "startsAt",
         to_char(am.expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "expiresAt",
         to_char(am.lifted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "liftedAt",
         am.lift_reason AS "liftReason",
         m.primary_case_id AS "primaryCaseId",
         ac.case_number::text AS "primaryCaseNumber",
         to_char(am.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt"
       FROM fcmatch.admin_account_measures am
       JOIN fcmatch.admin_measures m ON m.id = am.measure_id
       LEFT JOIN fcmatch.admin_safety_cases ac ON ac.id = m.primary_case_id
       WHERE am.user_id = $1::uuid
         AND am.status = 'active'
       FOR UPDATE OF am`,
      [userId],
    );
    return res.rows[0];
  }

  async findAccountMeasureByIdInTx(
    client: PoolClient,
    userId: string,
    measureId: string,
  ): Promise<AdminAccountMeasureRow | undefined> {
    const res = await client.query<AdminAccountMeasureRow>(
      `SELECT
         am.measure_id AS id,
         m.measure_number::text AS "measureNumber",
         am.user_id AS "userId",
         am.mode,
         am.status,
         am.duration_preset AS "durationPreset",
         am.duration_minutes AS "durationMinutes",
         am.reason,
         to_char(am.starts_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "startsAt",
         to_char(am.expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "expiresAt",
         to_char(am.lifted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "liftedAt",
         am.lift_reason AS "liftReason",
         m.primary_case_id AS "primaryCaseId",
         ac.case_number::text AS "primaryCaseNumber",
         to_char(am.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt"
       FROM fcmatch.admin_account_measures am
       JOIN fcmatch.admin_measures m ON m.id = am.measure_id
       LEFT JOIN fcmatch.admin_safety_cases ac ON ac.id = m.primary_case_id
       WHERE am.measure_id = $1::uuid
         AND am.user_id = $2::uuid
       FOR UPDATE OF am`,
      [measureId, userId],
    );
    return res.rows[0];
  }

  /**
   * Evalúa los 6 ejes de impacto deportivo para `full_block`.
   * Cuando `lockTournaments` es true (durante la escritura), adquiere `FOR SHARE` en
   * orden ascendente de UUID sobre los torneos activos vinculados tras el lock de `users`.
   */
  async evaluateFullBlockImpact(
    client: PoolClient,
    userId: string,
    lockTournaments: boolean,
  ): Promise<FullBlockImpactSnapshot> {
    if (lockTournaments) {
      await client.query(
        `SELECT t.id
         FROM fcmatch.tournaments t
         WHERE t.id IN (
           SELECT tm.tournament_id
           FROM fcmatch.tournament_members tm
           WHERE tm.user_id = $1::uuid AND tm.status = 'active'
           UNION
           SELECT t2.id
           FROM fcmatch.tournaments t2
           WHERE t2.organizer_id = $1::uuid AND t2.status IN ('open', 'in_progress')
           UNION
           SELECT m.tournament_id
           FROM fcmatch.moderation_delegations md
           JOIN fcmatch.disputes d ON d.id = md.dispute_id
           JOIN fcmatch.matches m ON m.id = d.match_id
           WHERE md.user_id = $1::uuid AND md.ended_at IS NULL
         )
         AND t.status IN ('open', 'in_progress')
         ORDER BY t.id ASC
         FOR SHARE OF t`,
        [userId],
      );
    }

    const countsRes = await client.query<{
      active_participating: string;
      active_organized: string;
      active_collaborator: string;
      active_delegated: string;
      open_matches: string;
      reported_matches: string;
      open_disputes: string;
    }>(
      `WITH open_user_matches AS (
         SELECT id, status, tournament_id
         FROM fcmatch.matches
         WHERE home_id = $1::uuid
           AND status IN ('blocked', 'pending', 'reported', 'disputed')
         UNION
         SELECT id, status, tournament_id
         FROM fcmatch.matches
         WHERE away_id = $1::uuid
           AND status IN ('blocked', 'pending', 'reported', 'disputed')
       ),
       active_org_or_collab_tournaments AS (
         SELECT id FROM fcmatch.tournaments
         WHERE organizer_id = $1::uuid AND status IN ('open', 'in_progress')
         UNION
         SELECT tm.tournament_id AS id
         FROM fcmatch.tournament_members tm
         JOIN fcmatch.tournaments t ON t.id = tm.tournament_id
         WHERE tm.user_id = $1::uuid
           AND tm.status = 'active'
           AND tm.is_collaborator = true
           AND t.status IN ('open', 'in_progress')
       ),
       user_open_disputes AS (
         SELECT d.id
         FROM open_user_matches oum
         JOIN fcmatch.disputes d ON d.match_id = oum.id
         WHERE oum.status = 'disputed' AND d.resolved_at IS NULL
         UNION
         SELECT d.id
         FROM fcmatch.moderation_delegations md
         JOIN fcmatch.disputes d ON d.id = md.dispute_id
         JOIN fcmatch.matches m ON m.id = d.match_id
         JOIN fcmatch.tournaments t ON t.id = m.tournament_id
         WHERE md.user_id = $1::uuid
           AND md.ended_at IS NULL
           AND d.resolved_at IS NULL
           AND m.status = 'disputed'
           AND t.status = 'in_progress'
         UNION
         SELECT d.id
         FROM active_org_or_collab_tournaments aot
         JOIN fcmatch.matches m ON m.tournament_id = aot.id
         JOIN fcmatch.disputes d ON d.match_id = m.id
         WHERE m.status = 'disputed' AND d.resolved_at IS NULL
       )
       SELECT
         (SELECT count(*)
          FROM fcmatch.tournament_members tm
          JOIN fcmatch.tournaments t ON t.id = tm.tournament_id
          WHERE tm.user_id = $1::uuid
            AND tm.status = 'active'
            AND tm.is_participant = true
            AND t.status IN ('open', 'in_progress'))::text AS active_participating,
         (SELECT count(*)
          FROM fcmatch.tournaments t
          WHERE t.organizer_id = $1::uuid
            AND t.status IN ('open', 'in_progress'))::text AS active_organized,
         (SELECT count(*)
          FROM fcmatch.tournament_members tm
          JOIN fcmatch.tournaments t ON t.id = tm.tournament_id
          WHERE tm.user_id = $1::uuid
            AND tm.status = 'active'
            AND tm.is_collaborator = true
            AND t.status IN ('open', 'in_progress'))::text AS active_collaborator,
         (SELECT count(*)
          FROM fcmatch.moderation_delegations md
          JOIN fcmatch.disputes d ON d.id = md.dispute_id
          JOIN fcmatch.matches m ON m.id = d.match_id
          JOIN fcmatch.tournaments t ON t.id = m.tournament_id
          WHERE md.user_id = $1::uuid
            AND md.ended_at IS NULL
            AND d.resolved_at IS NULL
            AND m.status = 'disputed'
            AND t.status = 'in_progress')::text AS active_delegated,
         (SELECT count(*) FROM open_user_matches)::text AS open_matches,
         (SELECT count(*) FROM open_user_matches WHERE status = 'reported')::text AS reported_matches,
         (SELECT count(*) FROM user_open_disputes)::text AS open_disputes`,
      [userId],
    );

    const c = countsRes.rows[0]!;
    const activeParticipatingTournamentsCount = Number(c.active_participating);
    const activeOrganizedTournamentsCount = Number(c.active_organized);
    const activeCollaboratorTournamentsCount = Number(c.active_collaborator);
    const activeDelegatedDisputesCount = Number(c.active_delegated);
    const openMatchesCount = Number(c.open_matches);
    const reportedMatchesCount = Number(c.reported_matches);
    const openDisputesCount = Number(c.open_disputes);

    const sampleCommitments: SuspensionImpactCommitmentRow[] = [];
    if (
      activeParticipatingTournamentsCount +
        activeOrganizedTournamentsCount +
        activeCollaboratorTournamentsCount +
        activeDelegatedDisputesCount +
        openMatchesCount +
        openDisputesCount >
      0
    ) {
      const sampleRes = await client.query<SuspensionImpactCommitmentRow>(
        `(SELECT
            'organizer_tournament'::text AS kind,
            t.id AS "resourceId",
            COALESCE(t.name, 'Torneo sin nombre') AS label
          FROM fcmatch.tournaments t
          WHERE t.organizer_id = $1::uuid AND t.status IN ('open', 'in_progress')
          ORDER BY t.updated_at DESC, t.id DESC
          LIMIT 3)
         UNION ALL
         (SELECT
            'participant_tournament'::text AS kind,
            t.id AS "resourceId",
            COALESCE(t.name, 'Torneo sin nombre') AS label
          FROM fcmatch.tournament_members tm
          JOIN fcmatch.tournaments t ON t.id = tm.tournament_id
          WHERE tm.user_id = $1::uuid
            AND tm.status = 'active'
            AND tm.is_participant = true
            AND t.status IN ('open', 'in_progress')
          ORDER BY t.updated_at DESC, t.id DESC
          LIMIT 3)
         UNION ALL
         (SELECT
            'collaborator_tournament'::text AS kind,
            t.id AS "resourceId",
            COALESCE(t.name, 'Torneo sin nombre') AS label
          FROM fcmatch.tournament_members tm
          JOIN fcmatch.tournaments t ON t.id = tm.tournament_id
          WHERE tm.user_id = $1::uuid
            AND tm.status = 'active'
            AND tm.is_collaborator = true
            AND t.status IN ('open', 'in_progress')
          ORDER BY t.updated_at DESC, t.id DESC
          LIMIT 2)
         UNION ALL
         (SELECT
            'delegated_dispute'::text AS kind,
            m.id AS "resourceId",
            COALESCE(t.name, 'Disputa delegada') AS label
          FROM fcmatch.moderation_delegations md
          JOIN fcmatch.disputes d ON d.id = md.dispute_id
          JOIN fcmatch.matches m ON m.id = d.match_id
          JOIN fcmatch.tournaments t ON t.id = m.tournament_id
          WHERE md.user_id = $1::uuid
            AND md.ended_at IS NULL
            AND d.resolved_at IS NULL
            AND m.status = 'disputed'
            AND t.status = 'in_progress'
          ORDER BY m.created_at DESC, m.id DESC
          LIMIT 2)
         LIMIT 10`,
        [userId],
      );
      sampleCommitments.push(...sampleRes.rows);
    }

    return {
      activeParticipatingTournamentsCount,
      activeOrganizedTournamentsCount,
      activeCollaboratorTournamentsCount,
      activeDelegatedDisputesCount,
      openMatchesCount,
      reportedMatchesCount,
      openDisputesCount,
      sampleCommitments,
    };
  }

  async insertAccountMeasureInTx(
    client: PoolClient,
    input: {
      userId: string;
      mode: 'restricted' | 'full_block';
      durationPreset: AdminDurationPreset;
      durationMinutes: number;
      reason: string;
      startsAt: Date;
      expiresAt: Date;
      caseId: string | null;
      adminId: string;
      correlationId: string;
    },
  ): Promise<AdminAccountMeasureRow> {
    const kind =
      input.mode === 'full_block'
        ? 'account_full_block'
        : 'account_restriction';
    const master = (
      await client.query<{ id: string; measure_number: string }>(
        `INSERT INTO fcmatch.admin_measures (
           kind,
           target_user_id,
           target_tournament_id,
           primary_case_id,
           created_by_admin_id,
           correlation_id
         ) VALUES ($1, $2::uuid, NULL, $3::uuid, $4::uuid, $5::uuid)
         RETURNING id, measure_number::text AS measure_number`,
        [kind, input.userId, input.caseId, input.adminId, input.correlationId],
      )
    ).rows[0]!;

    await client.query(
      `INSERT INTO fcmatch.admin_account_measures (
         measure_id,
         user_id,
         mode,
         status,
         duration_preset,
         duration_minutes,
         reason,
         starts_at,
         expires_at
       ) VALUES ($1::uuid, $2::uuid, $3, 'active', $4, $5, $6, $7::timestamptz, $8::timestamptz)`,
      [
        master.id,
        input.userId,
        input.mode,
        input.durationPreset,
        input.durationMinutes,
        input.reason,
        input.startsAt.toISOString(),
        input.expiresAt.toISOString(),
      ],
    );

    if (input.caseId) {
      await client.query(
        `INSERT INTO fcmatch.admin_safety_case_measures (
           case_id,
           measure_id,
           linked_by_admin_id
         ) VALUES ($1::uuid, $2::uuid, $3::uuid)
         ON CONFLICT (case_id, measure_id) DO NOTHING`,
        [input.caseId, master.id, input.adminId],
      );
    }

    return (await this.findAccountMeasureByIdInTx(
      client,
      input.userId,
      master.id,
    ))!;
  }

  async liftAccountMeasureInTx(
    client: PoolClient,
    input: {
      userId: string;
      measureId: string;
      reason: string;
      adminId: string;
      liftedAt: Date;
    },
  ): Promise<AdminAccountMeasureRow> {
    await client.query(
      `UPDATE fcmatch.admin_account_measures
       SET status = 'lifted',
           lifted_at = GREATEST($2::timestamptz, starts_at),
           lifted_by_admin_id = $3::uuid,
           lift_reason = $4
       WHERE measure_id = $1::uuid AND status = 'active'`,
      [
        input.measureId,
        input.liftedAt.toISOString(),
        input.adminId,
        input.reason,
      ],
    );
    return (await this.findAccountMeasureByIdInTx(
      client,
      input.userId,
      input.measureId,
    ))!;
  }

  async listUserMeasures(
    client: PoolClient,
    userId: string,
    query: {
      limit: number;
      page?: number;
      afterCursor?: { readonly ts: string; readonly id: string };
    },
  ): Promise<{ rows: AdminAccountMeasureRow[]; total: number | null }> {
    const predicates = ['am.user_id = $1::uuid'];
    const values: unknown[] = [userId];
    let total: number | null = null;
    if (query.page !== undefined) {
      const countRes = await client.query<{ total: string }>(
        `SELECT count(*)::text AS total
         FROM fcmatch.admin_account_measures am
         WHERE am.user_id = $1::uuid`,
        [userId],
      );
      total = Number(countRes.rows[0]!.total);
    }
    if (query.afterCursor) {
      values.push(query.afterCursor.ts, query.afterCursor.id);
      predicates.push(
        `(am.created_at, am.measure_id) < ($${values.length - 1}::timestamptz, $${values.length}::uuid)`,
      );
    }
    values.push(query.limit + 1);
    const limitParam = `$${values.length}`;
    let offsetSql = '';
    if (query.page !== undefined) {
      values.push((query.page - 1) * query.limit);
      offsetSql = `OFFSET $${values.length}`;
    }

    const res = await client.query<AdminAccountMeasureRow>(
      `SELECT
         am.measure_id AS id,
         m.measure_number::text AS "measureNumber",
         am.user_id AS "userId",
         am.mode,
         am.status,
         am.duration_preset AS "durationPreset",
         am.duration_minutes AS "durationMinutes",
         am.reason,
         to_char(am.starts_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "startsAt",
         to_char(am.expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "expiresAt",
         to_char(am.lifted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "liftedAt",
         am.lift_reason AS "liftReason",
         m.primary_case_id AS "primaryCaseId",
         ac.case_number::text AS "primaryCaseNumber",
         to_char(am.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt"
       FROM fcmatch.admin_account_measures am
       JOIN fcmatch.admin_measures m ON m.id = am.measure_id
       LEFT JOIN fcmatch.admin_safety_cases ac ON ac.id = m.primary_case_id
       WHERE ${predicates.join(' AND ')}
       ORDER BY am.created_at DESC, am.measure_id DESC
       LIMIT ${limitParam} ${offsetSql}`,
      values,
    );
    return { rows: res.rows, total };
  }

  async insertContentModerationInTx(
    client: PoolClient,
    input: {
      caseId: string;
      contentScope: ContentModerationScope;
      targetId: string;
      targetUserId: string | null;
      targetTournamentId: string | null;
      caseContentVersion: string | null;
      contentVersion: string;
      reason: string;
      adminId: string;
      correlationId: string;
    },
  ): Promise<AdminContentModerationRow> {
    const master = (
      await client.query<{ id: string }>(
        `INSERT INTO fcmatch.admin_measures (
           kind,
           target_user_id,
           target_tournament_id,
           primary_case_id,
           created_by_admin_id,
           correlation_id
         ) VALUES ('content_hide', $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid)
         RETURNING id`,
        [
          input.targetUserId,
          input.targetTournamentId,
          input.caseId,
          input.adminId,
          input.correlationId,
        ],
      )
    ).rows[0]!;

    await client.query(
      `INSERT INTO fcmatch.admin_content_moderations (
         measure_id,
         case_id,
         content_scope,
         target_id,
         target_user_id,
         target_tournament_id,
         case_content_version,
         content_version,
         status,
         reason
       ) VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $5::uuid, $6::uuid, $7, $8, 'hidden', $9)`,
      [
        master.id,
        input.caseId,
        input.contentScope,
        input.targetId,
        input.targetUserId,
        input.targetTournamentId,
        input.caseContentVersion,
        input.contentVersion,
        input.reason,
      ],
    );

    await client.query(
      `INSERT INTO fcmatch.admin_safety_case_measures (
         case_id,
         measure_id,
         linked_by_admin_id
       ) VALUES ($1::uuid, $2::uuid, $3::uuid)
       ON CONFLICT (case_id, measure_id) DO NOTHING`,
      [input.caseId, master.id, input.adminId],
    );

    return (await this.findContentModerationByIdInTx(client, master.id))!;
  }

  async findContentModerationByIdInTx(
    client: PoolClient,
    measureId: string,
    lock = false,
  ): Promise<AdminContentModerationRow | undefined> {
    const res = await client.query<AdminContentModerationRow>(
      `SELECT
         cm.measure_id AS id,
         m.measure_number::text AS "measureNumber",
         cm.case_id AS "caseId",
         ac.case_number::text AS "caseNumber",
         cm.content_scope AS "contentScope",
         cm.target_id AS "targetId",
         cm.target_user_id AS "targetUserId",
         cm.target_tournament_id AS "targetTournamentId",
         cm.case_content_version AS "caseContentVersion",
         cm.content_version AS "contentVersion",
         cm.status,
         cm.reason,
         to_char(cm.restored_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "restoredAt",
         cm.restore_reason AS "restoreReason",
         to_char(cm.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt"
       FROM fcmatch.admin_content_moderations cm
       JOIN fcmatch.admin_measures m ON m.id = cm.measure_id
       LEFT JOIN fcmatch.admin_safety_cases ac ON ac.id = cm.case_id
       WHERE cm.measure_id = $1::uuid
       ${lock ? 'FOR UPDATE OF cm' : ''}`,
      [measureId],
    );
    return res.rows[0];
  }

  async restoreContentModerationInTx(
    client: PoolClient,
    input: {
      measureId: string;
      reason: string;
      adminId: string;
      restoredAt: Date;
    },
  ): Promise<AdminContentModerationRow> {
    await client.query(
      `UPDATE fcmatch.admin_content_moderations
       SET status = 'restored',
           restored_at = GREATEST($2::timestamptz, created_at),
           restored_by_admin_id = $3::uuid,
           restore_reason = $4
       WHERE measure_id = $1::uuid AND status = 'hidden'`,
      [
        input.measureId,
        input.restoredAt.toISOString(),
        input.adminId,
        input.reason,
      ],
    );
    return (await this.findContentModerationByIdInTx(client, input.measureId))!;
  }

  async listActiveHideMeasureNumbersForVersion(
    client: PoolClient,
    scope: ContentModerationScope,
    targetId: string,
    contentVersion: string,
  ): Promise<string[]> {
    const res = await client.query<{ measure_number: string }>(
      `SELECT m.measure_number::text AS measure_number
       FROM fcmatch.admin_content_moderations cm
       JOIN fcmatch.admin_measures m ON m.id = cm.measure_id
       WHERE cm.content_scope = $1
         AND cm.target_id = $2::uuid
         AND cm.content_version = $3
         AND cm.status = 'hidden'
       ORDER BY cm.created_at ASC, cm.measure_id ASC`,
      [scope, targetId, contentVersion],
    );
    return res.rows.map((r) => r.measure_number);
  }

  async listActiveHideMeasureNumbersByTargets(
    client: PoolClient,
    entries: readonly {
      readonly scope: ContentModerationScope;
      readonly targetId: string;
      readonly contentVersion: string;
    }[],
  ): Promise<Map<string, string[]>> {
    const result = new Map<string, string[]>();
    if (entries.length === 0) return result;
    const targetIds = [...new Set(entries.map((e) => e.targetId))];
    const scopes = [...new Set(entries.map((e) => e.scope))];
    const res = await client.query<{
      content_scope: ContentModerationScope;
      target_id: string;
      content_version: string;
      measure_number: string;
    }>(
      `SELECT
         cm.content_scope,
         cm.target_id,
         cm.content_version,
         m.measure_number::text AS measure_number
       FROM fcmatch.admin_content_moderations cm
       JOIN fcmatch.admin_measures m ON m.id = cm.measure_id
       WHERE cm.status = 'hidden'
         AND cm.content_scope = ANY($1::text[])
         AND cm.target_id = ANY($2::uuid[])
       ORDER BY cm.created_at ASC, cm.measure_id ASC`,
      [scopes, targetIds],
    );
    for (const row of res.rows) {
      const key = `${row.content_scope}:${row.target_id}:${row.content_version}`;
      const list = result.get(key);
      if (list) list.push(row.measure_number);
      else result.set(key, [row.measure_number]);
    }
    return result;
  }

  async findLiveUserFieldsByIds(
    client: PoolClient,
    userIds: readonly string[],
  ): Promise<
    Map<
      string,
      { readonly avatarKey: string | null; readonly leagueName: string | null }
    >
  > {
    const result = new Map<
      string,
      { readonly avatarKey: string | null; readonly leagueName: string | null }
    >();
    const uniqueIds = [...new Set(userIds)];
    if (uniqueIds.length === 0) return result;
    const res = await client.query<{
      id: string;
      avatar_key: string | null;
      league_name: string | null;
    }>(
      `SELECT id, avatar_key, league_name
       FROM fcmatch.users
       WHERE id = ANY($1::uuid[])`,
      [uniqueIds],
    );
    for (const row of res.rows) {
      result.set(row.id, {
        avatarKey: row.avatar_key,
        leagueName: row.league_name,
      });
    }
    return result;
  }

  async findLiveTournamentFieldsByIds(
    client: PoolClient,
    tournamentIds: readonly string[],
  ): Promise<
    Map<
      string,
      { readonly name: string | null; readonly description: string | null }
    >
  > {
    const result = new Map<
      string,
      { readonly name: string | null; readonly description: string | null }
    >();
    const uniqueIds = [...new Set(tournamentIds)];
    if (uniqueIds.length === 0) return result;
    const res = await client.query<{
      id: string;
      name: string | null;
      description: string | null;
    }>(
      `SELECT id, name, description
       FROM fcmatch.tournaments
       WHERE id = ANY($1::uuid[])`,
      [uniqueIds],
    );
    for (const row of res.rows) {
      result.set(row.id, {
        name: row.name,
        description: row.description,
      });
    }
    return result;
  }

  async listCaseContentModerations(
    client: PoolClient,
    caseId: string,
  ): Promise<AdminContentModerationRow[]> {
    const res = await client.query<AdminContentModerationRow>(
      `SELECT
         cm.measure_id AS id,
         m.measure_number::text AS "measureNumber",
         cm.case_id AS "caseId",
         ac.case_number::text AS "caseNumber",
         cm.content_scope AS "contentScope",
         cm.target_id AS "targetId",
         cm.target_user_id AS "targetUserId",
         cm.target_tournament_id AS "targetTournamentId",
         cm.case_content_version AS "caseContentVersion",
         cm.content_version AS "contentVersion",
         cm.status,
         cm.reason,
         to_char(cm.restored_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "restoredAt",
         cm.restore_reason AS "restoreReason",
         to_char(cm.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt"
       FROM fcmatch.admin_content_moderations cm
       JOIN fcmatch.admin_measures m ON m.id = cm.measure_id
       LEFT JOIN fcmatch.admin_safety_cases ac ON ac.id = cm.case_id
       WHERE cm.case_id = $1::uuid
       ORDER BY cm.created_at DESC, cm.measure_id DESC`,
      [caseId],
    );
    return res.rows;
  }

  async listCaseMeasures(
    client: PoolClient,
    caseId: string,
    query: {
      limit: number;
      page?: number;
      afterCursor?: { readonly ts: string; readonly id: string };
    },
  ): Promise<{ rows: AdminCaseMeasureListRow[]; total: number | null }> {
    const predicates = ['scm.case_id = $1::uuid'];
    const values: unknown[] = [caseId];
    let total: number | null = null;
    if (query.page !== undefined) {
      const countRes = await client.query<{ total: string }>(
        `SELECT count(*)::text AS total
         FROM fcmatch.admin_safety_case_measures scm
         WHERE scm.case_id = $1::uuid`,
        [caseId],
      );
      total = Number(countRes.rows[0]!.total);
    }
    if (query.afterCursor) {
      values.push(query.afterCursor.ts, query.afterCursor.id);
      predicates.push(
        `(scm.linked_at, scm.measure_id) < ($${values.length - 1}::timestamptz, $${values.length}::uuid)`,
      );
    }
    values.push(query.limit + 1);
    const limitParam = `$${values.length}`;
    let offsetSql = '';
    if (query.page !== undefined) {
      values.push((query.page - 1) * query.limit);
      offsetSql = `OFFSET $${values.length}`;
    }

    const res = await client.query<AdminCaseMeasureListRow>(
      `SELECT
         m.id,
         m.measure_number::text AS "measureNumber",
         m.kind,
         to_char(scm.linked_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "linkedAt",
         to_char(m.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt",
         am.status AS "accountStatus",
         to_char(am.expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "accountExpiresAt",
         am.reason AS "accountReason",
         cm.status AS "contentStatus",
         cm.content_scope AS "contentScope",
         cm.target_id AS "contentTargetId",
         cm.content_version AS "contentVersion",
         cm.reason AS "contentReason"
       FROM fcmatch.admin_safety_case_measures scm
       JOIN fcmatch.admin_measures m ON m.id = scm.measure_id
       LEFT JOIN fcmatch.admin_account_measures am ON am.measure_id = m.id
       LEFT JOIN fcmatch.admin_content_moderations cm ON cm.measure_id = m.id
       WHERE ${predicates.join(' AND ')}
       ORDER BY scm.linked_at DESC, scm.measure_id DESC
       LIMIT ${limitParam} ${offsetSql}`,
      values,
    );
    return { rows: res.rows, total };
  }

  async findLinkedMeasureForCaseClose(
    client: PoolClient,
    caseId: string,
    measureId: string,
  ): Promise<
    | {
        readonly id: string;
        readonly measureNumber: string;
        readonly kind: string;
        readonly targetUserId: string | null;
        readonly targetTournamentId: string | null;
      }
    | undefined
  > {
    const res = await client.query<{
      id: string;
      measureNumber: string;
      kind: string;
      targetUserId: string | null;
      targetTournamentId: string | null;
    }>(
      `SELECT
         m.id,
         m.measure_number::text AS "measureNumber",
         m.kind,
         m.target_user_id AS "targetUserId",
         m.target_tournament_id AS "targetTournamentId"
       FROM fcmatch.admin_safety_case_measures scm
       JOIN fcmatch.admin_measures m ON m.id = scm.measure_id
       WHERE scm.case_id = $1::uuid AND scm.measure_id = $2::uuid`,
      [caseId, measureId],
    );
    return res.rows[0];
  }
}
