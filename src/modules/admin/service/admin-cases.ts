import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { ApiError } from '../../../shared/errors/api-error.js';
import type { AdminAuthConfig } from '../../../shared/config/admin-auth.js';
import type { AdminBrowserContext } from '../../../shared/types/admin-browser-context.js';
import type { AvatarStorage } from '../../../shared/storage/avatars.js';
import { parseDto } from '../../../shared/utils/parse-dto.js';
import { contentVersionHash } from '../../safety/service/content-moderation.js';
import type { AdminAuthService } from './admin-auth.js';
import type { AdminAuditService } from './admin-audit.js';
import type { AdminMeasuresService } from './admin-measures.js';
import type { AdminEvidenceService } from './admin-evidence.js';
import { formatMeasureRef } from '../dto/admin-measures.js';
import {
  ADMIN_DEFAULT_LIMIT,
  ADMIN_SUBLIST_DEFAULT_LIMIT,
  closeAdminCaseBody,
  decodeAdminCursor,
  encodeAdminCursor,
  formatCaseRef,
  listAdminCaseHistoryQuery,
  listAdminCasesQuery,
  listAdminRelatedReportsQuery,
  opaqueReporterRef,
  parseCaseNumberQuery,
  parseIfMatchVersion,
  reopenAdminCaseBody,
  startAdminCaseReviewBody,
} from '../dto/admin-queries.js';
import {
  AdminCasesRepository,
  type AdminSafetyCaseDetailRow,
  type AdminSafetyCaseListRow,
  type ProjectSafetyReportInput,
} from '../repository/admin-cases.js';

const CASES_CURSOR_DOMAIN = 'admin_cases:v1';
const CASE_HISTORY_CURSOR_DOMAIN = 'admin_case_history:v1';

const tsIdCursorSchema = z.strictObject({
  ts: z.string().min(10).max(64),
  id: z.uuid(),
});

export interface AdminUserSummaryRefDto {
  readonly id: string;
  readonly publicId: string;
  readonly publicNumber: string;
  readonly username: string;
  readonly avatarUrl: string | null;
}

export async function safeAvatarUrl(
  storage: AvatarStorage | null,
  avatarKey: string | null | undefined,
): Promise<string | null> {
  if (!storage || !avatarKey) return null;
  try {
    const signed = await storage.sign(avatarKey);
    return signed.url;
  } catch {
    return null;
  }
}

function asStringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function asIntOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) ? value : null;
}

export class AdminCasesService {
  private measures?: AdminMeasuresService;
  private evidence?: AdminEvidenceService;

  constructor(
    private readonly repo: AdminCasesRepository,
    private readonly adminAuth: AdminAuthService,
    private readonly audit: AdminAuditService,
    private readonly config: AdminAuthConfig,
    private readonly avatarStorage: AvatarStorage | null,
    measures?: AdminMeasuresService,
  ) {
    if (measures) this.measures = measures;
  }

  setMeasuresService(measures: AdminMeasuresService): void {
    this.measures = measures;
  }

  setEvidenceService(evidence: AdminEvidenceService): void {
    this.evidence = evidence;
  }

  async verifyCaseExists(client: PoolClient, caseId: string): Promise<boolean> {
    return this.repo.exists(client, caseId);
  }

