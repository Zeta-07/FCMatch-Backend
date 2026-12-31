import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type {
  AdminNotificationsRepository,
  EmitAdminNotificationInput,
} from './admin-notifications.js';

export type AdminSafetyCaseStatus = 'received' | 'in_review' | 'closed';
export type AdminSafetyCaseOutcome =
  'no_action' | 'insufficient_evidence' | 'measure_applied';
export type AdminSafetyCaseProjectionSource =
  'live' | 'reconciled' | 'legacy_backfill';

export interface ProjectSafetyReportInput {
  readonly id: string;
  readonly targetType:
    | 'user'
    | 'profile'
    | 'avatar'
    | 'tournament_name'
    | 'tournament_description'
    | 'match_evidence';
  readonly category:
    | 'harassment_discrimination_threats'
    | 'sexual_or_child_safety'
    | 'impersonation_or_privacy'
    | 'violence_or_offensive'
    | 'spam_or_other';
  readonly reportedUserId: string | null;
  readonly tournamentId: string | null;
  readonly matchId: string | null;
  readonly createdAt: string;
  readonly retentionCandidate?: {
    readonly kind: 'avatar' | 'match_evidence';
    readonly sourceId: string;
    readonly sourceKey: string;
    readonly sourceVersion: string;
    readonly contentType: string | null;
    readonly sizeBytes: number | null;
  };
}

export interface AdminSafetyCaseListRow {
  readonly id: string;
  readonly caseNumber: string;
  readonly status: AdminSafetyCaseStatus;
  readonly version: number;
  readonly projectionSource: AdminSafetyCaseProjectionSource;
  readonly targetType: ProjectSafetyReportInput['targetType'];
  readonly category: ProjectSafetyReportInput['category'];
  readonly reportedUserId: string | null;
  readonly reportedUserPublicId: string | null;
  readonly reportedUserPublicNumber: string | null;
  readonly reportedUserUsername: string | null;
  readonly reportedUserAvatarKey: string | null;
  readonly tournamentId: string | null;
  readonly tournamentName: string | null;
  readonly matchId: string | null;
  readonly resolutionOutcome: AdminSafetyCaseOutcome | null;
  readonly reopenedCount: number;
  readonly reportCreatedAt: string;
  readonly lastTransitionAt: string;
  readonly sortTs: string;
}

export interface AdminSafetyCaseDetailRow extends AdminSafetyCaseListRow {
  readonly safetyReportId: string;
  readonly targetId: string;
  readonly reporterUserId: string;
  readonly contentVersion: string;
  readonly detail: string | null;
  readonly contextSnapshot: Record<string, unknown>;
  readonly resolutionReason: string | null;
  readonly linkedMeasureId: string | null;
  readonly linkedMeasureNumber: string | null;
  readonly linkedMeasuresCount: number;
  readonly closedAt: string | null;
  readonly liveUserExists: boolean;
  readonly liveUsername: string | null;
  readonly liveLeagueName: string | null;
  readonly liveAvatarKey: string | null;
  readonly liveTournamentExists: boolean;
  readonly liveTournamentName: string | null;
  readonly liveTournamentDescription: string | null;
  readonly liveTournamentStatus: string | null;
  readonly liveEvidenceExists: boolean;
  readonly liveEvidenceDeletedAt: string | null;
}

export interface AdminSafetyCaseLockRow {
  readonly id: string;
  readonly case_number: string;
  readonly status: AdminSafetyCaseStatus;
  readonly version: number;
  readonly reopened_count: number;
  readonly reported_user_id: string | null;
  readonly tournament_id: string | null;
}

export interface AdminSafetyCaseHistoryRow {
  readonly id: string;
  readonly eventType: 'created' | 'review_started' | 'closed' | 'reopened';
  readonly fromStatus: AdminSafetyCaseStatus | null;
  readonly toStatus: AdminSafetyCaseStatus;
  readonly versionAfter: number;
  readonly resolutionOutcome: AdminSafetyCaseOutcome | null;
  readonly reason: string | null;
  readonly linkedMeasureId: string | null;
  readonly linkedMeasureNumber: string | null;
  readonly actorType: 'owner' | 'system';
  readonly createdAt: string;
}

