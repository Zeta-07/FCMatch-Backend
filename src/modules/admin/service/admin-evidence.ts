import { randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { PoolClient } from 'pg';
import { ApiError } from '../../../shared/errors/api-error.js';
import type { AdminAuthConfig } from '../../../shared/config/admin-auth.js';
import type { EvidenceRetentionConfig } from '../../../shared/config/evidence-retention.js';
import {
  computeEvidenceUrlTtlSeconds,
  ADMIN_RECENT_AUTH_SECONDS,
} from '../../../shared/config/evidence-retention.js';
import type { AdminBrowserContext } from '../../../shared/types/admin-browser-context.js';
import type {
  DeletionCoordinator,
  DeleteClaim,
} from '../../../shared/types/deletion-coordinator.js';
import { parseDto } from '../../../shared/utils/parse-dto.js';
import {
  RetentionStorageError,
  type RetainedEvidenceStorage,
  RETAINED_EVIDENCE_MAX_BYTES,
} from '../../../shared/storage/retained-evidence.js';
import type { AdminAuthService } from './admin-auth.js';
import type { AdminAuditService } from './admin-audit.js';
import {
  ADMIN_SUBLIST_DEFAULT_LIMIT,
  adminUuid,
  decodeAdminCursor,
  encodeAdminCursor,
  listAdminCaseEvidencesQuery,
} from '../dto/admin-queries.js';
import {
  AdminEvidenceRepository,
  type EffectiveEvidenceState,
  type EvidenceStorageAttemptRow,
  type RetainedEvidenceReason,
  type RetainedEvidenceRow,
} from '../repository/admin-evidence.js';
import {
  FilePurgeJournal,
  type PurgeJournalExpectedAnchor,
  type PurgeJournalPayload,
} from './evidence-purge-journal.js';

const EVIDENCE_CURSOR_DOMAIN = 'admin_case_evidences:v1';
const tsIdCursorSchema = z.strictObject({
  ts: z.string().min(10).max(64),
  id: z.uuid(),
});
const ALLOWED_IMAGE_TYPES = new Set(['image/webp', 'image/jpeg', 'image/png']);

export interface CaptureCandidate {
  readonly kind: 'avatar' | 'match_evidence';
  readonly sourceId: string;
  readonly sourceKey: string;
  readonly sourceVersion: string;
  readonly contentType: string | null;
  readonly sizeBytes: number | null;
}

export interface RetainedEvidenceSummaryDto {
  readonly state: EffectiveEvidenceState;
  readonly canView: boolean;
}

interface JobLease {
  readonly id: string;
  readonly evidenceId: string;
  readonly generation: number;
  readonly attempts: number;
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    value,
  );
}

function allowedContentType(value: string | null | undefined): boolean {
  return typeof value === 'string' && ALLOWED_IMAGE_TYPES.has(value);
}

export class AdminEvidenceService implements DeletionCoordinator {
  constructor(
    private readonly repo: AdminEvidenceRepository,
    private readonly adminAuth: AdminAuthService,
    private readonly audit: AdminAuditService,
    private readonly config: AdminAuthConfig,
    private readonly retention: EvidenceRetentionConfig,
    private readonly storage: RetainedEvidenceStorage | null,
    private readonly journal: FilePurgeJournal | null,
    private readonly now: () => Date = () => new Date(),
  ) {}

  get captureEnabled(): boolean {
    return this.retention.captureEnabled;
  }

  get accessEnabled(): boolean {
    return this.retention.accessEnabled;
  }

  storageOrigin(): string | null {
    return this.storage?.origin ?? null;
  }

  claimForDelete(objectKey: string): Promise<DeleteClaim> {
    return this.repo.claimForDelete(objectKey);
  }

  markDeleted(objectKey: string, token: string): Promise<void> {
    return this.repo.markDeleted(objectKey, token);
  }

  /**
   * Puerto de captura llamado dentro de la transacción de POST /api/v1/reports,
   * solo tras deduplicación/cuota y proyección del expediente. No realiza E/S.
   */
  async captureIntentInTx(
    client: PoolClient,
    caseId: string,
    candidate: CaptureCandidate,
  ): Promise<{ id: string | null; inserted: boolean }> {
    if (!this.retention.captureEnabled) return { id: null, inserted: false };
    if (candidate.kind !== 'avatar' && candidate.kind !== 'match_evidence') {
      return { id: null, inserted: false };
    }
    const ttl = this.retention.retentionSeconds;
    if (!ttl) return { id: null, inserted: false };
    const alreadyClaimed = await this.repo.isSourceDeleteClaimed(
      client,
      'primary',
      candidate.sourceKey,
    );
    if (alreadyClaimed) {
      return this.repo.captureNotRetainedInTx(client, {
        caseId,
        kind: candidate.kind,
        sourceId: candidate.sourceId,
        sourceVersion: candidate.sourceVersion,
        contentType: candidate.contentType,
        sizeBytes: candidate.sizeBytes,
        configVersion: this.retention.retentionConfigVersion,
        ttlSeconds: ttl,
        reason: 'source_missing',
      });
    }
    return this.repo.captureInTx(client, {
      caseId,
      kind: candidate.kind,
      sourceId: candidate.sourceId,
      sourceVersion: candidate.sourceVersion,
      sourceKey: candidate.sourceKey,
      contentType: candidate.contentType,
      sizeBytes: candidate.sizeBytes,
      configVersion: this.retention.retentionConfigVersion,
      ttlSeconds: ttl,
    });
  }

  async getCaseRetainedEvidence(
    client: PoolClient,
    input: {
      readonly caseId: string;
      readonly targetType: string;
    },
  ): Promise<RetainedEvidenceSummaryDto | null> {
    if (
      input.targetType !== 'avatar' &&
      input.targetType !== 'match_evidence'
    ) {
      return null;
    }
    const summary = await this.repo.findSummaryByCaseId(client, input.caseId);
    if (!summary) {
      return { state: 'not_retained', canView: false };
    }
    return {
      state: summary.state,
      canView: this.retention.accessEnabled && summary.state === 'available',
    };
  }