  /**
   * Puerto invocado desde SafetyService dentro de la transacción de POST /api/v1/reports.
   * Usa SAVEPOINT y lock_timeout acotado para no degradar jamás la recepción ordinaria.
   */
  async projectFromSafetyReportInTx(
    client: PoolClient,
    report: ProjectSafetyReportInput,
  ): Promise<void> {
    const prevTimeoutRes = await client
      .query<{ setting: string }>(
        "SELECT current_setting('lock_timeout') AS setting",
      )
      .catch(() => null);
    const prevTimeout = prevTimeoutRes?.rows[0]?.setting;
    let projectedCaseId: string | null = null;
    let projected = false;
    await client.query('SAVEPOINT admin_case_projection');
    try {
      await client.query("SET LOCAL lock_timeout = '1500ms'");
      const result = await this.repo.projectReportInTx(client, report, 'live');
      projectedCaseId = result.caseId;
      projected = result.inserted;
      if (prevTimeout) {
        await client.query('SELECT set_config($1, $2, true)', [
          'lock_timeout',
          prevTimeout,
        ]);
      } else {
        await client.query('RESET lock_timeout');
      }
      await client.query('RELEASE SAVEPOINT admin_case_projection');
    } catch {
      await client
        .query('ROLLBACK TO SAVEPOINT admin_case_projection')
        .catch(() => undefined);
      await client
        .query('RELEASE SAVEPOINT admin_case_projection')
        .catch(() => undefined);
      console.error(
        'No se pudo proyectar el expediente administrativo en vivo; se reconciliará en segundo plano.',
      );
    }
    if (
      projected &&
      projectedCaseId &&
      report.retentionCandidate &&
      this.evidence
    ) {
      await client.query('SAVEPOINT admin_evidence_capture');
      try {
        await client.query("SET LOCAL lock_timeout = '1500ms'");
        await this.evidence.captureIntentInTx(
          client,
          projectedCaseId,
          report.retentionCandidate,
        );
        if (prevTimeout) {
          await client.query('SELECT set_config($1, $2, true)', [
            'lock_timeout',
            prevTimeout,
          ]);
        } else {
          await client.query('RESET lock_timeout');
        }
        await client.query('RELEASE SAVEPOINT admin_evidence_capture');
      } catch {
        await client
          .query('ROLLBACK TO SAVEPOINT admin_evidence_capture')
          .catch(() => undefined);
        await client
          .query('RELEASE SAVEPOINT admin_evidence_capture')
          .catch(() => undefined);
        if (prevTimeout) {
          await client
            .query('SELECT set_config($1, $2, true)', [
              'lock_timeout',
              prevTimeout,
            ])
            .catch(() => undefined);
        } else {
          await client.query('RESET lock_timeout').catch(() => undefined);
        }
        console.error(
          'No se pudo registrar la intención de conservación de evidencia; la denuncia se conserva con metadatos.',
        );
      }
    }
  }

  async reconcileMissingCases(): Promise<number> {
    return this.repo.reconcileMissingCases(100);
  }

  private async toSummary(row: AdminSafetyCaseListRow) {
    const reportedUser: AdminUserSummaryRefDto | null =
      row.reportedUserId &&
      row.reportedUserPublicId &&
      row.reportedUserPublicNumber &&
      row.reportedUserUsername
        ? {
            id: row.reportedUserId,
            publicId: row.reportedUserPublicId,
            publicNumber: row.reportedUserPublicNumber,
            username: row.reportedUserUsername,
            avatarUrl: await safeAvatarUrl(
              this.avatarStorage,
              row.reportedUserAvatarKey,
            ),
          }
        : null;

    return {
      id: row.id,
      caseRef: formatCaseRef(row.caseNumber),
      status: row.status,
      version: row.version,
      projectionSource: row.projectionSource,
      targetType: row.targetType,
      category: row.category,
      reportedUser,
      tournamentId: row.tournamentId,
      tournamentName: row.tournamentName,
      matchId: row.matchId,
      resolutionOutcome: row.resolutionOutcome,
      reopenedCount: row.reopenedCount,
      reportCreatedAt: row.reportCreatedAt,
      lastTransitionAt: row.lastTransitionAt,
    };
  }

