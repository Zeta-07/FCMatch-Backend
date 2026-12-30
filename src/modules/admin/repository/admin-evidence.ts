import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type {
  DeleteClaim,
  DeletionCoordinator,
} from '../../../shared/types/deletion-coordinator.js';

export type RetainedEvidenceStatus =
  'pending' | 'available' | 'not_retained' | 'purge_pending' | 'purged';
export type EffectiveEvidenceState = RetainedEvidenceStatus | 'unavailable';
export type RetainedEvidenceReason =
  | 'capture_disabled'
  | 'copy_failed'
  | 'source_missing'
  | 'source_changed'
  | 'source_unverifiable'
  | 'identity_unverifiable'
  | 'retention_expired'
  | 'copy_missing_outside'
  | 'restored_backup'
  | 'legacy_no_copy';

export interface RetainedEvidenceRow {
  readonly id: string;
  readonly caseId: string;
  readonly kind: 'avatar' | 'match_evidence';
  readonly sourceId: string;
  readonly sourceVersion: string;
  readonly sourceStore: string;
  readonly sourceKey: string | null;
  readonly status: RetainedEvidenceStatus;
  readonly reason: RetainedEvidenceReason | null;
  readonly contentType: string | null;
  readonly sizeBytes: number | null;
  readonly configVersion: string;
  readonly ttlSeconds: number;
  readonly activeAttemptId: string | null;
  readonly expiresAt: Date;
  readonly createdAt: Date;
  readonly availableAt: Date | null;
  readonly purgeRequestedAt: Date | null;
  readonly purgedAt: Date | null;
}

export interface RetainedEvidenceListRow {
  readonly id: string;
  readonly kind: 'avatar' | 'match_evidence';
  readonly effectiveState: EffectiveEvidenceState;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly contentType: string | null;
  readonly sizeBytes: number | null;
  readonly activeAttemptId: string | null;
  readonly sortTs: string;
}

export interface EvidenceAccessRow {
  readonly evidenceId: string;
  readonly caseId: string;
  readonly kind: 'avatar' | 'match_evidence';
  readonly effectiveState: EffectiveEvidenceState;
  readonly status: RetainedEvidenceStatus;
  readonly expiresAt: Date;
  readonly createdAt: Date;
  readonly activeAttemptId: string | null;
  readonly attemptObjectKey: string | null;
  readonly attemptStore: string | null;
  readonly attemptReconcileState: string | null;
  readonly attemptSendState: string | null;
  readonly attemptDeletionState: string | null;
  readonly contentType: string | null;
  readonly sizeBytes: number | null;
}

export interface EvidenceStorageAttemptRow {
  readonly id: string;
  readonly evidenceId: string;
  readonly generation: number;
  readonly store: string;
  readonly objectKey: string;
  readonly reservedAt: Date;
  readonly sendState: 'reserved' | 'sending' | 'sent' | 'ambiguous' | 'failed';
  readonly reconcileState:
    'pending' | 'verified' | 'missing' | 'deleted' | 'uncertain';
  readonly deletionState: 'not_required' | 'pending' | 'fenced';
  readonly sourceSha256: string | null;
  readonly contentType: string | null;
  readonly sizeBytes: number | null;
  readonly verifiedAt: Date | null;
  readonly deletedAt: Date | null;
}

export interface EvidenceJobRow {
  readonly id: string;
  readonly operation: 'copy' | 'purge';
  readonly evidenceId: string;
  readonly targetKey: string;
  readonly status: 'queued' | 'retry' | 'running' | 'succeeded' | 'dead';
  readonly attemptId: string | null;
  readonly generation: number;
  readonly attempts: number;
  readonly leaseUntil: Date | null;
  readonly nextAttemptAt: Date;
  readonly lastError: string | null;
}

const EVIDENCE_COLUMNS = `
  e.id,
  e.case_id AS "caseId",
  e.kind,
  e.source_id AS "sourceId",
  e.source_version AS "sourceVersion",
  e.source_store AS "sourceStore",
  e.source_key AS "sourceKey",
  e.status,
  e.reason,
  e.content_type AS "contentType",
  e.size_bytes::integer AS "sizeBytes",
  e.retention_config_version AS "configVersion",
  e.retention_ttl_seconds AS "ttlSeconds",
  e.active_attempt_id AS "activeAttemptId",
  e.expires_at AS "expiresAt",
  e.created_at AS "createdAt",
  e.available_at AS "availableAt",
  e.purge_requested_at AS "purgeRequestedAt",
  e.purged_at AS "purgedAt"
`;

const ATTEMPT_COLUMNS = `
  a.id,
  a.evidence_id AS "evidenceId",
  a.generation,
  a.store,
  a.object_key AS "objectKey",
  a.reserved_at AS "reservedAt",
  a.send_state AS "sendState",
  a.reconcile_state AS "reconcileState",
  a.deletion_state AS "deletionState",
  a.source_sha256 AS "sourceSha256",
  a.content_type AS "contentType",
  a.size_bytes::integer AS "sizeBytes",
  a.verified_at AS "verifiedAt",
  a.deleted_at AS "deletedAt"
`;

const JOB_COLUMNS = `
  j.id,
  j.operation,
  j.evidence_id AS "evidenceId",
  j.target_key AS "targetKey",
  j.status,
  j.attempt_id AS "attemptId",
  j.generation,
  j.attempts,
  j.lease_until AS "leaseUntil",
  j.next_attempt_at AS "nextAttemptAt",
  j.last_error AS "lastError"
`;

const EFFECTIVE_STATE_SQL = `
  CASE
    WHEN e.status = 'available' AND e.expires_at <= clock_timestamp() THEN 'purge_pending'
    WHEN e.status = 'available' AND EXISTS (
      SELECT 1 FROM fcmatch.admin_evidence_storage_attempts va
      WHERE va.id = e.active_attempt_id
        AND va.evidence_id = e.id
        AND va.reconcile_state = 'verified'
        AND va.send_state IN ('sent', 'ambiguous')
        AND va.deletion_state <> 'fenced'
        AND va.verified_at IS NOT NULL
    ) THEN 'available'
    WHEN e.status = 'available' THEN 'unavailable'
    WHEN e.status = 'pending' AND e.expires_at <= clock_timestamp() THEN 'purge_pending'
    WHEN e.status = 'pending' THEN 'pending'
    WHEN e.status IN ('not_retained', 'purge_pending', 'purged') THEN e.status
    ELSE 'unavailable'
  END
`;

export interface EvidenceListFilter {
  readonly state: 'all' | EffectiveEvidenceState;
  readonly kind: 'all' | 'avatar' | 'match_evidence';
  readonly sortDir: 'asc' | 'desc';
  readonly limit: number;
  readonly page?: number;
  readonly afterCursor?: { readonly ts: string; readonly id: string };
}