  async listEvidences(
    access: string,
    context: AdminBrowserContext,
    rawCaseId: string,
    rawQuery: unknown,
  ) {
    return this.adminAuth.authorized(
      access,
      context,
      async (client, owner) => {
        const caseId = parseDto(adminUuid, rawCaseId);
        const parsed = parseDto(listAdminCaseEvidencesQuery, rawQuery);
        if (!(await this.repo.caseExists(client, caseId))) {
          throw new ApiError(404, 'NOT_FOUND', 'Expediente no encontrado.');
        }
        const limit = parsed.limit ?? ADMIN_SUBLIST_DEFAULT_LIMIT;
        const isCursor = parsed.cursor !== undefined;
        const page = isCursor ? null : (parsed.page ?? 1);
        const scope = {
          adminId: owner.id,
          caseId,
          state: parsed.state,
          kind: parsed.kind,
          sortDir: parsed.sortDir,
        };
        const afterCursor = parsed.cursor
          ? decodeAdminCursor(
              this.config.csrfSecret,
              EVIDENCE_CURSOR_DOMAIN,
              parsed.cursor,
              scope,
              tsIdCursorSchema,
            )
          : undefined;
        const { rows, total } = await this.repo.listForCase(client, caseId, {
          state: parsed.state,
          kind: parsed.kind,
          sortDir: parsed.sortDir,
          limit,
          ...(page !== null ? { page } : {}),
          ...(afterCursor
            ? { afterCursor: { ts: afterCursor.ts, id: afterCursor.id } }
            : {}),
        });
        const hasNext = rows.length > limit;
        const pageRows = hasNext ? rows.slice(0, limit) : rows;
        const last = pageRows[pageRows.length - 1];
        const nextCursor =
          hasNext && last
            ? encodeAdminCursor(
                this.config.csrfSecret,
                EVIDENCE_CURSOR_DOMAIN,
                scope,
                { ts: last.sortTs, id: last.id },
              )
            : null;
        return {
          mode: isCursor ? ('cursor' as const) : ('page' as const),
          limit,
          total,
          page,
          totalPages: total !== null ? Math.ceil(total / limit) : null,
          nextCursor,
          hasNext,
          items: pageRows.map((row) => ({
            id: row.id,
            kind: row.kind,
            state: row.effectiveState,
            createdAt: row.createdAt,
            retentionExpiresAt:
              row.effectiveState === 'not_retained' ||
              row.effectiveState === 'purged'
                ? null
                : row.expiresAt,
            contentType: row.contentType,
            sizeBytes: row.sizeBytes,
            canAccess:
              this.retention.accessEnabled &&
              row.effectiveState === 'available',
          })),
        };
      },
      {
        readOnly: true,
        extendIdle: false,
        requiredCapability: 'admin.reports.read',
      },
    );
  }