  private async toDetail(client: PoolClient, row: AdminSafetyCaseDetailRow) {
    const summary = await this.toSummary(row);
    const snap = row.contextSnapshot ?? {};

    // Proyección explícita del snapshot inmutable: NUNCA exponer avatarKeyRef ni objectKeyRef.
    const reportedSnapshot = {
      targetType: row.targetType,
      contentVersion: row.contentVersion,
      username: asStringOrNull(snap['username']),
      publicNumber:
        snap['publicNumber'] !== undefined && snap['publicNumber'] !== null
          ? String(snap['publicNumber'])
          : null,
      leagueName: asStringOrNull(snap['leagueName']),
      hasAvatarSnapshot: Boolean(asStringOrNull(snap['avatarKeyRef'])),
      tournamentName: asStringOrNull(snap['name']),
      tournamentDescription: asStringOrNull(snap['description']),
      tournamentStatus: asStringOrNull(snap['status']),
      evidenceId: asStringOrNull(snap['evidenceId']),
      evidenceContentType: asStringOrNull(snap['contentType']),
      evidenceSize: asIntOrNull(snap['size']),
      evidenceUploadedAt: asStringOrNull(snap['uploadedAt']),
    };

    const currentResource = this.computeCurrentResource(row);
    const contentModeration = this.measures
      ? await this.measures.inspectCaseContentModerationInTx(client, {
          caseId: row.id,
          caseStatus: row.status,
          targetType: row.targetType,
          reportedUserId: row.reportedUserId,
          tournamentId: row.tournamentId,
          contextSnapshot: snap,
          liveUserExists: row.liveUserExists,
          liveLeagueName: row.liveLeagueName,
          liveAvatarKey: row.liveAvatarKey,
          liveTournamentExists: row.liveTournamentExists,
          liveTournamentName: row.liveTournamentName,
          liveTournamentDescription: row.liveTournamentDescription,
        })
      : {
          supported: false,
          unsupportedReason: 'Moderación de contenido no habilitada.',
          hideableScopes: [],
          activeHides: [],
        };

    return {
      ...summary,
      targetId: row.targetId,
      detail: row.detail,
      reporterRef: opaqueReporterRef(
        this.config.abuseSecret,
        row.reporterUserId,
      ),
      reportedSnapshot,
      currentResource,
      resolutionReason: row.resolutionReason,
      linkedMeasureId: row.linkedMeasureId,
      linkedMeasureRef: row.linkedMeasureNumber
        ? formatMeasureRef(row.linkedMeasureNumber)
        : null,
      linkedMeasuresCount: row.linkedMeasuresCount,
      contentModeration,
      retainedEvidence: this.evidence
        ? await this.evidence.getCaseRetainedEvidence(client, {
            caseId: row.id,
            targetType: row.targetType,
          })
        : null,
      closedAt: row.closedAt,
    };
  }

  private computeCurrentResource(row: AdminSafetyCaseDetailRow): {
    exists: boolean;
    contentChanged: boolean | null;
    currentSummary: string | null;
    evidenceAvailability:
      'available_in_match' | 'deleted_by_lifecycle' | 'not_applicable' | null;
  } {
    if (
      row.targetType === 'user' ||
      row.targetType === 'profile' ||
      row.targetType === 'avatar'
    ) {
      if (!row.liveUserExists) {
        return {
          exists: false,
          contentChanged: true,
          currentSummary: null,
          evidenceAvailability: 'not_applicable',
        };
      }
      const liveHash =
        row.targetType === 'user'
          ? contentVersionHash({
              v: 1,
              targetType: 'user',
              targetId: row.reportedUserId,
              username: row.liveUsername,
              publicNumber: row.reportedUserPublicNumber ?? null,
            })
          : row.targetType === 'profile'
            ? contentVersionHash({
                v: 1,
                targetType: 'profile',
                targetId: row.reportedUserId,
                username: row.liveUsername,
                leagueName: row.liveLeagueName,
                avatarKey: row.liveAvatarKey,
              })
            : contentVersionHash({
                v: 1,
                targetType: 'avatar',
                targetId: row.reportedUserId,
                avatarKey: row.liveAvatarKey,
              });
      const currentSummary =
        row.targetType === 'avatar'
          ? row.liveAvatarKey
            ? 'Avatar activo configurado'
            : 'Sin avatar activo'
          : row.liveLeagueName
            ? `${row.liveUsername ?? ''} · ${row.liveLeagueName}`
            : (row.liveUsername ?? null);
      return {
        exists: true,
        contentChanged: liveHash !== row.contentVersion,
        currentSummary,
        evidenceAvailability: 'not_applicable',
      };
    }

    if (
      row.targetType === 'tournament_name' ||
      row.targetType === 'tournament_description'
    ) {
      if (!row.liveTournamentExists) {
        return {
          exists: false,
          contentChanged: true,
          currentSummary: null,
          evidenceAvailability: 'not_applicable',
        };
      }
      const value =
        row.targetType === 'tournament_name'
          ? row.liveTournamentName
          : row.liveTournamentDescription;
      const liveHash = contentVersionHash({
        v: 1,
        targetType: row.targetType,
        tournamentId: row.tournamentId,
        value,
      });
      return {
        exists: true,
        contentChanged: liveHash !== row.contentVersion,
        currentSummary: value,
        evidenceAvailability: 'not_applicable',
      };
    }

    // match_evidence: solo metadatos y disponibilidad en BD, sin URL firmada en Etapa 2.
    if (!row.liveEvidenceExists) {
      return {
        exists: false,
        contentChanged: null,
        currentSummary: 'Registro de evidencia no disponible',
        evidenceAvailability: 'deleted_by_lifecycle',
      };
    }
    const deleted = row.liveEvidenceDeletedAt !== null;
    return {
      exists: !deleted,
      contentChanged: false,
      currentSummary: deleted
        ? 'Eliminada por el ciclo ordinario del torneo'
        : 'Conservada en el ciclo ordinario del partido',
      evidenceAvailability: deleted
        ? 'deleted_by_lifecycle'
        : 'available_in_match',
    };
  }