export interface CaptureIntentInput {
  readonly caseId: string;
  readonly kind: 'avatar' | 'match_evidence';
  readonly sourceId: string;
  readonly sourceVersion: string;
  readonly sourceKey: string;
  readonly contentType: string | null;
  readonly sizeBytes: number | null;
  readonly configVersion: string;
  readonly ttlSeconds: number;
}

export class AdminEvidenceRepository implements DeletionCoordinator {
  constructor(private readonly pool: Pool) {}

  async transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async captureInTx(
    client: PoolClient,
    input: CaptureIntentInput,
  ): Promise<{ id: string | null; inserted: boolean }> {
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO fcmatch.admin_retained_evidences (
         case_id,
         kind,
         source_id,
         source_version,
         source_store,
         source_key,
         status,
         content_type,
         size_bytes,
         retention_config_version,
         retention_ttl_seconds,
         expires_at
       ) VALUES (
         $1::uuid, $2, $3, $4, 'primary', $5, 'pending', $6, $7::bigint, $8, $9::integer,
         now() + ($9::integer * interval '1 second')
       )
       ON CONFLICT (case_id) DO NOTHING
       RETURNING id`,
      [
        input.caseId,
        input.kind,
        input.sourceId,
        input.sourceVersion,
        input.sourceKey,
        input.contentType,
        input.sizeBytes,
        input.configVersion,
        input.ttlSeconds,
      ],
    );
    const id = inserted.rows[0]?.id ?? null;
    if (!id) return { id: null, inserted: false };
    await client.query(
      `INSERT INTO fcmatch.admin_evidence_jobs (
         operation, evidence_id, target_key, status, next_attempt_at
       ) VALUES ('copy', $1::uuid, 'evidence', 'queued', now())
       ON CONFLICT (operation, evidence_id, target_key) DO NOTHING`,
      [id],
    );
    return { id, inserted: true };
  }

  async captureNotRetainedInTx(
    client: PoolClient,
    input: Omit<CaptureIntentInput, 'sourceKey'> & {
      readonly reason: RetainedEvidenceReason;
    },
  ): Promise<{ id: string | null; inserted: boolean }> {
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO fcmatch.admin_retained_evidences (
         case_id,
         kind,
         source_id,
         source_version,
         source_store,
         source_key,
         status,
         reason,
         content_type,
         size_bytes,
         retention_config_version,
         retention_ttl_seconds,
         expires_at
       ) VALUES (
         $1::uuid, $2, $3, $4, 'primary', NULL, 'not_retained', $5, $6, $7::bigint, $8, $9::integer,
         now() + ($9::integer * interval '1 second')
       )
       ON CONFLICT (case_id) DO NOTHING
       RETURNING id`,
      [
        input.caseId,
        input.kind,
        input.sourceId,
        input.sourceVersion,
        input.reason,
        input.contentType,
        input.sizeBytes,
        input.configVersion,
        input.ttlSeconds,
      ],
    );
    return {
      id: inserted.rows[0]?.id ?? null,
      inserted: Boolean(inserted.rows[0]),
    };
  }

  async findEvidenceByCaseId(
    client: PoolClient,
    caseId: string,
  ): Promise<RetainedEvidenceRow | undefined> {
    const res = await client.query<RetainedEvidenceRow>(
      `SELECT ${EVIDENCE_COLUMNS}
       FROM fcmatch.admin_retained_evidences e
       WHERE e.case_id = $1::uuid`,
      [caseId],
    );
    return res.rows[0];
  }

  async findSummaryByCaseId(
    client: PoolClient,
    caseId: string,
  ): Promise<{ state: EffectiveEvidenceState } | undefined> {
    const res = await client.query<{ state: EffectiveEvidenceState }>(
      `SELECT ${EFFECTIVE_STATE_SQL} AS state
       FROM fcmatch.admin_retained_evidences e
       WHERE e.case_id = $1::uuid`,
      [caseId],
    );
    return res.rows[0];
  }

  async caseExists(client: PoolClient, caseId: string): Promise<boolean> {
    const res = await client.query(
      'SELECT 1 FROM fcmatch.admin_safety_cases WHERE id = $1::uuid',
      [caseId],
    );
    return res.rowCount === 1;
  }

  async findEvidenceById(
    client: PoolClient,
    evidenceId: string,
  ): Promise<RetainedEvidenceRow | undefined> {
    const res = await client.query<RetainedEvidenceRow>(
      `SELECT ${EVIDENCE_COLUMNS}
       FROM fcmatch.admin_retained_evidences e
       WHERE e.id = $1::uuid`,
      [evidenceId],
    );
    return res.rows[0];
  }

  async lockEvidence(
    client: PoolClient,
    evidenceId: string,
  ): Promise<RetainedEvidenceRow | undefined> {
    const res = await client.query<RetainedEvidenceRow>(
      `SELECT ${EVIDENCE_COLUMNS}
       FROM fcmatch.admin_retained_evidences e
       WHERE e.id = $1::uuid
       FOR UPDATE OF e`,
      [evidenceId],
    );
    return res.rows[0];
  }

  async listForCase(
    client: PoolClient,
    caseId: string,
    filter: EvidenceListFilter,
  ): Promise<{ rows: RetainedEvidenceListRow[]; total: number | null }> {
    const predicates = ['i.case_id = $1::uuid'];
    const values: unknown[] = [caseId];
    if (filter.state !== 'all') {
      values.push(filter.state);
      predicates.push(`i.effective_state = $${values.length}`);
    }
    if (filter.kind !== 'all') {
      values.push(filter.kind);
      predicates.push(`i.kind = $${values.length}`);
    }
    let total: number | null = null;
    if (!filter.afterCursor) {
      const countRes = await client.query<{ count: string }>(
        `WITH items AS (
           SELECT e.*, ${EFFECTIVE_STATE_SQL} AS effective_state
           FROM fcmatch.admin_retained_evidences e
           WHERE e.case_id = $1::uuid
         )
         SELECT count(*)::text AS count FROM items i WHERE ${predicates.join(' AND ')}`,
        [...values],
      );
      total = Number(countRes.rows[0]!.count);
    }
    const queryPredicates = [...predicates];
    const queryValues = [...values];
    const direction = filter.sortDir === 'asc' ? 'ASC' : 'DESC';
    const compare = filter.sortDir === 'asc' ? '>' : '<';
    if (filter.afterCursor) {
      queryValues.push(filter.afterCursor.ts, filter.afterCursor.id);
      const tsIdx = queryValues.length - 1;
      const idIdx = queryValues.length;
      queryPredicates.push(
        `(i.created_at, i.id) ${compare} ($${tsIdx}::timestamptz, $${idIdx}::uuid)`,
      );
    }
    let pagination: string;
    if (filter.afterCursor) {
      queryValues.push(filter.limit + 1);
      pagination = `LIMIT $${queryValues.length}`;
    } else {
      const page = filter.page ?? 1;
      const offset = (page - 1) * filter.limit;
      queryValues.push(filter.limit + 1, offset);
      pagination = `LIMIT $${queryValues.length - 1} OFFSET $${queryValues.length}`;
    }
    const rows = await client.query<RetainedEvidenceListRow>(
      `WITH items AS (
         SELECT e.*, ${EFFECTIVE_STATE_SQL} AS effective_state
         FROM fcmatch.admin_retained_evidences e
         WHERE e.case_id = $1::uuid
       )
       SELECT
         i.id,
         i.kind,
         i.effective_state AS "effectiveState",
         to_char(i.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt",
         to_char(i.expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "expiresAt",
         i.content_type AS "contentType",
         i.size_bytes::integer AS "sizeBytes",
         i.active_attempt_id AS "activeAttemptId",
         to_char(i.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "sortTs"
       FROM items i
       WHERE ${queryPredicates.join(' AND ')}
       ORDER BY i.created_at ${direction}, i.id ${direction}
       ${pagination}`,
      queryValues,
    );
    return { rows: rows.rows, total };
  }

  async isAccessRowFreshInTx(
    client: PoolClient,
    caseId: string,
    evidenceId: string,
  ): Promise<boolean> {
    const fresh = await client.query<{ ok: boolean }>(
      `SELECT (
         e.status = 'available'
         AND e.expires_at > clock_timestamp()
         AND e.case_id = $2::uuid
         AND a.reconcile_state = 'verified'
         AND a.send_state IN ('sent', 'ambiguous')
         AND a.deletion_state <> 'fenced'
         AND a.verified_at IS NOT NULL
       ) AS ok
       FROM fcmatch.admin_retained_evidences e
       LEFT JOIN fcmatch.admin_evidence_storage_attempts a
         ON a.id = e.active_attempt_id AND a.evidence_id = e.id
       WHERE e.id = $1::uuid`,
      [evidenceId, caseId],
    );
    return Boolean(fresh.rows[0]?.ok);
  }

  async hasRemainingValidityInTx(
    client: PoolClient,
    expiresAtIso: string,
  ): Promise<boolean> {
    const res = await client.query<{ ok: boolean }>(
      `SELECT ($1::timestamptz > clock_timestamp()) AS ok`,
      [expiresAtIso],
    );
    return Boolean(res.rows[0]?.ok);
  }

  async isTimestampExpiredInTx(
    client: PoolClient,
    timestampIso: string,
  ): Promise<boolean> {
    const res = await client.query<{ expired: boolean }>(
      `SELECT ($1::timestamptz <= clock_timestamp()) AS expired`,
      [timestampIso],
    );
    return Boolean(res.rows[0]?.expired);
  }

  async findAccessRow(
    client: PoolClient,
    caseId: string,
    evidenceId: string,
    forShare = false,
  ): Promise<EvidenceAccessRow | undefined> {
    const res = await client.query<EvidenceAccessRow>(
      `SELECT
         e.id AS "evidenceId",
         e.case_id AS "caseId",
         e.kind,
         ${EFFECTIVE_STATE_SQL} AS "effectiveState",
         e.status,
         e.expires_at AS "expiresAt",
         e.created_at AS "createdAt",
         e.active_attempt_id AS "activeAttemptId",
         a.object_key AS "attemptObjectKey",
         a.store AS "attemptStore",
         a.reconcile_state AS "attemptReconcileState",
         a.send_state AS "attemptSendState",
         a.deletion_state AS "attemptDeletionState",
         COALESCE(a.content_type, e.content_type) AS "contentType",
         COALESCE(a.size_bytes::integer, e.size_bytes::integer) AS "sizeBytes"
       FROM fcmatch.admin_retained_evidences e
       LEFT JOIN fcmatch.admin_evidence_storage_attempts a
         ON a.id = e.active_attempt_id AND a.evidence_id = e.id
       WHERE e.case_id = $1::uuid AND e.id = $2::uuid
       ${forShare ? 'FOR SHARE OF e' : ''}`,
      [caseId, evidenceId],
    );
    return res.rows[0];
  }

  async expireDue(client: PoolClient, batchSize: number): Promise<number> {
    const res = await client.query<{ count: string }>(
      `WITH due AS (
         SELECT e.id
         FROM fcmatch.admin_retained_evidences e
         WHERE e.status IN ('pending', 'available')
           AND e.expires_at <= clock_timestamp()
         ORDER BY e.expires_at, e.id
         LIMIT $1
         FOR UPDATE SKIP LOCKED
       ),
       updated AS (
         UPDATE fcmatch.admin_retained_evidences e
         SET status = 'purge_pending',
             reason = 'retention_expired',
             active_attempt_id = NULL,
             purge_requested_at = clock_timestamp()
         FROM due
         WHERE e.id = due.id
         RETURNING e.id
       ),
       jobs AS (
         INSERT INTO fcmatch.admin_evidence_jobs (
           operation, evidence_id, target_key, status, next_attempt_at
         )
         SELECT 'purge', id, 'purge', 'queued', now() FROM updated
         ON CONFLICT (operation, evidence_id, target_key) DO NOTHING
         RETURNING 1
       )
       SELECT count(*)::text AS count FROM updated`,
      [batchSize],
    );
    return Number(res.rows[0]?.count ?? 0);
  }

  async claimDueJobs(
    operation: 'copy' | 'purge',
    batchSize: number,
    leaseSeconds: number,
  ): Promise<EvidenceJobRow[]> {
    return this.transaction(async (client) => {
      const res = await client.query<EvidenceJobRow>(
        `WITH candidates AS (
           SELECT j.id
           FROM fcmatch.admin_evidence_jobs j
           WHERE j.operation = $3
             AND (
               (j.status IN ('queued', 'retry') AND j.next_attempt_at <= clock_timestamp())
               OR (j.status = 'running' AND j.lease_until <= clock_timestamp())
             )
           ORDER BY j.next_attempt_at, j.id
           LIMIT $1
           FOR UPDATE SKIP LOCKED
         )
         UPDATE fcmatch.admin_evidence_jobs j
         SET status = 'running',
             generation = j.generation + 1,
             lease_until = clock_timestamp() + make_interval(secs => $2),
             updated_at = clock_timestamp()
         FROM candidates c
         WHERE j.id = c.id
         RETURNING ${JOB_COLUMNS}`,
        [batchSize, leaseSeconds, operation],
      );
      return res.rows;
    });
  }

  async getJob(
    client: PoolClient,
    jobId: string,
  ): Promise<EvidenceJobRow | undefined> {
    const res = await client.query<EvidenceJobRow>(
      `SELECT ${JOB_COLUMNS} FROM fcmatch.admin_evidence_jobs j WHERE j.id = $1::uuid`,
      [jobId],
    );
    return res.rows[0];
  }

  async lockJob(
    client: PoolClient,
    jobId: string,
  ): Promise<EvidenceJobRow | undefined> {
    const res = await client.query<EvidenceJobRow>(
      `SELECT ${JOB_COLUMNS} FROM fcmatch.admin_evidence_jobs j WHERE j.id = $1::uuid FOR UPDATE OF j`,
      [jobId],
    );
    return res.rows[0];
  }

  async renewJobLease(
    client: PoolClient,
    jobId: string,
    generation: number,
    leaseSeconds: number,
  ): Promise<boolean> {
    const res = await client.query(
      `UPDATE fcmatch.admin_evidence_jobs
       SET lease_until = clock_timestamp() + make_interval(secs => $3)
       WHERE id = $1::uuid AND generation = $2 AND status = 'running'
         AND lease_until > clock_timestamp()`,
      [jobId, generation, leaseSeconds],
    );
    return res.rowCount === 1;
  }

  async succeedJobInTx(
    client: PoolClient,
    jobId: string,
    generation: number,
  ): Promise<boolean> {
    const res = await client.query(
      `UPDATE fcmatch.admin_evidence_jobs
       SET status = 'succeeded', lease_until = NULL, last_error = NULL
       WHERE id = $1::uuid AND generation = $2 AND status = 'running'
         AND lease_until > clock_timestamp()`,
      [jobId, generation],
    );
    return res.rowCount === 1;
  }

  async finishJobInTx(
    client: PoolClient,
    input: {
      readonly jobId: string;
      readonly generation: number;
      readonly status: 'retry' | 'dead' | 'succeeded';
      readonly nextAttemptAtSeconds?: number;
      readonly attempts?: number;
      readonly lastError?: string | null;
      readonly requireActiveLease?: boolean;
    },
  ): Promise<boolean> {
    const res = await client.query(
      `UPDATE fcmatch.admin_evidence_jobs
       SET status = $3,
           lease_until = NULL,
           next_attempt_at = CASE
             WHEN $4::integer IS NOT NULL THEN clock_timestamp() + make_interval(secs => $4)
             ELSE next_attempt_at
           END,
           attempts = COALESCE($5, attempts),
           last_error = $6
       WHERE id = $1::uuid AND generation = $2 AND status = 'running'
         ${input.requireActiveLease ? 'AND lease_until > clock_timestamp()' : ''}`,
      [
        input.jobId,
        input.generation,
        input.status,
        input.nextAttemptAtSeconds ?? null,
        input.attempts ?? null,
        input.lastError ?? null,
      ],
    );
    return res.rowCount === 1;
  }

  async attachAttemptToJobInTx(
    client: PoolClient,
    jobId: string,
    attemptId: string,
  ): Promise<void> {
    await client.query(
      `UPDATE fcmatch.admin_evidence_jobs
       SET attempt_id = $2::uuid, attempts = attempts + 1
       WHERE id = $1::uuid`,
      [jobId, attemptId],
    );
  }

  async createAttemptInTx(
    client: PoolClient,
    input: {
      readonly evidenceId: string;
      readonly generation: number;
      readonly objectKey: string;
    },
  ): Promise<EvidenceStorageAttemptRow> {
    const res = await client.query<EvidenceStorageAttemptRow>(
      `INSERT INTO fcmatch.admin_evidence_storage_attempts (
         evidence_id, generation, store, object_key
       ) VALUES ($1::uuid, $2, 'retention', $3)
       RETURNING ${ATTEMPT_COLUMNS.replaceAll('a.', '')}`,
      [input.evidenceId, input.generation, input.objectKey],
    );
    return res.rows[0]!;
  }

  async listAttempts(
    client: PoolClient,
    evidenceId: string,
  ): Promise<EvidenceStorageAttemptRow[]> {
    const res = await client.query<EvidenceStorageAttemptRow>(
      `SELECT ${ATTEMPT_COLUMNS}
       FROM fcmatch.admin_evidence_storage_attempts a
       WHERE a.evidence_id = $1::uuid
       ORDER BY a.reserved_at ASC, a.id ASC`,
      [evidenceId],
    );
    return res.rows;
  }

  async listAttemptsForEvidences(
    client: PoolClient,
    evidenceIds: readonly string[],
  ): Promise<EvidenceStorageAttemptRow[]> {
    if (evidenceIds.length === 0) return [];
    const res = await client.query<EvidenceStorageAttemptRow>(
      `SELECT ${ATTEMPT_COLUMNS}
       FROM fcmatch.admin_evidence_storage_attempts a
       WHERE a.evidence_id = ANY($1::uuid[])
       ORDER BY a.evidence_id ASC, a.reserved_at ASC, a.id ASC`,
      [[...evidenceIds]],
    );
    return res.rows;
  }

  async reserveAttemptForJob(input: {
    readonly evidenceId: string;
    readonly sourceStore: string;
    readonly sourceKey: string;
    readonly jobId: string;
    readonly generation: number;
    readonly objectKey: string;
  }): Promise<EvidenceStorageAttemptRow | null> {
    return this.transaction(async (client) => {
      // Orden canónico global: evidence -> job.
      const current = await this.lockEvidence(client, input.evidenceId);
      if (!current || current.status !== 'pending') return null;
      const jobRow = await this.lockJob(client, input.jobId);
      if (
        !jobRow ||
        jobRow.status !== 'running' ||
        jobRow.generation !== input.generation
      ) {
        return null;
      }
      const live = await client.query<{
        ok: boolean;
        unclaimed: boolean;
        leased: boolean;
      }>(
        `SELECT
           (e.expires_at > clock_timestamp() AND e.status = 'pending') AS ok,
           NOT EXISTS (
             SELECT 1 FROM fcmatch.admin_storage_delete_claims c
             WHERE c.store = $2 AND c.object_key = $3
           ) AS unclaimed,
           EXISTS (
             SELECT 1 FROM fcmatch.admin_evidence_jobs j
             WHERE j.id = $4::uuid AND j.status = 'running'
               AND j.generation = $5 AND j.lease_until > clock_timestamp()
           ) AS leased
         FROM fcmatch.admin_retained_evidences e
         WHERE e.id = $1::uuid`,
        [
          input.evidenceId,
          input.sourceStore,
          input.sourceKey,
          input.jobId,
          input.generation,
        ],
      );
      const state = live.rows[0];
      if (!state || !state.ok || !state.unclaimed || !state.leased) return null;
      const attempt = await this.createAttemptInTx(client, {
        evidenceId: input.evidenceId,
        generation: input.generation,
        objectKey: input.objectKey,
      });
      await this.attachAttemptToJobInTx(client, input.jobId, attempt.id);
      return attempt;
    });
  }

  async prepareAttemptSend(input: {
    readonly jobId: string;
    readonly generation: number;
    readonly evidenceId: string;
    readonly attemptId: string;
    readonly sourceStore: string;
    readonly sourceKey: string;
    readonly sha256: string;
    readonly contentType: string;
    readonly sizeBytes: number;
    readonly leaseSeconds: number;
  }): Promise<boolean> {
    return this.transaction(async (client) => {
      // Orden canónico global: evidence -> job.
      await this.lockEvidence(client, input.evidenceId);
      await this.lockJob(client, input.jobId);
      const live = await client.query<{
        active: boolean;
        claimed: boolean;
        unexpired: boolean;
        leased: boolean;
      }>(
        `SELECT
           (e.expires_at > clock_timestamp()) AS unexpired,
           EXISTS (
             SELECT 1 FROM fcmatch.admin_storage_delete_claims c
             WHERE c.store = $2 AND c.object_key = $3
           ) AS claimed,
           (e.status = 'pending') AS active,
           EXISTS (
             SELECT 1 FROM fcmatch.admin_evidence_jobs j
             WHERE j.id = $4::uuid AND j.status = 'running'
               AND j.generation = $5 AND j.lease_until > clock_timestamp()
           ) AS leased
         FROM fcmatch.admin_retained_evidences e
         WHERE e.id = $1::uuid`,
        [
          input.evidenceId,
          input.sourceStore,
          input.sourceKey,
          input.jobId,
          input.generation,
        ],
      );
      const state = live.rows[0];
      if (
        !state ||
        !state.active ||
        !state.unexpired ||
        state.claimed ||
        !state.leased
      )
        return false;
      const attemptRes = await client.query(
        `UPDATE fcmatch.admin_evidence_storage_attempts
         SET send_state = 'sending',
             source_sha256 = $2,
             content_type = $3,
             size_bytes = $4,
             last_checked_at = clock_timestamp()
         WHERE id = $1::uuid AND deletion_state <> 'fenced'`,
        [input.attemptId, input.sha256, input.contentType, input.sizeBytes],
      );
      if (attemptRes.rowCount !== 1) return false;
      await client.query(
        `UPDATE fcmatch.admin_evidence_jobs
         SET lease_until = clock_timestamp() + make_interval(secs => $3)
         WHERE id = $1::uuid AND generation = $2 AND status = 'running'`,
        [input.jobId, input.generation, input.leaseSeconds],
      );
      return true;
    });
  }

  async markAttemptSent(client: PoolClient, attemptId: string): Promise<void> {
    await client.query(
      `UPDATE fcmatch.admin_evidence_storage_attempts
       SET send_state = 'sent', last_checked_at = clock_timestamp()
       WHERE id = $1::uuid AND deletion_state <> 'fenced' AND reconcile_state <> 'deleted'`,
      [attemptId],
    );
  }

  async markAttemptVerified(
    client: PoolClient,
    attemptId: string,
    input: {
      readonly sha256: string;
      readonly contentType: string;
      readonly sizeBytes: number;
    },
  ): Promise<void> {
    await client.query(
      `UPDATE fcmatch.admin_evidence_storage_attempts
       SET send_state = CASE WHEN send_state IN ('reserved', 'sending') THEN 'sent' ELSE send_state END,
           reconcile_state = 'verified',
           verified_at = COALESCE(verified_at, clock_timestamp()),
           last_checked_at = clock_timestamp(),
           content_type = $2,
           size_bytes = $3,
           source_sha256 = COALESCE(source_sha256, $4)
       WHERE id = $1::uuid AND deletion_state <> 'fenced'`,
      [attemptId, input.contentType, input.sizeBytes, input.sha256],
    );
  }

  async markAttemptFailed(
    client: PoolClient,
    attemptId: string,
    input: {
      readonly sendState?:
        'reserved' | 'sending' | 'sent' | 'ambiguous' | 'failed';
      readonly reconcileState: 'pending' | 'missing' | 'deleted' | 'uncertain';
    },
  ): Promise<void> {
    await client.query(
      `UPDATE fcmatch.admin_evidence_storage_attempts
       SET send_state = COALESCE($2, send_state),
           reconcile_state = $3,
           verified_at = CASE WHEN $3 = 'verified' THEN verified_at ELSE NULL END,
           last_checked_at = clock_timestamp()
       WHERE id = $1::uuid AND deletion_state <> 'fenced'`,
      [attemptId, input.sendState ?? null, input.reconcileState],
    );
  }

  async markAttemptFenced(
    client: PoolClient,
    attemptId: string,
  ): Promise<void> {
    await client.query(
      `UPDATE fcmatch.admin_evidence_storage_attempts
       SET deletion_state = 'fenced',
           deleted_at = COALESCE(deleted_at, clock_timestamp()),
           last_checked_at = clock_timestamp(),
           reconcile_state = CASE WHEN reconcile_state = 'verified' THEN 'verified' ELSE 'deleted' END,
           verified_at = CASE WHEN reconcile_state = 'verified' THEN verified_at ELSE NULL END
       WHERE id = $1::uuid`,
      [attemptId],
    );
  }

  async publishAvailable(input: {
    readonly evidenceId: string;
    readonly attemptId: string;
    readonly jobId: string;
    readonly generation: number;
    readonly sha256: string;
    readonly contentType: string;
    readonly sizeBytes: number;
    readonly captureEnabled: boolean;
    readonly configAllowed: boolean;
  }): Promise<boolean> {
    return this.transaction(async (client) => {
      // Orden canónico global: evidence -> job.
      const evidence = await this.lockEvidence(client, input.evidenceId);
      const job = await this.lockJob(client, input.jobId);
      if (
        !job ||
        job.status !== 'running' ||
        job.generation !== input.generation
      )
        return false;
      const lease = await client.query<{ ok: boolean }>(
        `SELECT (lease_until IS NOT NULL AND lease_until > clock_timestamp()) AS ok
         FROM fcmatch.admin_evidence_jobs WHERE id = $1::uuid`,
        [input.jobId],
      );
      if (!lease.rows[0]?.ok) return false;
      if (!evidence || evidence.status !== 'pending') return false;
      if (!input.captureEnabled || !input.configAllowed) {
        await client.query(
          `UPDATE fcmatch.admin_retained_evidences
           SET status = 'not_retained',
               reason = 'capture_disabled',
               source_key = NULL,
               active_attempt_id = NULL
           WHERE id = $1::uuid AND status = 'pending'`,
          [input.evidenceId],
        );
        await client.query(
          `INSERT INTO fcmatch.admin_evidence_jobs (
             operation, evidence_id, target_key, status, next_attempt_at
           ) VALUES ('purge', $1::uuid, 'cleanup', 'queued', now())
           ON CONFLICT (operation, evidence_id, target_key)
           DO UPDATE SET status = 'queued', next_attempt_at = now(), lease_until = NULL
           WHERE fcmatch.admin_evidence_jobs.status <> 'running'`,
          [input.evidenceId],
        );
        await this.finishJobInTx(client, {
          jobId: input.jobId,
          generation: input.generation,
          status: 'succeeded',
          requireActiveLease: true,
        });
        return false;
      }
      const live = await client.query<{ ok: boolean }>(
        `SELECT (
           EXISTS (SELECT 1 FROM fcmatch.admin_safety_cases c WHERE c.id = $2::uuid)
           AND e.expires_at > clock_timestamp()
           AND e.status = 'pending'
         ) AS ok
         FROM fcmatch.admin_retained_evidences e WHERE e.id = $1::uuid`,
        [input.evidenceId, evidence.caseId],
      );
      if (!live.rows[0]?.ok) return false;
      await this.markAttemptVerified(client, input.attemptId, {
        sha256: input.sha256,
        contentType: input.contentType,
        sizeBytes: input.sizeBytes,
      });
      const updated = await client.query(
        `UPDATE fcmatch.admin_retained_evidences
         SET status = 'available',
             active_attempt_id = $2::uuid,
             available_at = clock_timestamp(),
             content_type = $3,
             size_bytes = $4,
             reason = NULL
         WHERE id = $1::uuid AND status = 'pending'
           AND expires_at > clock_timestamp()
           AND active_attempt_id IS NULL
         RETURNING id`,
        [input.evidenceId, input.attemptId, input.contentType, input.sizeBytes],
      );
      if (updated.rowCount !== 1) return false;
      const succeeded = await this.succeedJobInTx(
        client,
        input.jobId,
        input.generation,
      );
      if (!succeeded) throw new Error('Lease perdido al confirmar la copia.');
      return true;
    });
  }

  async markNotRetained(input: {
    readonly evidenceId: string;
    readonly jobId: string;
    readonly generation: number;
    readonly reason: RetainedEvidenceReason;
    readonly keepJobSucceeded?: boolean;
  }): Promise<boolean> {
    return this.transaction(async (client) => {
      // Orden canónico global: evidence -> job, verificando lease y generación vigentes antes de mutar.
      const evidence = await this.lockEvidence(client, input.evidenceId);
      const job = await this.lockJob(client, input.jobId);
      if (
        !evidence ||
        evidence.status !== 'pending' ||
        !job ||
        job.status !== 'running' ||
        job.generation !== input.generation
      ) {
        return false;
      }
      const lease = await client.query<{ ok: boolean }>(
        `SELECT (lease_until IS NOT NULL AND lease_until > clock_timestamp()) AS ok
         FROM fcmatch.admin_evidence_jobs WHERE id = $1::uuid`,
        [input.jobId],
      );
      if (!lease.rows[0]?.ok) return false;
      await client.query(
        `UPDATE fcmatch.admin_retained_evidences
         SET status = 'not_retained',
             reason = $2,
             source_key = NULL,
             active_attempt_id = NULL
         WHERE id = $1::uuid AND status = 'pending'`,
        [input.evidenceId, input.reason],
      );
      const attempts = await client.query<{ count: string }>(
        `SELECT count(*)::text AS count
         FROM fcmatch.admin_evidence_storage_attempts
         WHERE evidence_id = $1::uuid`,
        [input.evidenceId],
      );
      if (Number(attempts.rows[0]?.count ?? 0) > 0) {
        await client.query(
          `INSERT INTO fcmatch.admin_evidence_jobs (
             operation, evidence_id, target_key, status, next_attempt_at
           ) VALUES ('purge', $1::uuid, 'cleanup', 'queued', now())
           ON CONFLICT (operation, evidence_id, target_key)
           DO UPDATE SET status = CASE
             WHEN fcmatch.admin_evidence_jobs.status = 'running' THEN fcmatch.admin_evidence_jobs.status
             WHEN fcmatch.admin_evidence_jobs.status = 'succeeded' THEN 'succeeded'
             ELSE 'queued'
           END,
           next_attempt_at = CASE
             WHEN fcmatch.admin_evidence_jobs.status IN ('running', 'succeeded')
               THEN fcmatch.admin_evidence_jobs.next_attempt_at
             ELSE now()
           END`,
          [input.evidenceId],
        );
      }
      if (!input.keepJobSucceeded) {
        const finished = await this.finishJobInTx(client, {
          jobId: input.jobId,
          generation: input.generation,
          status: 'succeeded',
          requireActiveLease: true,
        });
        if (!finished) {
          throw new Error(
            'Lease perdido al registrar evidencia no conservada.',
          );
        }
      }
      return true;
    });
  }

  async markCopyMissingOutside(input: {
    readonly caseId: string;
    readonly evidenceId: string;
    readonly attemptId: string;
  }): Promise<boolean> {
    return this.transaction(async (client) => {
      const evidence = await this.lockEvidence(client, input.evidenceId);
      if (
        !evidence ||
        evidence.caseId !== input.caseId ||
        evidence.status !== 'available' ||
        evidence.activeAttemptId !== input.attemptId
      )
        return false;
      await client.query(
        `UPDATE fcmatch.admin_evidence_storage_attempts
         SET reconcile_state = 'missing',
             verified_at = NULL,
             last_checked_at = clock_timestamp()
         WHERE id = $1::uuid AND reconcile_state = 'verified'`,
        [input.attemptId],
      );
      await client.query(
        `UPDATE fcmatch.admin_retained_evidences
         SET status = 'purge_pending',
             reason = 'copy_missing_outside',
             active_attempt_id = NULL,
             purge_requested_at = clock_timestamp()
         WHERE id = $1::uuid AND status = 'available'`,
        [input.evidenceId],
      );
      await client.query(
        `INSERT INTO fcmatch.admin_evidence_jobs (
           operation, evidence_id, target_key, status, next_attempt_at
         ) VALUES ('purge', $1::uuid, 'purge', 'queued', now())
         ON CONFLICT (operation, evidence_id, target_key)
         DO UPDATE SET status = 'queued', next_attempt_at = now(), lease_until = NULL, last_error = NULL
         WHERE fcmatch.admin_evidence_jobs.status <> 'running'`,
        [input.evidenceId],
      );
      return true;
    });
  }

  async recordPurgeMarkInTx(
    client: PoolClient,
    input: {
      readonly evidenceId: string;
      readonly attemptId: string | null;
      readonly store: string;
      readonly markType: 'evidence' | 'attempt';
      readonly objectKey: string;
      readonly reason: RetainedEvidenceReason;
    },
  ): Promise<{ inserted: boolean; purgedAt: string }> {
    const res = await client.query<{ id: string; purgedAt: string }>(
      `INSERT INTO fcmatch.admin_evidence_purge_marks (
         evidence_id, attempt_id, store, mark_type, object_key, reason
       ) VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6)
       ON CONFLICT (store, mark_type, object_key) DO NOTHING
       RETURNING id, to_char(purged_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "purgedAt"`,
      [
        input.evidenceId,
        input.attemptId,
        input.store,
        input.markType,
        input.objectKey,
        input.reason,
      ],
    );
    if (res.rows[0]) return { inserted: true, purgedAt: res.rows[0].purgedAt };
    const existing = await client.query<{ purgedAt: string }>(
      `SELECT to_char(purged_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "purgedAt"
       FROM fcmatch.admin_evidence_purge_marks
       WHERE store = $1 AND mark_type = $2 AND object_key = $3`,
      [input.store, input.markType, input.objectKey],
    );
    return {
      inserted: false,
      purgedAt: existing.rows[0]?.purgedAt ?? new Date().toISOString(),
    };
  }

  async finalizeEvidencePurgeInTx(
    client: PoolClient,
    input: {
      readonly evidenceId: string;
      readonly attemptId: string | null;
      readonly reason: RetainedEvidenceReason;
    },
  ): Promise<{ insertedMark: boolean; purgedAt: string; purged: boolean }> {
    const evidence = await this.lockEvidence(client, input.evidenceId);
    if (!evidence) {
      throw new Error('Evidencia retenida inexistente.');
    }
    if (evidence.status === 'purge_pending') {
      const unfenced = await this.countUnfencedAttempts(
        client,
        input.evidenceId,
      );
      if (unfenced > 0) {
        return {
          insertedMark: false,
          purgedAt: new Date().toISOString(),
          purged: false,
        };
      }
      const updated = await client.query<{ purgedAt: string }>(
        `UPDATE fcmatch.admin_retained_evidences
         SET status = 'purged',
             purged_at = clock_timestamp(),
             source_key = NULL,
             active_attempt_id = NULL
         WHERE id = $1::uuid AND status = 'purge_pending'
         RETURNING to_char(purged_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "purgedAt"`,
        [input.evidenceId],
      );
      if (updated.rowCount !== 1) {
        return {
          insertedMark: false,
          purgedAt: new Date().toISOString(),
          purged: false,
        };
      }
      const mark = await this.recordPurgeMarkInTx(client, {
        evidenceId: input.evidenceId,
        attemptId: input.attemptId,
        store: 'retention',
        markType: 'evidence',
        objectKey: input.evidenceId,
        reason: input.reason,
      });
      return {
        insertedMark: mark.inserted,
        purgedAt: updated.rows[0]!.purgedAt,
        purged: true,
      };
    }
    return {
      insertedMark: false,
      purgedAt: new Date().toISOString(),
      purged: false,
    };
  }

  async finalizePurgeWithJob(input: {
    readonly evidenceId: string;
    readonly jobId: string;
    readonly generation: number;
    readonly attemptId: string | null;
    readonly reason: RetainedEvidenceReason;
  }): Promise<{ purged: boolean; purgedAt: string | null }> {
    return this.transaction(async (client) => {
      // Orden canónico global: evidence -> job.
      const current = await this.lockEvidence(client, input.evidenceId);
      const jobRow = await this.lockJob(client, input.jobId);
      if (
        !current ||
        current.status !== 'purge_pending' ||
        !jobRow ||
        jobRow.status !== 'running' ||
        jobRow.generation !== input.generation
      ) {
        return { purged: false, purgedAt: null };
      }
      const lease = await client.query<{ ok: boolean }>(
        `SELECT (lease_until IS NOT NULL AND lease_until > clock_timestamp()) AS ok
         FROM fcmatch.admin_evidence_jobs WHERE id = $1::uuid`,
        [input.jobId],
      );
      if (!lease.rows[0]?.ok) return { purged: false, purgedAt: null };
      const result = await this.finalizeEvidencePurgeInTx(client, {
        evidenceId: input.evidenceId,
        attemptId: input.attemptId,
        reason: input.reason,
      });
      if (!result.purged) return { purged: false, purgedAt: null };
      const ok = await this.succeedJobInTx(
        client,
        input.jobId,
        input.generation,
      );
      if (!ok) throw new Error('Lease perdido al finalizar la purga.');
      return { purged: true, purgedAt: result.purgedAt };
    });
  }

  async listPendingPurgeEvidenceIds(
    client: PoolClient,
    batchSize: number,
  ): Promise<string[]> {
    const res = await client.query<{ id: string }>(
      `SELECT e.id
       FROM fcmatch.admin_retained_evidences e
       WHERE e.status = 'purge_pending'
       ORDER BY e.expires_at, e.id
       LIMIT $1`,
      [batchSize],
    );
    return res.rows.map((r) => r.id);
  }

  async ensurePurgeJobInTx(
    client: PoolClient,
    evidenceId: string,
    targetKey: 'purge' | 'cleanup',
  ): Promise<void> {
    await client.query(
      `INSERT INTO fcmatch.admin_evidence_jobs (
         operation, evidence_id, target_key, status, next_attempt_at
       ) VALUES ('purge', $1::uuid, $2, 'queued', now())
       ON CONFLICT (operation, evidence_id, target_key)
       DO UPDATE SET status = CASE
         WHEN fcmatch.admin_evidence_jobs.status = 'running' THEN fcmatch.admin_evidence_jobs.status
         WHEN fcmatch.admin_evidence_jobs.status = 'succeeded' THEN 'succeeded'
         ELSE 'queued'
       END,
       next_attempt_at = CASE
         WHEN fcmatch.admin_evidence_jobs.status IN ('running', 'succeeded')
           THEN fcmatch.admin_evidence_jobs.next_attempt_at
         ELSE now()
       END`,
      [evidenceId, targetKey],
    );
  }

  async countUnfencedAttempts(
    client: PoolClient,
    evidenceId: string,
  ): Promise<number> {
    const res = await client.query<{ count: string }>(
      `SELECT count(*)::text AS count
       FROM fcmatch.admin_evidence_storage_attempts
       WHERE evidence_id = $1::uuid AND deletion_state <> 'fenced'`,
      [evidenceId],
    );
    return Number(res.rows[0]?.count ?? 0);
  }

  async claimForDelete(objectKey: string): Promise<DeleteClaim> {
    const token = randomUUID();
    const resolved = await this.transaction(async (client) => {
      const inserted = await client.query<{ token: string }>(
        `INSERT INTO fcmatch.admin_storage_delete_claims (
           store, object_key, claim_token, claimed_at, claim_expires_at
         ) VALUES ('primary', $1, $2::uuid, clock_timestamp(), clock_timestamp() + interval '120 seconds')
         ON CONFLICT (store, object_key) DO UPDATE SET
           claim_token = EXCLUDED.claim_token,
           claimed_at = clock_timestamp(),
           claim_expires_at = clock_timestamp() + interval '120 seconds'
         WHERE fcmatch.admin_storage_delete_claims.deleted_at IS NULL
         RETURNING claim_token::text AS token`,
        [objectKey, token],
      );
      if (inserted.rows[0]) return inserted.rows[0].token;
      const existing = await client.query<{ token: string }>(
        `SELECT claim_token::text AS token
         FROM fcmatch.admin_storage_delete_claims
         WHERE store = 'primary' AND object_key = $1`,
        [objectKey],
      );
      return existing.rows[0]?.token ?? token;
    });
    return { token: resolved };
  }

  async markDeleted(objectKey: string, token: string): Promise<void> {
    await this.transaction(async (client) => {
      await client.query(
        `UPDATE fcmatch.admin_storage_delete_claims
         SET deleted_at = COALESCE(deleted_at, clock_timestamp())
         WHERE store = 'primary' AND object_key = $1 AND claim_token = $2::uuid`,
        [objectKey, token],
      );
    });
  }

  async isSourceDeleteClaimed(
    client: PoolClient,
    store: string,
    objectKey: string,
  ): Promise<boolean> {
    const res = await client.query<{ claimed: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM fcmatch.admin_storage_delete_claims
         WHERE store = $1 AND object_key = $2
       ) AS claimed`,
      [store, objectKey],
    );
    return Boolean(res.rows[0]?.claimed);
  }

  async listJournalApplicableEvidence(
    client: PoolClient,
    evidenceIds: readonly string[],
  ): Promise<RetainedEvidenceRow[]> {
    if (evidenceIds.length === 0) return [];
    const res = await client.query<RetainedEvidenceRow>(
      `SELECT ${EVIDENCE_COLUMNS}
       FROM fcmatch.admin_retained_evidences e
       WHERE e.id = ANY($1::uuid[])`,
      [[...evidenceIds]],
    );
    return res.rows;
  }

  async listPurgeMarksAndPurgedIdsInTx(client: PoolClient): Promise<{
    readonly purgedEvidenceIds: string[];
    readonly evidenceMarkIds: string[];
    readonly attemptMarkKeys: Array<{
      readonly evidenceId: string;
      readonly objectKey: string;
    }>;
  }> {
    const [purgedRes, marksRes] = await Promise.all([
      client.query<{ id: string }>(
        `SELECT id FROM fcmatch.admin_retained_evidences WHERE status = 'purged'`,
      ),
      client.query<{
        evidenceId: string;
        markType: 'evidence' | 'attempt';
        objectKey: string;
      }>(
        `SELECT evidence_id AS "evidenceId", mark_type AS "markType", object_key AS "objectKey"
         FROM fcmatch.admin_evidence_purge_marks`,
      ),
    ]);
    const evidenceMarkIds: string[] = [];
    const attemptMarkKeys: Array<{
      readonly evidenceId: string;
      readonly objectKey: string;
    }> = [];
    for (const row of marksRes.rows) {
      if (row.markType === 'evidence') evidenceMarkIds.push(row.evidenceId);
      else
        attemptMarkKeys.push({
          evidenceId: row.evidenceId,
          objectKey: row.objectKey,
        });
    }
    return {
      purgedEvidenceIds: purgedRes.rows.map((r) => r.id),
      evidenceMarkIds,
      attemptMarkKeys,
    };
  }

  async forceFailClosedAccessInTx(
    client: PoolClient,
    input: {
      readonly reason: RetainedEvidenceReason;
    },
  ): Promise<number> {
    const res = await client.query<{ count: string }>(
      `WITH updated AS (
         UPDATE fcmatch.admin_retained_evidences e
         SET status = 'purge_pending',
             reason = $1,
             active_attempt_id = NULL,
             purge_requested_at = COALESCE(e.purge_requested_at, clock_timestamp())
         WHERE e.status IN ('pending', 'available')
         RETURNING e.id
       ),
       jobs AS (
         INSERT INTO fcmatch.admin_evidence_jobs (
           operation, evidence_id, target_key, status, next_attempt_at
         )
         SELECT 'purge', id, 'purge', 'queued', now() FROM updated
         ON CONFLICT (operation, evidence_id, target_key)
         DO UPDATE SET status = CASE
           WHEN fcmatch.admin_evidence_jobs.status = 'running' THEN fcmatch.admin_evidence_jobs.status
           WHEN fcmatch.admin_evidence_jobs.status = 'succeeded' THEN 'succeeded'
           ELSE 'queued'
         END,
         next_attempt_at = CASE
           WHEN fcmatch.admin_evidence_jobs.status IN ('running', 'succeeded')
             THEN fcmatch.admin_evidence_jobs.next_attempt_at
           ELSE now()
         END
         RETURNING 1
       )
       SELECT count(*)::text AS count FROM updated`,
      [input.reason],
    );
    return Number(res.rows[0]?.count ?? 0);
  }

  async hasRemainingValidity(expiresAtIso: string): Promise<boolean> {
    const res = await this.pool.query<{ valid: boolean }>(
      `SELECT ($1::timestamptz > clock_timestamp()) AS valid`,
      [expiresAtIso],
    );
    return res.rows[0]?.valid === true;
  }

  async markRestoredEvidencePurgedInTx(
    client: PoolClient,
    input: {
      readonly evidenceId: string;
      readonly reason: RetainedEvidenceReason;
    },
  ): Promise<boolean> {
    const evidence = await this.lockEvidence(client, input.evidenceId);
    if (!evidence) return false;
    if (evidence.status === 'pending' || evidence.status === 'available') {
      const res = await client.query(
        `UPDATE fcmatch.admin_retained_evidences
         SET status = 'purge_pending',
             reason = $2,
             active_attempt_id = NULL,
             purge_requested_at = COALESCE(purge_requested_at, clock_timestamp())
         WHERE id = $1::uuid AND status IN ('pending', 'available')`,
        [input.evidenceId, input.reason],
      );
      if (res.rowCount !== 1) return false;
    }
    if (
      evidence.status === 'pending' ||
      evidence.status === 'available' ||
      evidence.status === 'purge_pending'
    ) {
      const updated = await client.query(
        `UPDATE fcmatch.admin_retained_evidences
         SET status = 'purged',
             purged_at = COALESCE(purged_at, clock_timestamp()),
             source_key = NULL,
             active_attempt_id = NULL
         WHERE id = $1::uuid AND status = 'purge_pending'`,
        [input.evidenceId],
      );
      return updated.rowCount === 1;
    }
    return false;
  }
}