  async issueAccess(
    access: string,
    context: AdminBrowserContext,
    rawCaseId: string,
    rawEvidenceId: string,
    hasBody = false,
  ): Promise<{
    readonly url: string;
    readonly expiresAt: string;
    readonly ttlSeconds: number;
    readonly cspOrigin: string | null;
  }> {
    // Fase 1: autorización, capacidad específica, reautenticación y vínculo caso-evidencia.
    const precheck = await this.adminAuth.authorized(
      access,
      context,
      async (client) => {
        if (hasBody) {
          throw new ApiError(
            415,
            'UNSUPPORTED_MEDIA_TYPE',
            'Esta solicitud no admite contenido.',
          );
        }
        const caseId = parseDto(adminUuid, rawCaseId);
        const evidenceId = parseDto(adminUuid, rawEvidenceId);
        if (!this.retention.accessEnabled) {
          throw new ApiError(
            409,
            'FEATURE_NOT_ENABLED',
            'La concesión de acceso a evidencia retenida no está habilitada.',
          );
        }
        const storage = this.storage;
        if (!storage) {
          throw new ApiError(
            503,
            'SERVICE_UNAVAILABLE',
            'El almacenamiento de evidencias retenidas no está disponible.',
          );
        }
        const row = await this.repo.findAccessRow(client, caseId, evidenceId);
        if (!row) {
          throw new ApiError(
            404,
            'NOT_FOUND',
            'Evidencia retenida no encontrada en el expediente.',
          );
        }
        if (
          row.effectiveState !== 'available' ||
          row.status !== 'available' ||
          !row.activeAttemptId ||
          !row.attemptObjectKey ||
          row.attemptStore !== 'retention' ||
          row.attemptReconcileState !== 'verified' ||
          !['sent', 'ambiguous'].includes(row.attemptSendState ?? '') ||
          row.attemptDeletionState === 'fenced'
        ) {
          throw new ApiError(
            409,
            'EVIDENCE_UNAVAILABLE',
            'La evidencia retenida no admite acceso en este momento.',
          );
        }
        return {
          caseId,
          evidenceId,
          attemptId: row.activeAttemptId,
          objectKey: row.attemptObjectKey,
        };
      },
      {
        readOnly: false,
        extendIdle: false,
        requireRecentAuth: true,
        requiredCapability: 'admin.evidence.access',
      },
    );

    // Fase 2: verificación remota opcional fuera de locks y de transacción.
    const storage = this.storage!;
    let head;
    try {
      head = await storage.headObject(precheck.objectKey);
    } catch {
      throw new ApiError(
        503,
        'SERVICE_UNAVAILABLE',
        'No se pudo verificar la evidencia en el almacenamiento.',
      );
    }
    if (
      !head ||
      head.tombstone ||
      head.size <= 0 ||
      head.metadata['fcmatch-retention'] !== 'copy'
    ) {
      await this.repo.markCopyMissingOutside({
        caseId: precheck.caseId,
        evidenceId: precheck.evidenceId,
        attemptId: precheck.attemptId,
      });
      throw new ApiError(
        409,
        'EVIDENCE_UNAVAILABLE',
        'La copia conservada no está disponible.',
      );
    }

    // Fase 3: transacción final revalida todo y confirma la auditoría antes de responder.
    const txStartedAtMs = this.now().getTime();
    const issued = await this.adminAuth.authorized(
      access,
      context,
      async (client, owner, root, meta) => {
        const caseId = parseDto(adminUuid, rawCaseId);
        const evidenceId = parseDto(adminUuid, rawEvidenceId);
        if (!this.retention.accessEnabled) {
          throw new ApiError(
            409,
            'FEATURE_NOT_ENABLED',
            'La concesión de acceso a evidencia retenida no está habilitada.',
          );
        }
        const row = await this.repo.findAccessRow(
          client,
          caseId,
          evidenceId,
          true,
        );
        if (!row) {
          throw new ApiError(
            404,
            'NOT_FOUND',
            'Evidencia retenida no encontrada en el expediente.',
          );
        }
        const fresh = await this.repo.isAccessRowFreshInTx(
          client,
          caseId,
          evidenceId,
        );
        if (
          !row.activeAttemptId ||
          !row.attemptObjectKey ||
          row.attemptObjectKey !== precheck.objectKey ||
          !fresh
        ) {
          throw new ApiError(
            409,
            'EVIDENCE_UNAVAILABLE',
            'La evidencia retenida no admite acceso en este momento.',
          );
        }
        const nowMs = root.now.getTime();
        const recentAuthMs = root.recent_auth_at?.getTime() ?? null;
        if (
          recentAuthMs === null ||
          Math.floor((recentAuthMs + ADMIN_RECENT_AUTH_SECONDS * 1000) / 1000) -
            Math.floor(nowMs / 1000) <
            1
        ) {
          throw new ApiError(
            403,
            'ADMIN_REAUTH_REQUIRED',
            'Se requiere reautenticación reciente para completar esta operación sensible.',
            [
              {
                maxAgeSeconds: ADMIN_RECENT_AUTH_SECONDS,
                reauthRequired: true,
              },
            ],
          );
        }
        const ttlSeconds = computeEvidenceUrlTtlSeconds({
          nowMs,
          accessTokenExpiresAtMs: meta.accessTokenExpiresAtMs,
          sessionExpiresAtMs: root.expires_at.getTime(),
          idleExpiresAtMs: root.idle_expires_at.getTime(),
          recentAuthAtMs: recentAuthMs,
          retentionExpiresAtMs: row.expiresAt.getTime(),
        });
        if (ttlSeconds <= 0) {
          throw new ApiError(
            409,
            'EVIDENCE_UNAVAILABLE',
            'La evidencia retenida ya no tiene vigencia utilizable para emitir acceso.',
          );
        }
        const signingDate = new Date(Math.floor(nowMs / 1000) * 1000);
        let signed: { url: string; expiresAt: string };
        try {
          signed = await storage.signGet(
            row.attemptObjectKey,
            ttlSeconds,
            signingDate,
          );
        } catch {
          throw new ApiError(
            503,
            'SERVICE_UNAVAILABLE',
            'No se pudo emitir la concesión de acceso.',
          );
        }
        await this.audit.record(client, {
          actorType: 'owner',
          actorAdminId: owner.id,
          action: 'admin_evidence_access_granted',
          resourceType: 'retained_evidence',
          resourceId: evidenceId,
          caseId,
          outcome: 'success',
          correlationId: randomUUID(),
          metadata: {
            evidenceKind: row.kind,
            expiresAt: signed.expiresAt,
            ttlSeconds,
          },
        });
        // Revalidación previa al COMMIT: si se agotó la vigencia al registrar auditoría, revertir y no emitir URL.
        if (
          !(await this.repo.hasRemainingValidityInTx(client, signed.expiresAt))
        ) {
          throw new ApiError(
            409,
            'EVIDENCE_UNAVAILABLE',
            'La evidencia retenida ya no tiene vigencia utilizable para emitir acceso.',
          );
        }
        return {
          url: signed.url,
          expiresAt: signed.expiresAt,
          ttlSeconds,
          cspOrigin: storage.origin,
          rootNowMs: nowMs,
        };
      },
      {
        readOnly: false,
        extendIdle: false,
        requireRecentAuth: true,
        requiredCapability: 'admin.evidence.access',
      },
    );
    // Revalidación post-COMMIT: nunca entregar una URL cuya vigencia real ya venció
    // (sin sufrir desfase inicial de reloj entre Node.js y PostgreSQL).
    const elapsedMs = Math.max(0, this.now().getTime() - txStartedAtMs);
    const remainingMs =
      Date.parse(issued.expiresAt) - (issued.rootNowMs + elapsedMs);
    const dbStillValid = await this.repo.hasRemainingValidity(issued.expiresAt);
    if (!Number.isFinite(remainingMs) || remainingMs <= 0 || !dbStillValid) {
      throw new ApiError(
        409,
        'EVIDENCE_UNAVAILABLE',
        'La evidencia retenida ya no tiene vigencia utilizable tras confirmar la auditoría.',
      );
    }
    return {
      url: issued.url,
      expiresAt: issued.expiresAt,
      ttlSeconds: issued.ttlSeconds,
      cspOrigin: issued.cspOrigin,
    };
  }