  async list(
    access: string,
    context: AdminBrowserContext,
    rawQuery: unknown,
    scopeOverride?: {
      reportedUserId?: string;
      tournamentId?: string;
      defaultLimit?: number;
      verifyParent?: (client: PoolClient) => Promise<void>;
    },
  ) {
    return this.adminAuth.authorized(
      access,
      context,
      async (client, owner) => {
        if (scopeOverride?.verifyParent) {
          await scopeOverride.verifyParent(client);
        }

        const parsed = scopeOverride
          ? {
              ...parseDto(listAdminRelatedReportsQuery, rawQuery),
              q: undefined,
              category: undefined,
              targetType: undefined,
              from: undefined,
              to: undefined,
              sortBy: 'createdAt' as const,
              sortDir: 'desc' as const,
            }
          : parseDto(listAdminCasesQuery, rawQuery);

        const limit =
          parsed.limit ?? scopeOverride?.defaultLimit ?? ADMIN_DEFAULT_LIMIT;
        const isCursor = parsed.cursor !== undefined;
        const page = isCursor ? null : (parsed.page ?? 1);

        let caseNumber: number | null = null;
        let impossibleSearch = false;
        if (parsed.q) {
          caseNumber = parseCaseNumberQuery(parsed.q);
          if (caseNumber === null) impossibleSearch = true;
        }

        const cursorScope = {
          adminId: owner.id,
          q: parsed.q ?? null,
          status: parsed.status,
          category: parsed.category ?? null,
          targetType: parsed.targetType ?? null,
          reportedUserId: scopeOverride?.reportedUserId ?? null,
          tournamentId: scopeOverride?.tournamentId ?? null,
          from: parsed.from?.toISOString() ?? null,
          to: parsed.to?.toISOString() ?? null,
          sortBy: parsed.sortBy,
          sortDir: parsed.sortDir,
        };

        const afterCursor = parsed.cursor
          ? decodeAdminCursor(
              this.config.csrfSecret,
              CASES_CURSOR_DOMAIN,
              parsed.cursor,
              cursorScope,
              tsIdCursorSchema,
            )
          : undefined;

        const { rows, total } = await this.repo.listCases(client, {
          caseNumber,
          impossibleSearch,
          status: parsed.status,
          ...(parsed.category ? { category: parsed.category } : {}),
          ...(parsed.targetType ? { targetType: parsed.targetType } : {}),
          ...(scopeOverride?.reportedUserId
            ? { reportedUserId: scopeOverride.reportedUserId }
            : {}),
          ...(scopeOverride?.tournamentId
            ? { tournamentId: scopeOverride.tournamentId }
            : {}),
          ...(parsed.from ? { from: parsed.from } : {}),
          ...(parsed.to ? { to: parsed.to } : {}),
          sortBy: parsed.sortBy,
          sortDir: parsed.sortDir,
          limit,
          ...(page !== null ? { page } : {}),
          ...(afterCursor ? { afterCursor } : {}),
        });

        const hasNext = rows.length > limit;
        const pageRows = hasNext ? rows.slice(0, limit) : rows;
        const last = pageRows[pageRows.length - 1];
        const nextCursor =
          hasNext && last
            ? encodeAdminCursor(
                this.config.csrfSecret,
                CASES_CURSOR_DOMAIN,
                cursorScope,
                { ts: last.sortTs, id: last.id },
              )
            : null;

        const items = await Promise.all(
          pageRows.map((row) => this.toSummary(row)),
        );

        return {
          mode: isCursor ? ('cursor' as const) : ('page' as const),
          limit,
          total,
          page,
          totalPages: total !== null ? Math.ceil(total / limit) : null,
          nextCursor,
          hasNext,
          items,
        };
      },
      {
        readOnly: true,
        extendIdle: true,
        requiredCapability: 'admin.reports.read',
      },
    );
  }