export interface AdminCaseListFilter {
  readonly caseNumber?: number | null;
  readonly impossibleSearch?: boolean;
  readonly status: 'all' | 'open' | 'received' | 'in_review' | 'closed';
  readonly category?: ProjectSafetyReportInput['category'];
  readonly targetType?: ProjectSafetyReportInput['targetType'];
  readonly reportedUserId?: string;
  readonly tournamentId?: string;
  readonly from?: Date;
  readonly to?: Date;
  readonly sortBy: 'createdAt' | 'lastTransitionAt';
  readonly sortDir: 'asc' | 'desc';
  readonly limit: number;
  readonly page?: number;
  readonly afterCursor?: { readonly ts: string; readonly id: string };
}

export class AdminCasesRepository {
  constructor(
    private readonly pool: Pool,
    private readonly notifications: AdminNotificationsRepository,
  ) {}

  async projectReportInTx(
    client: PoolClient,
    report: ProjectSafetyReportInput,
    source: 'live' | 'reconciled' | 'legacy_backfill',
  ): Promise<{ caseId: string | null; inserted: boolean }> {
    const insertedCase = await client.query<{ id: string }>(
      `INSERT INTO fcmatch.admin_safety_cases (
         safety_report_id,
         projection_source,
         target_type,
         category,
         reported_user_id,
         tournament_id,
         match_id,
         report_created_at,
         status,
         version,
         last_transition_at
       ) VALUES ($1::uuid, $2, $3, $4, $5::uuid, $6::uuid, $7::uuid, $8::timestamptz, 'received', 1, $8::timestamptz)
       ON CONFLICT (safety_report_id) DO NOTHING
       RETURNING id`,
      [
        report.id,
        source,
        report.targetType,
        report.category,
        report.reportedUserId,
        report.tournamentId,
        report.matchId,
        report.createdAt,
      ],
    );

    const caseId = insertedCase.rows[0]?.id ?? null;
    if (!caseId) {
      return { caseId: null, inserted: false };
    }

    await client.query(
      `INSERT INTO fcmatch.admin_safety_case_events (
         case_id,
         event_type,
         from_status,
         to_status,
         version_after,
         actor_type,
         actor_admin_id,
         correlation_id,
         created_at
       ) VALUES ($1::uuid, 'created', NULL, 'received', 1, 'system', NULL, $2::uuid, $3::timestamptz)
       ON CONFLICT (case_id, version_after) DO NOTHING`,
      [caseId, randomUUID(), report.createdAt],
    );

    // Denuncias históricas (legacy_backfill) nunca emiten avisos retroactivos.
    if (source !== 'legacy_backfill') {
      const notif: EmitAdminNotificationInput = {
        type: 'safety_report_received',
        eventKey: `safety_report:${report.id.toLowerCase()}`,
        target: { kind: 'safety_case', id: caseId },
      };
      await this.notifications.emitToActiveOwner(client, notif);
    }

    return { caseId, inserted: true };
  }

  /**
   * Reconcilia denuncias faltantes respecto a `admin_projection_state.legacy_cutoff_at`:
   * las anteriores al corte se proyectan como `legacy_backfill` sin alerta retroactiva y
   * las posteriores como `reconciled` con notificación deduplicada.
   */
  async reconcileMissingCases(batchSize = 100): Promise<number> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const missing = await client.query<{
        id: string;
        target_type: ProjectSafetyReportInput['targetType'];
        category: ProjectSafetyReportInput['category'];
        reported_user_id: string | null;
        tournament_id: string | null;
        match_id: string | null;
        created_at: string;
        is_legacy: boolean;
      }>(
        `SELECT
           sr.id,
           sr.target_type,
           sr.category,
           sr.reported_user_id,
           sr.tournament_id,
           sr.match_id,
           to_char(sr.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
           COALESCE(sr.created_at < ps.legacy_cutoff_at, false) AS is_legacy
         FROM fcmatch.safety_reports sr
         LEFT JOIN fcmatch.admin_safety_cases ac ON ac.safety_report_id = sr.id
         LEFT JOIN fcmatch.admin_projection_state ps ON ps.singleton_key = 1
         WHERE ac.id IS NULL
         ORDER BY sr.created_at ASC, sr.id ASC
         LIMIT $1
         FOR UPDATE OF sr SKIP LOCKED`,
        [batchSize],
      );

      let reconciled = 0;
      let legacyAdded = 0;
      for (const row of missing.rows) {
        const source = row.is_legacy ? 'legacy_backfill' : 'reconciled';
        const res = await this.projectReportInTx(
          client,
          {
            id: row.id,
            targetType: row.target_type,
            category: row.category,
            reportedUserId: row.reported_user_id,
            tournamentId: row.tournament_id,
            matchId: row.match_id,
            createdAt: row.created_at,
          },
          source,
        );
        if (res.inserted) {
          if (row.is_legacy) legacyAdded += 1;
          else reconciled += 1;
        }
      }