  async processDue(): Promise<{
    expired: number;
    copyJobs: number;
    purgeJobs: number;
  }> {
    const expired = await this.repo.transaction((client) =>
      this.repo.expireDue(client, this.retention.workerBatchSize),
    );
    const copyJobs = await this.repo.claimDueJobs(
      'copy',
      this.retention.workerBatchSize,
      this.retention.copyLeaseSeconds,
    );
    for (const job of copyJobs) {
      try {
        await this.processCopyJob(job);
      } catch {
        await this.scheduleRetry(job, 'worker_error');
      }
    }
    const purgeJobs = await this.repo.claimDueJobs(
      'purge',
      this.retention.workerBatchSize,
      this.retention.copyLeaseSeconds,
    );
    for (const job of purgeJobs) {
      try {
        await this.processPurgeJob(job);
      } catch {
        await this.scheduleRetry(job, 'worker_error');
      }
    }
    return {
      expired,
      copyJobs: copyJobs.length,
      purgeJobs: purgeJobs.length,
    };
  }

  private async scheduleRetry(job: JobLease, code: string): Promise<void> {
    try {
      await this.repo.transaction((client) =>
        this.repo.finishJobInTx(client, {
          jobId: job.id,
          generation: job.generation,
          status: 'retry',
          nextAttemptAtSeconds: 5,
          lastError: code.slice(0, 120),
        }),
      );
    } catch {
      // Lease perdido o error transitorio: otro ciclo reconcilia.
    }
  }

  private async finishSucceeded(job: JobLease): Promise<void> {
    try {
      await this.repo.transaction((client) =>
        this.repo.succeedJobInTx(client, job.id, job.generation),
      );
    } catch {
      // Sin lease vigente: otro trabajador reconcilia.
    }
  }

  private async appendJournal(payload: PurgeJournalPayload): Promise<void> {
    if (!this.journal) {
      throw new Error('Registro de purgas no configurado.');
    }
    await this.journal.append(payload);
  }

  private async fenceAttemptAndRecord(
    evidence: RetainedEvidenceRow,
    attempt: EvidenceStorageAttemptRow,
    reason: RetainedEvidenceReason,
  ): Promise<boolean> {
    if (!this.storage || !this.journal) return false;
    try {
      await this.storage.fenceObject(attempt.objectKey);
    } catch {
      return false;
    }
    // Orden WAL fuera de locks de PostgreSQL: 1) fence en S3, 2) journal+checkpoint idempotente, 3) tx corta en BD.
    await this.appendJournal({
      type: 'attempt_fenced',
      evidenceId: evidence.id,
      attemptId: attempt.id,
      store: 'retention',
      objectKey: attempt.objectKey,
      reason,
      recordedAt: this.now().toISOString(),
    });
    await this.repo.transaction(async (client) => {
      await this.repo.markAttemptFenced(client, attempt.id);
      await this.repo.recordPurgeMarkInTx(client, {
        evidenceId: evidence.id,
        attemptId: attempt.id,
        store: 'retention',
        markType: 'attempt',
        objectKey: attempt.objectKey,
        reason,
      });
    });
    return true;
  }

  private async abortCopyAndDiscard(
    job: JobLease,
    evidence: RetainedEvidenceRow,
    attempts: readonly EvidenceStorageAttemptRow[],
    reason: RetainedEvidenceReason,
  ): Promise<void> {
    for (const attempt of attempts) {
      if (attempt.deletionState === 'fenced') continue;
      const fenced = await this.fenceAttemptAndRecord(
        evidence,
        attempt,
        reason,
      );
      if (!fenced) {
        await this.scheduleRetry(job, 'fence_pending');
        return;
      }
    }
    const changed = await this.repo.markNotRetained({
      evidenceId: evidence.id,
      jobId: job.id,
      generation: job.generation,
      reason,
    });
    if (!changed) await this.finishSucceeded(job);
  }

  private async failCopyNotRetained(
    job: JobLease,
    reason: RetainedEvidenceReason,
  ): Promise<void> {
    const changed = await this.repo.markNotRetained({
      evidenceId: job.evidenceId,
      jobId: job.id,
      generation: job.generation,
      reason,
    });
    if (!changed) await this.finishSucceeded(job);
  }

  private sourceFailureReason(
    error: unknown,
  ): RetainedEvidenceReason | 'transient' {
    if (error instanceof RetentionStorageError) {
      if (error.kind === 'not_found') return 'source_missing';
      if (error.kind === 'precondition_failed') return 'source_changed';
      if (error.kind === 'forbidden' || error.kind === 'invalid')
        return 'source_unverifiable';
      if (error.kind === 'transient') return 'transient';
    }
    return 'transient';
  }