  async listForUser(
    access: string,
    context: AdminBrowserContext,
    userId: string,
    rawQuery: unknown,
    verifyUserExists: (client: PoolClient, id: string) => Promise<boolean>,
  ) {
    return this.list(access, context, rawQuery, {
      reportedUserId: userId,
      defaultLimit: ADMIN_SUBLIST_DEFAULT_LIMIT,
      verifyParent: async (client) => {
        if (!(await verifyUserExists(client, userId))) {
          throw new ApiError(404, 'NOT_FOUND', 'Usuario no encontrado.');
        }
      },
    });
  }

  async listForTournament(
    access: string,
    context: AdminBrowserContext,
    tournamentId: string,
    rawQuery: unknown,
    verifyTournamentExists: (
      client: PoolClient,
      id: string,
    ) => Promise<boolean>,
  ) {
    return this.list(access, context, rawQuery, {
      tournamentId,
      defaultLimit: ADMIN_SUBLIST_DEFAULT_LIMIT,
      verifyParent: async (client) => {
        if (!(await verifyTournamentExists(client, tournamentId))) {
          throw new ApiError(404, 'NOT_FOUND', 'Torneo no encontrado.');
        }
      },
    });
  }

  async getDetail(
    access: string,
    context: AdminBrowserContext,
    caseId: string,
  ) {
    return this.adminAuth.authorized(
      access,
      context,
      async (client) => {
        const row = await this.repo.findDetail(client, caseId);
        if (!row) {
          throw new ApiError(404, 'NOT_FOUND', 'Expediente no encontrado.');
        }
        return this.toDetail(client, row);
      },
      {
        readOnly: true,
        extendIdle: true,
        requiredCapability: 'admin.reports.read',
      },
    );
  }

  async listHistory(
    access: string,
    context: AdminBrowserContext,
    caseId: string,
    rawQuery: unknown,
  ) {
    return this.adminAuth.authorized(
      access,
      context,
      async (client, owner) => {
        const query = parseDto(listAdminCaseHistoryQuery, rawQuery);
        const limit = query.limit ?? ADMIN_DEFAULT_LIMIT;
        const exists = await this.repo.exists(client, caseId);
        if (!exists) {
          throw new ApiError(404, 'NOT_FOUND', 'Expediente no encontrado.');
        }
        const scope = { adminId: owner.id, caseId };
        const after = query.cursor
          ? decodeAdminCursor(
              this.config.csrfSecret,
              CASE_HISTORY_CURSOR_DOMAIN,
              query.cursor,
              scope,
              tsIdCursorSchema,
            )
          : undefined;

        const rows = await this.repo.listHistory(client, caseId, {
          limit,
          ...(after ? { after: { createdAt: after.ts, id: after.id } } : {}),
        });
        const hasNext = rows.length > limit;
        const pageRows = hasNext ? rows.slice(0, limit) : rows;
        const last = pageRows[pageRows.length - 1];
        const nextCursor =
          hasNext && last
            ? encodeAdminCursor(
                this.config.csrfSecret,
                CASE_HISTORY_CURSOR_DOMAIN,
                scope,
                { ts: last.createdAt, id: last.id },
              )
            : null;

        return {
          limit,
          nextCursor,
          hasNext,
          items: pageRows.map((ev) => ({
            id: ev.id,
            eventType: ev.eventType,
            fromStatus: ev.fromStatus,
            toStatus: ev.toStatus,
            versionAfter: ev.versionAfter,
            resolutionOutcome: ev.resolutionOutcome,
            reason: ev.reason,
            linkedMeasureId: ev.linkedMeasureId,
            linkedMeasureRef: ev.linkedMeasureNumber
              ? formatMeasureRef(ev.linkedMeasureNumber)
              : null,
            actorType: ev.actorType,
            createdAt: ev.createdAt,
          })),
        };
      },
      {
        readOnly: true,
        extendIdle: true,
        requiredCapability: 'admin.reports.read',
      },
    );
  }