      if (reconciled > 0 || legacyAdded > 0) {
        await client.query(
          `UPDATE fcmatch.admin_projection_state
           SET last_reconciled_at = CASE WHEN $1 > 0 THEN clock_timestamp() ELSE last_reconciled_at END,
               last_reconciled_count = last_reconciled_count + $1,
               legacy_backfilled_count = legacy_backfilled_count + $2,
               updated_at = clock_timestamp()
           WHERE singleton_key = 1`,
          [reconciled, legacyAdded],
        );
      }

      await client.query('COMMIT');
      return reconciled + legacyAdded;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async listCases(
    client: PoolClient,
    filter: AdminCaseListFilter,
  ): Promise<{ rows: AdminSafetyCaseListRow[]; total: number | null }> {
    if (filter.impossibleSearch) {
      return { rows: [], total: filter.afterCursor ? null : 0 };
    }

    const basePredicates: string[] = [];
    const baseValues: unknown[] = [];

    if (filter.caseNumber !== undefined && filter.caseNumber !== null) {
      baseValues.push(filter.caseNumber);
      basePredicates.push(`ac.case_number = $${baseValues.length}::bigint`);
    }
    if (filter.status === 'open') {
      basePredicates.push(`ac.status IN ('received', 'in_review')`);
    } else if (filter.status !== 'all') {
      baseValues.push(filter.status);
      basePredicates.push(`ac.status = $${baseValues.length}`);
    }
    if (filter.category) {
      baseValues.push(filter.category);
      basePredicates.push(`ac.category = $${baseValues.length}`);
    }
    if (filter.targetType) {
      baseValues.push(filter.targetType);
      basePredicates.push(`ac.target_type = $${baseValues.length}`);
    }
    if (filter.reportedUserId) {
      baseValues.push(filter.reportedUserId);
      basePredicates.push(`ac.reported_user_id = $${baseValues.length}::uuid`);
    }
    if (filter.tournamentId) {
      baseValues.push(filter.tournamentId);
      basePredicates.push(`ac.tournament_id = $${baseValues.length}::uuid`);
    }
    if (filter.from) {
      baseValues.push(filter.from.toISOString());
      basePredicates.push(
        `ac.report_created_at >= $${baseValues.length}::timestamptz`,
      );
    }
    if (filter.to) {
      baseValues.push(filter.to.toISOString());
      basePredicates.push(
        `ac.report_created_at < $${baseValues.length}::timestamptz`,
      );
    }

    const sortCol =
      filter.sortBy === 'lastTransitionAt'
        ? 'ac.last_transition_at'
        : 'ac.report_created_at';
    const dir = filter.sortDir === 'asc' ? 'ASC' : 'DESC';
    const cmp = filter.sortDir === 'asc' ? '>' : '<';

    const baseWhere =
      basePredicates.length > 0 ? `WHERE ${basePredicates.join(' AND ')}` : '';

    let total: number | null = null;
    if (!filter.afterCursor) {
      const countRes = await client.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM fcmatch.admin_safety_cases ac ${baseWhere}`,
        baseValues,
      );
      total = Number(countRes.rows[0]!.count);
    }

    const queryPredicates = [...basePredicates];
    const queryValues = [...baseValues];

    if (filter.afterCursor) {
      queryValues.push(filter.afterCursor.ts, filter.afterCursor.id);
      const tsIdx = queryValues.length - 1;
      const idIdx = queryValues.length;
      queryPredicates.push(
        `(${sortCol}, ac.id) ${cmp} ($${tsIdx}::timestamptz, $${idIdx}::uuid)`,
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
      const page = filter.page ?? 1;
      const offset = (page - 1) * filter.limit;
      queryValues.push(filter.limit + 1, offset);
      paginationClause = `LIMIT $${queryValues.length - 1} OFFSET $${queryValues.length}`;
    }

    const rowsRes = await client.query<AdminSafetyCaseListRow>(
      `SELECT
         ac.id,
         ac.case_number::text AS "caseNumber",
         ac.status,
         ac.version,
         ac.projection_source AS "projectionSource",
         ac.target_type AS "targetType",
         ac.category,
         ac.reported_user_id AS "reportedUserId",
         u.public_id AS "reportedUserPublicId",
         u.public_number::text AS "reportedUserPublicNumber",
         u.username AS "reportedUserUsername",
         u.avatar_key AS "reportedUserAvatarKey",
         ac.tournament_id AS "tournamentId",
         t.name AS "tournamentName",
         ac.match_id AS "matchId",
         ac.resolution_outcome AS "resolutionOutcome",
         ac.reopened_count AS "reopenedCount",
         to_char(ac.report_created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "reportCreatedAt",
         to_char(ac.last_transition_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "lastTransitionAt",
         to_char(${sortCol} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "sortTs"
       FROM fcmatch.admin_safety_cases ac
       LEFT JOIN fcmatch.users u ON u.id = ac.reported_user_id
       LEFT JOIN fcmatch.tournaments t ON t.id = ac.tournament_id
       ${whereClause}
       ORDER BY ${sortCol} ${dir}, ac.id ${dir}
       ${paginationClause}`,
      queryValues,
    );

    return { rows: rowsRes.rows, total };
  }

  async findDetail(
    client: PoolClient,
    caseId: string,
  ): Promise<AdminSafetyCaseDetailRow | undefined> {
    const res = await client.query<AdminSafetyCaseDetailRow>(
      `SELECT
         ac.id,
         ac.safety_report_id AS "safetyReportId",
         ac.case_number::text AS "caseNumber",
         ac.status,
         ac.version,
         ac.projection_source AS "projectionSource",
         ac.target_type AS "targetType",
         sr.target_id AS "targetId",
         ac.category,
         sr.reporter_user_id AS "reporterUserId",
         sr.content_version AS "contentVersion",
         sr.detail,
         sr.context_snapshot AS "contextSnapshot",
         ac.reported_user_id AS "reportedUserId",
         u.public_id AS "reportedUserPublicId",
         u.public_number::text AS "reportedUserPublicNumber",
         u.username AS "reportedUserUsername",
         u.avatar_key AS "reportedUserAvatarKey",
         ac.tournament_id AS "tournamentId",
         t.name AS "tournamentName",
         ac.match_id AS "matchId",
         ac.resolution_outcome AS "resolutionOutcome",
         ac.resolution_reason AS "resolutionReason",
         ac.linked_measure_id AS "linkedMeasureId",
         lm.measure_number::text AS "linkedMeasureNumber",
         (SELECT count(*)::int FROM fcmatch.admin_safety_case_measures scm
          WHERE scm.case_id = ac.id) AS "linkedMeasuresCount",
         to_char(ac.closed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "closedAt",
         ac.reopened_count AS "reopenedCount",
         to_char(ac.report_created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "reportCreatedAt",
         to_char(ac.last_transition_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "lastTransitionAt",
         to_char(ac.report_created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "sortTs",
         (u.id IS NOT NULL) AS "liveUserExists",
         u.username AS "liveUsername",
         u.league_name AS "liveLeagueName",
         u.avatar_key AS "liveAvatarKey",
         (t.id IS NOT NULL) AS "liveTournamentExists",
         t.name AS "liveTournamentName",
         t.description AS "liveTournamentDescription",
         t.status AS "liveTournamentStatus",
         (ef.id IS NOT NULL) AS "liveEvidenceExists",
         to_char(ef.deleted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "liveEvidenceDeletedAt"
       FROM fcmatch.admin_safety_cases ac
       JOIN fcmatch.safety_reports sr ON sr.id = ac.safety_report_id
       LEFT JOIN fcmatch.users u ON u.id = ac.reported_user_id
       LEFT JOIN fcmatch.tournaments t ON t.id = ac.tournament_id
       LEFT JOIN fcmatch.evidence_files ef
         ON ac.target_type = 'match_evidence' AND ef.id = sr.target_id
       LEFT JOIN fcmatch.admin_measures lm
         ON lm.id = ac.linked_measure_id
       WHERE ac.id = $1::uuid`,
      [caseId],
    );
    return res.rows[0];
  }

  async lockCase(
    client: PoolClient,
    caseId: string,
  ): Promise<AdminSafetyCaseLockRow | undefined> {
    const res = await client.query<AdminSafetyCaseLockRow>(
      `SELECT id, case_number::text AS case_number, status, version, reopened_count,
              reported_user_id, tournament_id
       FROM fcmatch.admin_safety_cases
       WHERE id = $1::uuid
       FOR UPDATE`,
      [caseId],
    );
    return res.rows[0];
  }

  async exists(client: PoolClient, caseId: string): Promise<boolean> {
    const res = await client.query<{ ok: number }>(
      `SELECT 1 AS ok FROM fcmatch.admin_safety_cases WHERE id = $1::uuid`,
      [caseId],
    );
    return Boolean(res.rows[0]);
  }

  async transitionToInReview(
    client: PoolClient,
    input: {
      caseId: string;
      fromStatus: 'received' | 'closed';
      nextVersion: number;
      nextReopenedCount: number;
      adminId: string;
      reason: string | null;
      correlationId: string;
    },
  ): Promise<void> {
    await client.query(
      `UPDATE fcmatch.admin_safety_cases
       SET status = 'in_review',
           version = $2,
           reopened_count = $3,
           resolution_outcome = NULL,
           resolution_reason = NULL,
           linked_measure_id = NULL,
           closed_at = NULL,
           closed_by_admin_id = NULL,
           last_transition_at = clock_timestamp()
       WHERE id = $1::uuid`,
      [input.caseId, input.nextVersion, input.nextReopenedCount],
    );

    await client.query(
      `INSERT INTO fcmatch.admin_safety_case_events (
         case_id,
         event_type,
         from_status,
         to_status,
         version_after,
         reason,
         actor_type,
         actor_admin_id,
         correlation_id
       ) VALUES ($1::uuid, $2, $3, 'in_review', $4, $5, 'owner', $6::uuid, $7::uuid)`,
      [
        input.caseId,
        input.fromStatus === 'closed' ? 'reopened' : 'review_started',
        input.fromStatus,
        input.nextVersion,
        input.reason,
        input.adminId,
        input.correlationId,
      ],
    );
  }

  async transitionToClosed(
    client: PoolClient,
    input: {
      caseId: string;
      nextVersion: number;
      outcome: 'no_action' | 'insufficient_evidence' | 'measure_applied';
      reason: string;
      linkedMeasureId: string | null;
      adminId: string;
      correlationId: string;
    },
  ): Promise<void> {
    await client.query(
      `UPDATE fcmatch.admin_safety_cases
       SET status = 'closed',
           version = $2,
           resolution_outcome = $3,
           resolution_reason = $4,
           linked_measure_id = $5::uuid,
           closed_at = clock_timestamp(),
           closed_by_admin_id = $6::uuid,
           last_transition_at = clock_timestamp()
       WHERE id = $1::uuid`,
      [
        input.caseId,
        input.nextVersion,
        input.outcome,
        input.reason,
        input.linkedMeasureId,
        input.adminId,
      ],
    );

    await client.query(
      `INSERT INTO fcmatch.admin_safety_case_events (
         case_id,
         event_type,
         from_status,
         to_status,
         version_after,
         resolution_outcome,
         reason,
         linked_measure_id,
         actor_type,
         actor_admin_id,
         correlation_id
       ) VALUES ($1::uuid, 'closed', 'in_review', 'closed', $2, $3, $4, $5::uuid, 'owner', $6::uuid, $7::uuid)`,
      [
        input.caseId,
        input.nextVersion,
        input.outcome,
        input.reason,
        input.linkedMeasureId,
        input.adminId,
        input.correlationId,
      ],
    );
  }

  async listHistory(
    client: PoolClient,
    caseId: string,
    query: {
      limit: number;
      after?: { readonly createdAt: string; readonly id: string };
    },
  ): Promise<AdminSafetyCaseHistoryRow[]> {
    const predicates = ['e.case_id = $1::uuid'];
    const values: unknown[] = [caseId];
    if (query.after) {
      values.push(query.after.createdAt, query.after.id);
      predicates.push(
        `(e.created_at, e.id) < ($${values.length - 1}::timestamptz, $${values.length}::uuid)`,
      );
    }
    values.push(query.limit + 1);
    const res = await client.query<AdminSafetyCaseHistoryRow>(
      `SELECT
         e.id,
         e.event_type AS "eventType",
         e.from_status AS "fromStatus",
         e.to_status AS "toStatus",
         e.version_after AS "versionAfter",
         e.resolution_outcome AS "resolutionOutcome",
         e.reason,
         e.linked_measure_id AS "linkedMeasureId",
         m.measure_number::text AS "linkedMeasureNumber",
         e.actor_type AS "actorType",
         to_char(e.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt"
       FROM fcmatch.admin_safety_case_events e
       LEFT JOIN fcmatch.admin_measures m ON m.id = e.linked_measure_id
       WHERE ${predicates.join(' AND ')}
       ORDER BY e.created_at DESC, e.id DESC
       LIMIT $${values.length}`,
      values,
    );
    return res.rows;
  }
}