  private async processCopyJob(job: JobLease): Promise<void> {
    const snapshot = await this.repo.transaction(async (client) => {
      const evidence = await this.repo.findEvidenceById(client, job.evidenceId);
      const attempts = evidence
        ? await this.repo.listAttempts(client, job.evidenceId)
        : [];
      const expired = evidence
        ? await this.repo.isTimestampExpiredInTx(
            client,
            evidence.expiresAt.toISOString(),
          )
        : false;
      return {
        evidence,
        attempts,
        expired,
      };
    });
    if (!snapshot.evidence) {
      await this.finishSucceeded(job);
      return;
    }
    const evidence = snapshot.evidence;
    if (evidence.status !== 'pending') {
      await this.finishSucceeded(job);
      return;
    }
    if (snapshot.expired) {
      await this.repo.transaction((client) =>
        this.repo.expireDue(client, this.retention.workerBatchSize),
      );
      await this.finishSucceeded(job);
      return;
    }
    if (!this.retention.captureEnabled) {
      await this.abortCopyAndDiscard(
        job,
        evidence,
        snapshot.attempts,
        'capture_disabled',
      );
      return;
    }
    const storage = this.storage;
    if (!storage || !this.journal) {
      await this.scheduleRetry(job, 'storage_config_missing');
      return;
    }

    interface Winner {
      readonly id: string;
      readonly sha256: string;
      readonly contentType: string;
      readonly sizeBytes: number;
    }
    let winner: Winner | null = null;

    for (const attempt of snapshot.attempts) {
      if (attempt.deletionState === 'fenced') continue;
      if (
        attempt.reconcileState === 'verified' &&
        ['sent', 'ambiguous'].includes(attempt.sendState)
      ) {
        let expectedSha = attempt.sourceSha256;
        if (!expectedSha) {
          if (!evidence.sourceKey) {
            const fenced = await this.fenceAttemptAndRecord(
              evidence,
              attempt,
              'identity_unverifiable',
            );
            if (!fenced) {
              await this.scheduleRetry(job, 'fence_pending');
              return;
            }
            continue;
          }
          try {
            const source = await storage.readSource(evidence.sourceKey, {
              kind: evidence.kind,
              contentType: evidence.contentType,
              size: evidence.sizeBytes,
            });
            expectedSha = source.sha256;
          } catch (error) {
            const reason = this.sourceFailureReason(error);
            if (reason === 'transient') {
              await this.scheduleRetry(job, 'storage_transient');
              return;
            }
            const fenced = await this.fenceAttemptAndRecord(
              evidence,
              attempt,
              reason,
            );
            if (!fenced) {
              await this.scheduleRetry(job, 'fence_pending');
              return;
            }
            continue;
          }
        }
        let object;
        try {
          object = await storage.readObject(attempt.objectKey);
        } catch {
          await this.scheduleRetry(job, 'storage_transient');
          return;
        }
        if (
          object &&
          !object.tombstone &&
          object.sha256 === expectedSha &&
          object.size <= RETAINED_EVIDENCE_MAX_BYTES &&
          allowedContentType(object.contentType)
        ) {
          winner = {
            id: attempt.id,
            sha256: expectedSha,
            contentType: object.contentType!,
            sizeBytes: object.size,
          };
          break;
        }
        const fenced = await this.fenceAttemptAndRecord(
          evidence,
          attempt,
          object && !object.tombstone ? 'identity_unverifiable' : 'copy_failed',
        );
        if (!fenced) {
          await this.scheduleRetry(job, 'fence_pending');
          return;
        }
        if (object && !object.tombstone) {
          await this.failCopyNotRetained(job, 'identity_unverifiable');
          return;
        }
        continue;
      }

      let object;
      try {
        object = await storage.readObject(attempt.objectKey);
      } catch {
        await this.scheduleRetry(job, 'storage_transient');
        return;
      }
      if (!object || object.tombstone) {
        const fenced = await this.fenceAttemptAndRecord(
          evidence,
          attempt,
          'copy_failed',
        );
        if (!fenced) {
          await this.scheduleRetry(job, 'fence_pending');
          return;
        }
        continue;
      }
      let expectedSha = attempt.sourceSha256;
      if (!expectedSha) {
        if (!evidence.sourceKey) {
          const fenced = await this.fenceAttemptAndRecord(
            evidence,
            attempt,
            'identity_unverifiable',
          );
          if (!fenced) {
            await this.scheduleRetry(job, 'fence_pending');
            return;
          }
          await this.failCopyNotRetained(job, 'identity_unverifiable');
          return;
        }
        try {
          const source = await storage.readSource(evidence.sourceKey, {
            kind: evidence.kind,
            contentType: evidence.contentType,
            size: evidence.sizeBytes,
          });
          expectedSha = source.sha256;
        } catch (error) {
          const reason = this.sourceFailureReason(error);
          if (reason === 'transient') {
            await this.scheduleRetry(job, 'storage_transient');
            return;
          }
          const fenced = await this.fenceAttemptAndRecord(
            evidence,
            attempt,
            reason,
          );
          if (!fenced) {
            await this.scheduleRetry(job, 'fence_pending');
            return;
          }
          await this.failCopyNotRetained(job, reason);
          return;
        }
      }
      const metaSha = object.metadata['fcmatch-sha256'];
      if (
        object.sha256 === expectedSha &&
        object.size <= RETAINED_EVIDENCE_MAX_BYTES &&
        allowedContentType(object.contentType) &&
        (!metaSha || metaSha === expectedSha)
      ) {
        await this.repo.transaction((client) =>
          this.repo.markAttemptVerified(client, attempt.id, {
            sha256: expectedSha!,
            contentType: object!.contentType!,
            sizeBytes: object!.size,
          }),
        );
        winner = {
          id: attempt.id,
          sha256: expectedSha,
          contentType: object.contentType!,
          sizeBytes: object.size,
        };
        break;
      }
      const fenced = await this.fenceAttemptAndRecord(
        evidence,
        attempt,
        'identity_unverifiable',
      );
      if (!fenced) {
        await this.scheduleRetry(job, 'fence_pending');
        return;
      }
      await this.failCopyNotRetained(job, 'identity_unverifiable');
      return;
    }

    if (winner) {
      const captureOk =
        this.retention.captureEnabled &&
        this.retention.retentionSeconds !== null &&
        this.retention.purgeJournalPath !== null;
      if (!captureOk) {
        await this.abortCopyAndDiscard(
          job,
          evidence,
          snapshot.attempts,
          'capture_disabled',
        );
        return;
      }
      const published = await this.repo.publishAvailable({
        evidenceId: evidence.id,
        attemptId: winner.id,
        jobId: job.id,
        generation: job.generation,
        sha256: winner.sha256,
        contentType: winner.contentType,
        sizeBytes: winner.sizeBytes,
        captureEnabled: this.retention.captureEnabled,
        configAllowed: captureOk,
      });
      if (!published) {
        const current = await this.repo.transaction((client) =>
          this.repo.findEvidenceById(client, evidence.id),
        );
        if (!current || current.status !== 'pending') {
          await this.finishSucceeded(job);
        } else {
          await this.scheduleRetry(job, 'publish_pending');
        }
      }
      return;
    }

    if (
      job.attempts >= this.retention.copyMaxAttempts ||
      snapshot.attempts.length >= this.retention.copyMaxAttempts
    ) {
      await this.failCopyNotRetained(job, 'copy_failed');
      return;
    }
    if (!evidence.sourceKey) {
      await this.failCopyNotRetained(job, 'source_missing');
      return;
    }
    const claimed = await this.repo.transaction((client) =>
      this.repo.isSourceDeleteClaimed(
        client,
        evidence.sourceStore,
        evidence.sourceKey!,
      ),
    );
    if (claimed) {
      await this.failCopyNotRetained(job, 'source_missing');
      return;
    }

    const newKey = `admin-retained/${randomBytes(32).toString('hex')}`;
    const sourceKey = evidence.sourceKey;
    const createdAttempt = await this.repo.reserveAttemptForJob({
      evidenceId: evidence.id,
      sourceStore: evidence.sourceStore,
      sourceKey,
      jobId: job.id,
      generation: job.generation,
      objectKey: newKey,
    });
    if (!createdAttempt) {
      const claimedNow = await this.repo.transaction((client) =>
        this.repo.isSourceDeleteClaimed(
          client,
          evidence.sourceStore,
          sourceKey,
        ),
      );
      if (claimedNow) await this.failCopyNotRetained(job, 'source_missing');
      else await this.scheduleRetry(job, 'state_changed');
      return;
    }
    const attempt = createdAttempt;
    let source;
    try {
      source = await storage.readSource(sourceKey, {
        kind: evidence.kind,
        contentType: evidence.contentType,
        size: evidence.sizeBytes,
      });
    } catch (error) {
      const reason = this.sourceFailureReason(error);
      await this.repo.transaction((client) =>
        this.repo.markAttemptFailed(client, attempt.id, {
          sendState: 'failed',
          reconcileState: 'missing',
        }),
      );
      if (reason === 'transient') {
        await this.scheduleRetry(job, 'storage_transient');
      } else {
        await this.failCopyNotRetained(job, reason);
      }
      return;
    }
    const prepared = await this.repo.prepareAttemptSend({
      jobId: job.id,
      generation: job.generation,
      evidenceId: evidence.id,
      attemptId: attempt.id,
      sourceStore: evidence.sourceStore,
      sourceKey,
      sha256: source.sha256,
      contentType: source.contentType,
      sizeBytes: source.size,
      leaseSeconds: this.retention.copyLeaseSeconds,
    });
    if (!prepared) {
      await this.repo.transaction((client) =>
        this.repo.markAttemptFailed(client, attempt.id, {
          sendState: 'failed',
          reconcileState: 'missing',
        }),
      );
      const claimedNow = await this.repo.transaction((client) =>
        this.repo.isSourceDeleteClaimed(
          client,
          evidence.sourceStore,
          sourceKey,
        ),
      );
      if (claimedNow) await this.failCopyNotRetained(job, 'source_missing');
      else await this.scheduleRetry(job, 'state_changed');
      return;
    }
    try {
      await storage.putFencedCopy(
        attempt.objectKey,
        source.body,
        source.contentType,
        source.sha256,
      );
    } catch (error) {
      const kind =
        error instanceof RetentionStorageError ? error.kind : 'transient';
      await this.repo.transaction((client) =>
        this.repo.markAttemptFailed(client, attempt.id, {
          sendState: 'ambiguous',
          reconcileState: 'uncertain',
        }),
      );
      await this.scheduleRetry(job, `put_${kind}`);
      return;
    }
    await this.repo.transaction((client) =>
      this.repo.markAttemptSent(client, attempt.id),
    );
    let destination;
    try {
      destination = await storage.readObject(attempt.objectKey);
    } catch {
      await this.scheduleRetry(job, 'verify_transient');
      return;
    }
    if (!destination || destination.tombstone) {
      await this.repo.transaction((client) =>
        this.repo.markAttemptFailed(client, attempt.id, {
          sendState: 'ambiguous',
          reconcileState: 'uncertain',
        }),
      );
      await this.scheduleRetry(job, 'verify_missing');
      return;
    }
    const destMetaSha = destination.metadata['fcmatch-sha256'];
    if (
      destination.sha256 === source.sha256 &&
      destination.size === source.size &&
      allowedContentType(destination.contentType) &&
      (!destMetaSha || destMetaSha === source.sha256)
    ) {
      await this.repo.transaction((client) =>
        this.repo.markAttemptVerified(client, attempt.id, {
          sha256: source.sha256,
          contentType: destination.contentType!,
          sizeBytes: destination.size,
        }),
      );
      const published = await this.repo.publishAvailable({
        evidenceId: evidence.id,
        attemptId: attempt.id,
        jobId: job.id,
        generation: job.generation,
        sha256: source.sha256,
        contentType: destination.contentType!,
        sizeBytes: destination.size,
        captureEnabled: this.retention.captureEnabled,
        configAllowed:
          this.retention.captureEnabled &&
          this.retention.retentionSeconds !== null &&
          this.retention.purgeJournalPath !== null,
      });
      if (!published) {
        const current = await this.repo.transaction((client) =>
          this.repo.findEvidenceById(client, evidence.id),
        );
        if (!current || current.status !== 'pending') {
          await this.finishSucceeded(job);
        } else {
          await this.scheduleRetry(job, 'publish_pending');
        }
      }
      return;
    }
    const fenced = await this.fenceAttemptAndRecord(
      evidence,
      attempt,
      'identity_unverifiable',
    );
    if (!fenced) {
      await this.scheduleRetry(job, 'fence_pending');
      return;
    }
    await this.failCopyNotRetained(job, 'identity_unverifiable');
  }