  private assertVersionMatch(
    bodyVersion: number,
    ifMatchHeader: string | undefined,
  ): number {
    const headerVersion = parseIfMatchVersion(ifMatchHeader);
    if (headerVersion !== undefined && headerVersion !== bodyVersion) {
      throw new ApiError(
        422,
        'VALIDATION_ERROR',
        'La versión en If-Match no coincide con expectedVersion.',
      );
    }
    return bodyVersion;
  }

  async startReview(
    access: string,
    context: AdminBrowserContext,
    caseId: string,
    rawBody: unknown,
    ifMatchHeader?: string,
  ) {
    const correlationId = randomUUID();

    return this.adminAuth.authorized(
      access,
      context,
      async (client, owner) => {
        const body = parseDto(startAdminCaseReviewBody, rawBody);
        const expectedVersion = this.assertVersionMatch(
          body.expectedVersion,
          ifMatchHeader,
        );
        const locked = await this.repo.lockCase(client, caseId);
        if (!locked) {
          throw new ApiError(404, 'NOT_FOUND', 'Expediente no encontrado.');
        }
        if (
          locked.version !== expectedVersion ||
          locked.status !== 'received'
        ) {
          throw new ApiError(
            409,
            'CASE_VERSION_CONFLICT',
            'El expediente fue actualizado por otra operación. Recarga para ver su estado actual.',
            [
              {
                currentVersion: locked.version,
                currentStatus: locked.status,
              },
            ],
          );
        }

        const nextVersion = locked.version + 1;
        await this.repo.transitionToInReview(client, {
          caseId: locked.id,
          fromStatus: 'received',
          nextVersion,
          nextReopenedCount: locked.reopened_count,
          adminId: owner.id,
          reason: null,
          correlationId,
        });

        await this.audit.record(client, {
          actorType: 'owner',
          actorAdminId: owner.id,
          action: 'safety_case_review_started',
          resourceType: 'safety_case',
          resourceId: locked.id,
          caseId: locked.id,
          outcome: 'success',
          correlationId,
          metadata: {
            caseRef: formatCaseRef(locked.case_number),
            fromStatus: 'received',
            toStatus: 'in_review',
            versionAfter: nextVersion,
          },
        });

        const updated = await this.repo.findDetail(client, locked.id);
        return this.toDetail(client, updated!);
      },
      {
        readOnly: false,
        extendIdle: true,
        requiredCapability: 'admin.reports.review',
      },
    );
  }