  private async processPurgeJob(job: JobLease): Promise<void> {
    const snapshot = await this.repo.transaction(async (client) => {
      const evidence = await this.repo.findEvidenceById(client, job.evidenceId);
      const attempts = evidence
        ? await this.repo.listAttempts(client, job.evidenceId)
        : [];
      return { evidence, attempts };
    });
    if (!snapshot.evidence) {
      await this.finishSucceeded(job);
      return;
    }
    const evidence = snapshot.evidence;
    if (
      evidence.status !== 'purge_pending' &&
      evidence.status !== 'not_retained'
    ) {
      await this.finishSucceeded(job);
      return;
    }
    if (!this.journal) {
      await this.scheduleRetry(job, 'journal_missing');
      return;
    }
    const reason: RetainedEvidenceReason =
      evidence.reason ??
      (evidence.status === 'purge_pending'
        ? 'retention_expired'
        : 'copy_failed');
    if (snapshot.attempts.length > 0 && !this.storage) {
      await this.scheduleRetry(job, 'storage_missing');
      return;
    }
    for (const attempt of snapshot.attempts) {
      const storage = this.storage!;
      let head;
      try {
        head = await storage.headObject(attempt.objectKey);
      } catch {
        await this.scheduleRetry(job, 'storage_transient');
        return;
      }
      if (!head || !head.tombstone || head.size !== 0) {
        try {
          await storage.fenceObject(attempt.objectKey);
        } catch {
          await this.scheduleRetry(job, 'purge_uncontrolled');
          return;
        }
      }
      // Orden WAL fuera de locks de PostgreSQL: 1) fence en S3, 2) journal+checkpoint idempotente, 3) tx corta en BD.
      await this.appendJournal({
        type: 'attempt_fenced',
        evidenceId: evidence.id,
        attemptId: attempt.id,
        store: 'retention',
        objectKey: attempt.objectKey,
        reason,
        recordedAt: this.now().toISOString(),
      });
      await this.repo.transaction(async (client) => {
        await this.repo.markAttemptFenced(client, attempt.id);
        await this.repo.recordPurgeMarkInTx(client, {
          evidenceId: evidence.id,
          attemptId: attempt.id,
          store: 'retention',
          markType: 'attempt',
          objectKey: attempt.objectKey,
          reason,
        });
      });
    }
    if (evidence.status === 'not_retained') {
      await this.finishSucceeded(job);
      return;
    }
    const renew = await this.repo.transaction((client) =>
      this.repo.renewJobLease(
        client,
        job.id,
        job.generation,
        this.retention.copyLeaseSeconds,
      ),
    );
    if (!renew) return;
    const readyCheck = await this.repo.transaction(async (client) => {
      const current = await this.repo.findEvidenceById(client, evidence.id);
      const unfenced = await this.repo.countUnfencedAttempts(
        client,
        evidence.id,
      );
      return {
        status: current?.status ?? null,
        unfenced,
      };
    });
    if (readyCheck.status !== 'purge_pending') {
      await this.finishSucceeded(job);
      return;
    }
    if (readyCheck.unfenced > 0) {
      await this.scheduleRetry(job, 'unfenced_attempts_pending');
      return;
    }
    const purgedAtIso = this.now().toISOString();
    // Registrar evidence_purged en el journal externo ANTES de la tx final (sin E/S de disco bajo locks PG).
    await this.appendJournal({
      type: 'evidence_purged',
      evidenceId: evidence.id,
      caseId: evidence.caseId,
      reason,
      purgedAt: purgedAtIso,
      recordedAt: purgedAtIso,
    });
    const finalized = await this.repo.finalizePurgeWithJob({
      evidenceId: evidence.id,
      jobId: job.id,
      generation: job.generation,
      attemptId: snapshot.attempts[0]?.id ?? null,
      reason,
    });
    if (!finalized.purged) {
      // Sin lease o cambio concurrente: otro ciclo reconcilia.
    }
  }

  /**
   * Procedimiento sintético de recuperación tras restaurar un respaldo anterior a purgas.
   * Debe ejecutarse con captura y acceso suspendidos, sin tráfico. Exige un anclaje
   * independiente esperado (minSeq + headHash), verifica el checkpoint HMAC del journal
   * y contrasta marcas existentes en BD antes de permitir lectura.
   */
  async reconcileAfterRestore(
    expectedAnchor?: PurgeJournalExpectedAnchor,
  ): Promise<{
    readonly ok: boolean;
    readonly reason?: string;
    readonly accessClosed: boolean;
    readonly failedClosed: number;
    readonly appliedEvidence: number;
    readonly fencedKeys: number;
  }> {
    if (this.retention.captureEnabled || this.retention.accessEnabled) {
      return {
        ok: false,
        reason: 'features_must_be_disabled',
        accessClosed: true,
        failedClosed: 0,
        appliedEvidence: 0,
        fencedKeys: 0,
      };
    }
    const failClosed = async (): Promise<number> => {
      try {
        return await this.repo.transaction((client) =>
          this.repo.forceFailClosedAccessInTx(client, {
            reason: 'restored_backup',
          }),
        );
      } catch {
        return 0;
      }
    };
    if (!this.journal) {
      const failedClosed = await failClosed();
      return {
        ok: false,
        reason: 'journal_unconfigured',
        accessClosed: true,
        failedClosed,
        appliedEvidence: 0,
        fencedKeys: 0,
      };
    }
    if (!expectedAnchor) {
      const failedClosed = await failClosed();
      return {
        ok: false,
        reason: 'anchor_required',
        accessClosed: true,
        failedClosed,
        appliedEvidence: 0,
        fencedKeys: 0,
      };
    }
    const read = await this.journal.readAll(expectedAnchor);
    if (!read.ok) {
      const failedClosed = await failClosed();
      return {
        ok: false,
        reason: read.reason,
        accessClosed: true,
        failedClosed,
        appliedEvidence: 0,
        fencedKeys: 0,
      };
    }
    for (const entry of read.entries) {
      const payload = entry.payload;
      const ids = [payload.evidenceId];
      if (payload.type === 'attempt_fenced') ids.push(payload.attemptId);
      if (payload.type === 'evidence_purged') ids.push(payload.caseId);
      if (ids.some((id) => !isUuid(id))) {
        const failedClosed = await failClosed();
        return {
          ok: false,
          reason: 'invalid_entry_id',
          accessClosed: true,
          failedClosed,
          appliedEvidence: 0,
          fencedKeys: 0,
        };
      }
    }
    const evidencePurgedEntries = read.entries.filter(
      (entry) => entry.payload.type === 'evidence_purged',
    ) as Array<{
      readonly payload: Extract<
        PurgeJournalPayload,
        { type: 'evidence_purged' }
      >;
    }>;
    const attemptEntries = read.entries.filter(
      (entry) => entry.payload.type === 'attempt_fenced',
    ) as Array<{
      readonly payload: Extract<
        PurgeJournalPayload,
        { type: 'attempt_fenced' }
      >;
    }>;

    // Contraste contra marcas existentes en la BD restaurada: si la BD ya registra purgas
    // ausentes del journal, el journal+checkpoint está obsoleto o truncado -> fail-closed.
    const dbState = await this.repo.transaction((client) =>
      this.repo.listPurgeMarksAndPurgedIdsInTx(client),
    );
    const journalPurgedSet = new Set(
      evidencePurgedEntries.map((entry) => entry.payload.evidenceId),
    );
    const journalAttemptKeySet = new Set(
      attemptEntries.map(
        (entry) => `${entry.payload.evidenceId}:${entry.payload.objectKey}`,
      ),
    );
    const missingPurgedInJournal =
      dbState.purgedEvidenceIds.some((id) => !journalPurgedSet.has(id)) ||
      dbState.evidenceMarkIds.some((id) => !journalPurgedSet.has(id)) ||
      dbState.attemptMarkKeys.some(
        (mark) =>
          !journalAttemptKeySet.has(`${mark.evidenceId}:${mark.objectKey}`),
      );
    if (missingPurgedInJournal) {
      const failedClosed = await failClosed();
      return {
        ok: false,
        reason: 'journal_behind_db',
        accessClosed: true,
        failedClosed,
        appliedEvidence: 0,
        fencedKeys: 0,
      };
    }

    const touchedIds = [
      ...new Set([
        ...evidencePurgedEntries.map((e) => e.payload.evidenceId),
        ...attemptEntries.map((e) => e.payload.evidenceId),
      ]),
    ];
    const { restoredRows, restoredAttempts } = await this.repo.transaction(
      async (client) => {
        const rows = await this.repo.listJournalApplicableEvidence(
          client,
          touchedIds,
        );
        const attempts = await this.repo.listAttemptsForEvidences(
          client,
          rows.map((r) => r.id),
        );
        return { restoredRows: rows, restoredAttempts: attempts };
      },
    );
    const keysToFence = new Map<
      string,
      { evidenceId: string; attemptId: string | null }
    >();
    for (const attempt of restoredAttempts) {
      keysToFence.set(attempt.objectKey, {
        evidenceId: attempt.evidenceId,
        attemptId: attempt.id,
      });
    }
    for (const entry of attemptEntries) {
      keysToFence.set(entry.payload.objectKey, {
        evidenceId: entry.payload.evidenceId,
        attemptId: entry.payload.attemptId,
      });
    }
    const purgedReasons = new Map<string, RetainedEvidenceReason>();
    for (const entry of evidencePurgedEntries) {
      purgedReasons.set(
        entry.payload.evidenceId,
        entry.payload.reason as RetainedEvidenceReason,
      );
    }
    let fencedKeys = 0;
    if (keysToFence.size > 0) {
      if (!this.storage) {
        const failedClosed = await failClosed();
        return {
          ok: false,
          reason: 'storage_unavailable',
          accessClosed: true,
          failedClosed,
          appliedEvidence: 0,
          fencedKeys: 0,
        };
      }
      for (const [key] of keysToFence) {
        try {
          await this.storage.fenceObject(key);
        } catch {
          const failedClosed = await failClosed();
          return {
            ok: false,
            reason: 'fence_failed',
            accessClosed: true,
            failedClosed,
            appliedEvidence: 0,
            fencedKeys,
          };
        }
        fencedKeys += 1;
      }
    }
    let appliedEvidence = 0;
    await this.repo.transaction(async (client) => {
      for (const attempt of restoredAttempts) {
        const evidenceRow = restoredRows.find(
          (row) => row.id === attempt.evidenceId,
        );
        if (!evidenceRow) continue;
        await this.repo.markAttemptFenced(client, attempt.id);
        await this.repo.recordPurgeMarkInTx(client, {
          evidenceId: attempt.evidenceId,
          attemptId: attempt.id,
          store: 'retention',
          markType: 'attempt',
          objectKey: attempt.objectKey,
          reason: purgedReasons.get(attempt.evidenceId) ?? 'restored_backup',
        });
      }
      for (const [evidenceId, reason] of purgedReasons) {
        const changed = await this.repo.markRestoredEvidencePurgedInTx(client, {
          evidenceId,
          reason,
        });
        if (changed) {
          appliedEvidence += 1;
          await this.repo.recordPurgeMarkInTx(client, {
            evidenceId,
            attemptId: null,
            store: 'retention',
            markType: 'evidence',
            objectKey: evidenceId,
            reason,
          });
        }
      }
    });
    for (const evidenceId of purgedReasons.keys()) {
      const row = await this.repo.transaction((client) =>
        this.repo.findEvidenceById(client, evidenceId),
      );
      if (row && row.status === 'available') {
        const failedClosed = await failClosed();
        return {
          ok: false,
          reason: 'denial_unverified',
          accessClosed: true,
          failedClosed,
          appliedEvidence,
          fencedKeys,
        };
      }
    }
    return {
      ok: true,
      accessClosed: false,
      failedClosed: 0,
      appliedEvidence,
      fencedKeys,
    };
  }
}