  async closeCase(
    access: string,
    context: AdminBrowserContext,
    caseId: string,
    rawBody: unknown,
    ifMatchHeader?: string,
  ) {
    const correlationId = randomUUID();

    return this.adminAuth.authorized(
      access,
      context,
      async (client, owner) => {
        const body = parseDto(closeAdminCaseBody, rawBody);
        const expectedVersion = this.assertVersionMatch(
          body.expectedVersion,
          ifMatchHeader,
        );
        if (body.outcome === 'measure_applied' && !this.measures) {
          throw new ApiError(
            409,
            'FEATURE_NOT_ENABLED',
            'El cierre vinculado a una medida sancionadora o de contenido aún no está habilitado.',
          );
        }
        const locked = await this.repo.lockCase(client, caseId);
        if (!locked) {
          throw new ApiError(404, 'NOT_FOUND', 'Expediente no encontrado.');
        }
        if (
          locked.version !== expectedVersion ||
          locked.status !== 'in_review'
        ) {
          throw new ApiError(
            409,
            'CASE_VERSION_CONFLICT',
            'El expediente no se encuentra en revisión o su versión cambió. Recarga para continuar.',
            [
              {
                currentVersion: locked.version,
                currentStatus: locked.status,
              },
            ],
          );
        }

        let linkedMeasure: { id: string; measureRef: string } | null = null;
        if (body.outcome === 'measure_applied') {
          linkedMeasure = await this.measures!.verifyMeasureForCaseCloseInTx(
            client,
            locked.id,
            body.linkedMeasureId!,
            {
              reportedUserId: locked.reported_user_id,
              tournamentId: locked.tournament_id,
            },
          );
        }

        const nextVersion = locked.version + 1;
        await this.repo.transitionToClosed(client, {
          caseId: locked.id,
          nextVersion,
          outcome: body.outcome,
          reason: body.reason,
          linkedMeasureId: linkedMeasure?.id ?? null,
          adminId: owner.id,
          correlationId,
        });

        await this.audit.record(client, {
          actorType: 'owner',
          actorAdminId: owner.id,
          action: 'safety_case_closed',
          resourceType: 'safety_case',
          resourceId: locked.id,
          caseId: locked.id,
          outcome: 'success',
          reason: body.reason,
          correlationId,
          metadata: {
            caseRef: formatCaseRef(locked.case_number),
            fromStatus: 'in_review',
            toStatus: 'closed',
            versionAfter: nextVersion,
            resolutionOutcome: body.outcome,
            ...(linkedMeasure
              ? {
                  linkedMeasureId: linkedMeasure.id,
                  linkedMeasureRef: linkedMeasure.measureRef,
                }
              : {}),
          },
        });

        const updated = await this.repo.findDetail(client, locked.id);
        return this.toDetail(client, updated!);
      },
      {
        readOnly: false,
        extendIdle: true,
        requiredCapability: 'admin.reports.review',
      },
    );
  }

  async reopenCase(
    access: string,
    context: AdminBrowserContext,
    caseId: string,
    rawBody: unknown,
    ifMatchHeader?: string,
  ) {
    const correlationId = randomUUID();

    return this.adminAuth.authorized(
      access,
      context,
      async (client, owner) => {
        const body = parseDto(reopenAdminCaseBody, rawBody);
        const expectedVersion = this.assertVersionMatch(
          body.expectedVersion,
          ifMatchHeader,
        );
        const locked = await this.repo.lockCase(client, caseId);
        if (!locked) {
          throw new ApiError(404, 'NOT_FOUND', 'Expediente no encontrado.');
        }
        if (locked.version !== expectedVersion || locked.status !== 'closed') {
          throw new ApiError(
            409,
            'CASE_VERSION_CONFLICT',
            'El expediente no está cerrado o su versión cambió. Recarga para continuar.',
            [
              {
                currentVersion: locked.version,
                currentStatus: locked.status,
              },
            ],
          );
        }

        const nextVersion = locked.version + 1;
        const nextReopenedCount = locked.reopened_count + 1;
        await this.repo.transitionToInReview(client, {
          caseId: locked.id,
          fromStatus: 'closed',
          nextVersion,
          nextReopenedCount,
          adminId: owner.id,
          reason: body.reason,
          correlationId,
        });

        await this.audit.record(client, {
          actorType: 'owner',
          actorAdminId: owner.id,
          action: 'safety_case_reopened',
          resourceType: 'safety_case',
          resourceId: locked.id,
          caseId: locked.id,
          outcome: 'success',
          reason: body.reason,
          correlationId,
          metadata: {
            caseRef: formatCaseRef(locked.case_number),
            fromStatus: 'closed',
            toStatus: 'in_review',
            versionAfter: nextVersion,
            reopenedCount: nextReopenedCount,
          },
        });

        const updated = await this.repo.findDetail(client, locked.id);
        return this.toDetail(client, updated!);
      },
      {
        readOnly: false,
        extendIdle: true,
        requiredCapability: 'admin.reports.review',
      },
    );
  }
}
