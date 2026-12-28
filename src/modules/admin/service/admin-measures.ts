import { randomUUID, timingSafeEqual } from 'node:crypto';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { ApiError } from '../../../shared/errors/api-error.js';
import type { AdminAuthConfig } from '../../../shared/config/admin-auth.js';
import type { AdminBrowserContext } from '../../../shared/types/admin-browser-context.js';
import { parseDto } from '../../../shared/utils/parse-dto.js';
import type { AccountPolicyService } from '../../users/service/account-policy.js';
import {
  computeTournamentFieldVersion,
  computeUserAvatarVersion,
  computeUserLeagueNameVersion,
  type ContentModerationScope,
} from '../../safety/service/content-moderation.js';
import { emit } from '../../notifications/service/notifications.js';
import type { AdminAuthService } from './admin-auth.js';
import type { AdminAuditService } from './admin-audit.js';
import {
  decodeAdminCursor,
  encodeAdminCursor,
  formatCaseRef,
} from '../dto/admin-queries.js';
import {
  applyAdminSuspensionBody,
  computeIdempotencyRequestHash,
  formatMeasureRef,
  hideAdminCaseContentBody,
  liftAdminSuspensionBody,
  listAdminSublistMeasuresQuery,
  parseRequiredIdempotencyKey,
  resolveDurationMinutes,
  restoreAdminContentBody,
} from '../dto/admin-measures.js';
import {
  AdminMeasuresRepository,
  type AdminAccountMeasureRow,
  type AdminContentModerationRow,
  type FullBlockImpactSnapshot,
} from '../repository/admin-measures.js';

const USER_MEASURES_CURSOR_DOMAIN = 'admin_user_measures:v1';
const CASE_MEASURES_CURSOR_DOMAIN = 'admin_case_measures:v1';
const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

const tsIdCursorSchema = z.strictObject({
  ts: z.string().min(10).max(64),
  id: z.uuid(),
});

function asStringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

const SCOPE_LABELS: Record<ContentModerationScope, string> = {
  user_avatar: 'Avatar del perfil',
  user_league_name: 'Nombre de liga del perfil',
  tournament_name: 'Nombre del torneo',
  tournament_description: 'Descripción del torneo',
};

export function buildBlockingReasons(
  impact: FullBlockImpactSnapshot,
): string[] {
  const reasons: string[] = [];
  if (impact.activeParticipatingTournamentsCount > 0) {
    reasons.push(
      `Participación activa en ${impact.activeParticipatingTournamentsCount} torneo(s) abiertos o en curso.`,
    );
  }
  if (impact.activeOrganizedTournamentsCount > 0) {
    reasons.push(
      `Organiza actualmente ${impact.activeOrganizedTournamentsCount} torneo(s) abiertos o en curso.`,
    );
  }
  if (impact.activeCollaboratorTournamentsCount > 0) {
    reasons.push(
      `Actúa como colaborador activo en ${impact.activeCollaboratorTournamentsCount} torneo(s) abiertos o en curso.`,
    );
  }
  if (impact.activeDelegatedDisputesCount > 0) {
    reasons.push(
      `Tiene ${impact.activeDelegatedDisputesCount} delegación(es) activa(s) como tercero temporal en disputas.`,
    );
  }
  if (impact.openMatchesCount > 0) {
    const reportedNote =
      impact.reportedMatchesCount > 0
        ? ` (${impact.reportedMatchesCount} con reporte activo y plazo de 24 h)`
        : '';
    reasons.push(
      `Tiene ${impact.openMatchesCount} partido(s) abierto(s)${reportedNote}.`,
    );
  }
  if (impact.openDisputesCount > 0) {
    reasons.push(
      `Interviene en ${impact.openDisputesCount} disputa(s) abierta(s) sin resolver.`,
    );
  }
  return reasons;
}

export class AdminMeasuresService {
  constructor(
    private readonly repo: AdminMeasuresRepository,
    private readonly adminAuth: AdminAuthService,
    private readonly audit: AdminAuditService,
    private readonly accountPolicy: AccountPolicyService,
    private readonly config: AdminAuthConfig,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private toAccountMeasureDto(row: AdminAccountMeasureRow) {
    const currentNow = this.now();
    const effectiveStatus =
      row.status === 'active' && new Date(row.expiresAt) <= currentNow
        ? ('expired' as const)
        : row.status;
    return {
      id: row.id,
      measureRef: formatMeasureRef(row.measureNumber),
      userId: row.userId,
      mode: row.mode,
      status: row.status,
      effectiveStatus,
      durationPreset: row.durationPreset,
      durationMinutes: row.durationMinutes,
      reason: row.reason,
      startsAt: row.startsAt,
      expiresAt: row.expiresAt,
      liftedAt: row.liftedAt,
      liftReason: row.liftReason,
      primaryCaseId: row.primaryCaseId,
      primaryCaseRef: row.primaryCaseNumber
        ? formatCaseRef(row.primaryCaseNumber)
        : null,
      createdAt: row.createdAt,
    };
  }

  private async toContentModerationDto(
    client: PoolClient,
    row: AdminContentModerationRow,
    versionStillMatches: boolean,
    preloadedActiveNums?: readonly string[],
  ) {
    const activeNums =
      preloadedActiveNums ??
      (await this.repo.listActiveHideMeasureNumbersForVersion(
        client,
        row.contentScope,
        row.targetId,
        row.contentVersion,
      ));
    return {
      id: row.id,
      measureRef: formatMeasureRef(row.measureNumber),
      caseId: row.caseId,
      caseRef: row.caseNumber ? formatCaseRef(row.caseNumber) : null,
      contentScope: row.contentScope,
      targetId: row.targetId,
      caseContentVersion: row.caseContentVersion,
      contentVersion: row.contentVersion,
      status: row.status,
      reason: row.reason,
      restoredAt: row.restoredAt,
      restoreReason: row.restoreReason,
      versionStillMatches,
      effectiveVisibility:
        versionStillMatches && activeNums.length > 0
          ? ('hidden' as const)
          : ('visible' as const),
      createdAt: row.createdAt,
    };
  }

  async cleanupExpiredIdempotencyKeys(): Promise<number> {
    return this.repo.cleanupExpiredIdempotencyKeys(this.now());
  }

  async listUserMeasures(
    access: string,
    context: AdminBrowserContext,
    userId: string,
    rawQuery: unknown,
  ) {
    return this.adminAuth.authorized(
      access,
      context,
      async (client, owner) => {
        const query = parseDto(listAdminSublistMeasuresQuery, rawQuery);
        if (!(await this.repo.userExists(client, userId))) {
          throw new ApiError(404, 'NOT_FOUND', 'Usuario no encontrado.');
        }
        const isCursor = query.cursor !== undefined;
        const page = isCursor ? null : (query.page ?? 1);
        const scope = { adminId: owner.id, userId };
        const afterCursor = query.cursor
          ? decodeAdminCursor(
              this.config.csrfSecret,
              USER_MEASURES_CURSOR_DOMAIN,
              query.cursor,
              scope,
              tsIdCursorSchema,
            )
          : undefined;

        const { rows, total } = await this.repo.listUserMeasures(
          client,
          userId,
          {
            limit: query.limit,
            ...(page !== null ? { page } : {}),
            ...(afterCursor ? { afterCursor } : {}),
          },
        );
        const hasNext = rows.length > query.limit;
        const pageRows = hasNext ? rows.slice(0, query.limit) : rows;
        const last = pageRows[pageRows.length - 1];
        const nextCursor =
          hasNext && last
            ? encodeAdminCursor(
                this.config.csrfSecret,
                USER_MEASURES_CURSOR_DOMAIN,
                scope,
                { ts: last.createdAt, id: last.id },
              )
            : null;

        return {
          mode: isCursor ? ('cursor' as const) : ('page' as const),
          limit: query.limit,
          total,
          page,
          totalPages: total !== null ? Math.ceil(total / query.limit) : null,
          nextCursor,
          hasNext,
          items: pageRows.map((row) => this.toAccountMeasureDto(row)),
        };
      },
      {
        readOnly: true,
        extendIdle: true,
        requiredCapability: 'admin.measures.read',
      },
    );
  }

  async getUserSuspensionImpact(
    access: string,
    context: AdminBrowserContext,
    userId: string,
  ) {
    return this.adminAuth.authorized(
      access,
      context,
      async (client) => {
        if (!(await this.repo.userExists(client, userId))) {
          throw new ApiError(404, 'NOT_FOUND', 'Usuario no encontrado.');
        }
        const impact = await this.repo.evaluateFullBlockImpact(
          client,
          userId,
          false,
        );
        const blockingReasons = buildBlockingReasons(impact);
        return {
          userId,
          canApplyFullBlock: blockingReasons.length === 0,
          ...impact,
          blockingReasons,
          evaluatedAt: this.now().toISOString(),
        };
      },
      {
        readOnly: true,
        extendIdle: true,
        requiredCapability: 'admin.measures.read',
      },
    );
  }

  async applySuspension(
    access: string,
    context: AdminBrowserContext,
    userId: string,
    rawBody: unknown,
    rawIdempotencyKey: string | string[] | undefined,
  ) {
    const correlationId = randomUUID();

    return this.adminAuth.authorized(
      access,
      context,
      async (client, owner) => {
        const idempotencyKey = parseRequiredIdempotencyKey(rawIdempotencyKey);
        const body = parseDto(applyAdminSuspensionBody, rawBody);
        const durationMinutes = resolveDurationMinutes(
          body.durationPreset,
          body.customDurationMinutes,
        );
        const requestHash = computeIdempotencyRequestHash({
          userId,
          mode: body.mode,
          durationPreset: body.durationPreset,
          customDurationMinutes: body.customDurationMinutes ?? null,
          reason: body.reason,
          caseId: body.caseId ?? null,
        });
        const currentNow = this.now();

        // 1. Orden global de locks: admin_safety_cases (si existe) -> users -> sessions -> tournaments.
        const lockedCase = body.caseId
          ? await this.repo.lockCaseForMeasure(client, body.caseId)
          : undefined;
        if (body.caseId && !lockedCase) {
          throw new ApiError(404, 'NOT_FOUND', 'Expediente no encontrado.');
        }

        const lockedUser = await this.repo.lockUser(client, userId);
        if (!lockedUser) {
          throw new ApiError(404, 'NOT_FOUND', 'Usuario no encontrado.');
        }

        // 2. Idempotencia transaccional tras adquirir los locks (preserva replay incluso si el caso luego cerró).
        const stored = await this.repo.findIdempotency(
          client,
          owner.id,
          'apply_suspension',
          idempotencyKey,
          currentNow,
        );
        if (stored) {
          if (
            stored.requestHash.length === requestHash.length &&
            timingSafeEqual(stored.requestHash, requestHash)
          ) {
            return {
              status: stored.responseStatus,
              body: stored.responseBody,
            };
          }
          throw new ApiError(
            409,
            'IDEMPOTENCY_KEY_REUSED',
            'La clave de idempotencia ya fue utilizada con parámetros diferentes.',
          );
        }

        // 3. Validar pertenencia y estado En revisión del expediente vinculado para nuevas medidas (AUD3-01).
        let linkedCaseRef: string | null = null;
        if (lockedCase) {
          if (lockedCase.reportedUserId !== userId) {
            throw new ApiError(
              409,
              'CASE_MEASURE_TARGET_MISMATCH',
              'El expediente indicado no corresponde a la cuenta sobre la que intentas aplicar la medida.',
            );
          }
          if (lockedCase.status !== 'in_review') {
            throw new ApiError(
              409,
              'CASE_STATUS_CONFLICT',
              'El expediente debe estar En revisión para vincular una nueva medida.',
            );
          }
          linkedCaseRef = formatCaseRef(lockedCase.caseNumber);
        }

        // 4. Consolidar medidas vencidas por reloj y comprobar unicidad de medida abierta (D3-3).
        await this.repo.expireStaleAccountMeasuresInTx(
          client,
          userId,
          currentNow,
        );
        const existingOpen = await this.repo.findOpenAccountMeasureInTx(
          client,
          userId,
        );
        if (existingOpen) {
          throw new ApiError(
            409,
            'ACCOUNT_MEASURE_ALREADY_ACTIVE',
            'Esta cuenta ya tiene una suspensión vigente. Debes levantarla antes de aplicar otra medida.',
            [
              {
                measureId: existingOpen.id,
                measureRef: formatMeasureRef(existingOpen.measureNumber),
                mode: existingOpen.mode,
                expiresAt: existingOpen.expiresAt,
              },
            ],
          );
        }

        // 5. Revalidación atómica de impacto para bloqueo total (D3-4, sin excepciones).
        if (body.mode === 'full_block') {
          const impact = await this.repo.evaluateFullBlockImpact(
            client,
            userId,
            true,
          );
          const blockingReasons = buildBlockingReasons(impact);
          if (blockingReasons.length > 0) {
            throw new ApiError(
              409,
              'FULL_BLOCK_IMPACT_CONFLICT',
              'No es posible aplicar bloqueo total porque el usuario tiene compromisos deportivos activos. Utiliza acceso restringido.',
              [
                {
                  blockingReasons,
                  activeParticipatingTournamentsCount:
                    impact.activeParticipatingTournamentsCount,
                  activeOrganizedTournamentsCount:
                    impact.activeOrganizedTournamentsCount,
                  activeCollaboratorTournamentsCount:
                    impact.activeCollaboratorTournamentsCount,
                  activeDelegatedDisputesCount:
                    impact.activeDelegatedDisputesCount,
                  openMatchesCount: impact.openMatchesCount,
                  reportedMatchesCount: impact.reportedMatchesCount,
                  openDisputesCount: impact.openDisputesCount,
                },
              ],
            );
          }
        }

        // 6. Persistir medida, revocar sesiones con vínculo causal si full_block, emitir aviso neutro y auditar.
        const expiresAt = new Date(
          currentNow.getTime() + durationMinutes * 60_000,
        );
        const created = await this.repo.insertAccountMeasureInTx(client, {
          userId,
          mode: body.mode,
          durationPreset: body.durationPreset,
          durationMinutes,
          reason: body.reason,
          startsAt: currentNow,
          expiresAt,
          caseId: body.caseId ?? null,
          adminId: owner.id,
          correlationId,
        });

        if (body.mode === 'full_block') {
          await this.accountPolicy.revokeAllUserSessionsInTx(
            client,
            userId,
            created.id,
          );
        } else {
          await emit(client, {
            type: 'account_restricted',
            eventKey: `account_measure:${created.id}:restricted`,
            target: { kind: 'account', id: userId },
            recipientIds: [userId],
          });
        }

        const dto = this.toAccountMeasureDto(created);

        await this.audit.record(client, {
          actorType: 'owner',
          actorAdminId: owner.id,
          action: 'account_suspension_applied',
          resourceType: 'account_measure',
          resourceId: created.id,
          caseId: body.caseId ?? null,
          outcome: 'success',
          reason: body.reason,
          correlationId,
          metadata: {
            measureRef: dto.measureRef,
            targetUserId: userId,
            mode: body.mode,
            durationPreset: body.durationPreset,
            durationMinutes,
            expiresAt: dto.expiresAt,
            ...(linkedCaseRef ? { caseRef: linkedCaseRef } : {}),
          },
        });

        await this.repo.saveIdempotency(client, {
          adminId: owner.id,
          scope: 'apply_suspension',
          key: idempotencyKey,
          requestHash,
          responseStatus: 201,
          responseBody: dto,
          createdAt: currentNow,
          expiresAt: new Date(currentNow.getTime() + IDEMPOTENCY_TTL_MS),
        });

        return { status: 201, body: dto };
      },
      {
        readOnly: false,
        extendIdle: true,
        requireRecentAuth: true,
        requiredCapability: 'admin.measures.manage',
      },
    );
  }

  async liftSuspension(
    access: string,
    context: AdminBrowserContext,
    userId: string,
    measureId: string,
    rawBody: unknown,
    rawIdempotencyKey: string | string[] | undefined,
  ) {
    const correlationId = randomUUID();

    return this.adminAuth.authorized(
      access,
      context,
      async (client, owner) => {
        const idempotencyKey = parseRequiredIdempotencyKey(rawIdempotencyKey);
        const body = parseDto(liftAdminSuspensionBody, rawBody);
        const requestHash = computeIdempotencyRequestHash({
          userId,
          measureId,
          reason: body.reason,
        });
        const currentNow = this.now();
        const lockedUser = await this.repo.lockUser(client, userId);
        if (!lockedUser) {
          throw new ApiError(404, 'NOT_FOUND', 'Usuario no encontrado.');
        }

        const stored = await this.repo.findIdempotency(
          client,
          owner.id,
          'lift_suspension',
          idempotencyKey,
          currentNow,
        );
        if (stored) {
          if (
            stored.requestHash.length === requestHash.length &&
            timingSafeEqual(stored.requestHash, requestHash)
          ) {
            return {
              status: stored.responseStatus,
              body: stored.responseBody,
            };
          }
          throw new ApiError(
            409,
            'IDEMPOTENCY_KEY_REUSED',
            'La clave de idempotencia ya fue utilizada con parámetros diferentes.',
          );
        }

        const target = await this.repo.findAccountMeasureByIdInTx(
          client,
          userId,
          measureId,
        );
        if (!target) {
          throw new ApiError(404, 'NOT_FOUND', 'Medida no encontrada.');
        }
        if (target.status !== 'active') {
          throw new ApiError(
            409,
            'MEASURE_NOT_ACTIVE',
            'La medida ya no se encuentra vigente.',
          );
        }
        if (new Date(target.expiresAt) <= currentNow) {
          await this.repo.expireStaleAccountMeasuresInTx(
            client,
            userId,
            currentNow,
          );
          throw new ApiError(
            409,
            'MEASURE_NOT_ACTIVE',
            'La medida ya había vencido por tiempo.',
          );
        }

        const lifted = await this.repo.liftAccountMeasureInTx(client, {
          userId,
          measureId,
          reason: body.reason,
          adminId: owner.id,
          liftedAt: currentNow,
        });

        await emit(client, {
          type: 'account_restriction_lifted',
          eventKey: `account_measure:${lifted.id}:lifted`,
          target: { kind: 'account', id: userId },
          recipientIds: [userId],
        });

        const dto = this.toAccountMeasureDto(lifted);

        await this.audit.record(client, {
          actorType: 'owner',
          actorAdminId: owner.id,
          action: 'account_suspension_lifted',
          resourceType: 'account_measure',
          resourceId: lifted.id,
          caseId: lifted.primaryCaseId,
          outcome: 'success',
          reason: body.reason,
          correlationId,
          metadata: {
            measureRef: dto.measureRef,
            targetUserId: userId,
            mode: lifted.mode,
            ...(dto.primaryCaseRef ? { caseRef: dto.primaryCaseRef } : {}),
          },
        });

        await this.repo.saveIdempotency(client, {
          adminId: owner.id,
          scope: 'lift_suspension',
          key: idempotencyKey,
          requestHash,
          responseStatus: 200,
          responseBody: dto,
          createdAt: currentNow,
          expiresAt: new Date(currentNow.getTime() + IDEMPOTENCY_TTL_MS),
        });

        return { status: 200, body: dto };
      },
      {
        readOnly: false,
        extendIdle: true,
        requireRecentAuth: true,
        requiredCapability: 'admin.measures.manage',
      },
    );
  }

  async hideCaseContent(
    access: string,
    context: AdminBrowserContext,
    caseId: string,
    rawBody: unknown,
    rawIdempotencyKey: string | string[] | undefined,
  ) {
    const correlationId = randomUUID();

    return this.adminAuth.authorized(
      access,
      context,
      async (client, owner) => {
        const idempotencyKey = parseRequiredIdempotencyKey(rawIdempotencyKey);
        const body = parseDto(hideAdminCaseContentBody, rawBody);
        const requestHash = computeIdempotencyRequestHash({
          caseId,
          action: body.action,
          contentScope: body.contentScope,
          expectedContentVersion: body.expectedContentVersion,
          reason: body.reason,
        });
        const currentNow = this.now();

        // 1. Lock expediente primero según orden global.
        const lockedCase = await this.repo.lockCaseForMeasure(client, caseId);
        if (!lockedCase) {
          throw new ApiError(404, 'NOT_FOUND', 'Expediente no encontrado.');
        }

        if (lockedCase.targetType === 'match_evidence') {
          throw new ApiError(
            409,
            'FEATURE_NOT_ENABLED',
            'El ocultamiento de evidencias deportivas requiere aprobación previa de una vía de revisión autorizada.',
          );
        }
        if (lockedCase.targetType === 'user') {
          throw new ApiError(
            409,
            'FEATURE_NOT_ENABLED',
            'El ocultamiento directo de nombres de usuario no está habilitado en esta etapa.',
          );
        }

        // 2. Validar compatibilidad estructural entre target_type y contentScope y adquirir lock del recurso padre.
        const isUserScope =
          body.contentScope === 'user_avatar' ||
          body.contentScope === 'user_league_name';
        let targetId: string;
        let targetUserId: string | null = null;
        let targetTournamentId: string | null = null;
        let lockedUser:
          Awaited<ReturnType<AdminMeasuresRepository['lockUser']>> | undefined;
        let lockedTournament:
          | Awaited<ReturnType<AdminMeasuresRepository['lockTournament']>>
          | undefined;

        if (isUserScope) {
          const allowed =
            (lockedCase.targetType === 'avatar' &&
              body.contentScope === 'user_avatar') ||
            lockedCase.targetType === 'profile';
          if (!allowed || !lockedCase.reportedUserId) {
            throw new ApiError(
              409,
              'CASE_MEASURE_TARGET_MISMATCH',
              'El alcance de moderación solicitado no corresponde al objeto del expediente.',
            );
          }
          targetId = lockedCase.reportedUserId;
          targetUserId = lockedCase.reportedUserId;
          lockedUser = await this.repo.lockUser(client, targetId);
        } else {
          const allowed = lockedCase.targetType === body.contentScope;
          if (!allowed || !lockedCase.tournamentId) {
            throw new ApiError(
              409,
              'CASE_MEASURE_TARGET_MISMATCH',
              'El alcance de moderación solicitado no corresponde al torneo del expediente.',
            );
          }
          targetId = lockedCase.tournamentId;
          targetTournamentId = lockedCase.tournamentId;
          lockedTournament = await this.repo.lockTournament(client, targetId);
        }

        // 3. Idempotencia transaccional tras adquirir locks (preserva replay incluso si el expediente cerró o el contenido cambió después).
        const stored = await this.repo.findIdempotency(
          client,
          owner.id,
          'hide_content',
          idempotencyKey,
          currentNow,
        );
        if (stored) {
          if (
            stored.requestHash.length === requestHash.length &&
            timingSafeEqual(stored.requestHash, requestHash)
          ) {
            return {
              status: stored.responseStatus,
              body: stored.responseBody,
            };
          }
          throw new ApiError(
            409,
            'IDEMPOTENCY_KEY_REUSED',
            'La clave de idempotencia ya fue utilizada con parámetros diferentes.',
          );
        }

        // 4. Exigir estado En revisión para nuevas medidas de ocultamiento (AUD3-01).
        if (lockedCase.status !== 'in_review') {
          throw new ApiError(
            409,
            'CASE_STATUS_CONFLICT',
            'El expediente debe estar En revisión para aplicar ocultamientos de contenido.',
          );
        }

        const snap = lockedCase.contextSnapshot ?? {};
        let reportedFieldVersion: string;
        let liveFieldVersion: string | null;
        let notifyRecipientId: string | null;
        let notifyTarget:
          | { kind: 'account'; id: string }
          | { kind: 'tournament'; id: string; section: 'overview' };

        if (isUserScope) {
          if (!lockedUser) {
            throw new ApiError(
              409,
              'CONTENT_VERSION_CHANGED',
              'El usuario ya no está disponible para aplicar esta medida.',
            );
          }
          notifyRecipientId = targetId;
          notifyTarget = { kind: 'account', id: targetId };

          if (body.contentScope === 'user_avatar') {
            const snapAvatarKey = asStringOrNull(snap['avatarKeyRef']);
            if (!snapAvatarKey) {
              throw new ApiError(
                409,
                'CONTENT_VERSION_CHANGED',
                'El expediente no contiene un avatar denunciado moderable.',
              );
            }
            reportedFieldVersion = computeUserAvatarVersion(
              targetId,
              snapAvatarKey,
            );
            liveFieldVersion = lockedUser.avatarKey
              ? computeUserAvatarVersion(targetId, lockedUser.avatarKey)
              : null;
          } else {
            const snapLeagueName = asStringOrNull(snap['leagueName']);
            if (!snapLeagueName) {
              throw new ApiError(
                409,
                'CONTENT_VERSION_CHANGED',
                'El expediente no contiene un nombre de liga denunciado moderable.',
              );
            }
            reportedFieldVersion = computeUserLeagueNameVersion(
              targetId,
              snapLeagueName,
            );
            liveFieldVersion = lockedUser.leagueName
              ? computeUserLeagueNameVersion(targetId, lockedUser.leagueName)
              : null;
          }
        } else {
          if (!lockedTournament) {
            throw new ApiError(
              409,
              'CONTENT_VERSION_CHANGED',
              'El torneo ya no está disponible para aplicar esta medida.',
            );
          }
          notifyRecipientId = lockedTournament.organizerId;
          notifyTarget = {
            kind: 'tournament',
            id: targetId,
            section: 'overview',
          };

          const snapValue =
            body.contentScope === 'tournament_name'
              ? asStringOrNull(snap['name'])
              : asStringOrNull(snap['description']);
          if (!snapValue) {
            throw new ApiError(
              409,
              'CONTENT_VERSION_CHANGED',
              'El expediente no contiene el texto denunciado del torneo.',
            );
          }
          const tournamentScope = body.contentScope as
            'tournament_name' | 'tournament_description';
          reportedFieldVersion = computeTournamentFieldVersion(
            tournamentScope,
            targetId,
            snapValue,
          );
          const liveValue =
            tournamentScope === 'tournament_name'
              ? lockedTournament.name
              : lockedTournament.description;
          liveFieldVersion = liveValue
            ? computeTournamentFieldVersion(
                tournamentScope,
                targetId,
                liveValue,
              )
            : null;
        }

        if (
          body.expectedContentVersion !== reportedFieldVersion ||
          liveFieldVersion !== reportedFieldVersion
        ) {
          throw new ApiError(
            409,
            'CONTENT_VERSION_CHANGED',
            'El contenido cambió después de la denuncia; la medida solo puede aplicarse sobre la versión exacta denunciada.',
          );
        }

        let created: AdminContentModerationRow;
        try {
          created = await this.repo.insertContentModerationInTx(client, {
            caseId,
            contentScope: body.contentScope,
            targetId,
            targetUserId,
            targetTournamentId,
            caseContentVersion: lockedCase.contentVersion,
            contentVersion: reportedFieldVersion,
            reason: body.reason,
            adminId: owner.id,
            correlationId,
          });
        } catch (error) {
          const db = error as { code?: string; constraint?: string };
          if (
            db.code === '23505' &&
            db.constraint === 'admin_content_moderations_case_version_active_uq'
          ) {
            throw new ApiError(
              409,
              'CONTENT_ALREADY_HIDDEN',
              'Esta versión exacta del contenido ya fue ocultada desde este expediente.',
            );
          }
          throw error;
        }

        if (notifyRecipientId) {
          await emit(client, {
            type: 'content_moderated',
            eventKey: `content_moderation:${created.id}:hidden`,
            target: notifyTarget,
            recipientIds: [notifyRecipientId],
          });
        }

        const dto = await this.toContentModerationDto(client, created, true);

        await this.audit.record(client, {
          actorType: 'owner',
          actorAdminId: owner.id,
          action: 'content_hidden',
          resourceType: 'content_moderation',
          resourceId: created.id,
          caseId,
          outcome: 'success',
          reason: body.reason,
          correlationId,
          metadata: {
            measureRef: dto.measureRef,
            caseRef: formatCaseRef(lockedCase.caseNumber),
            contentScope: body.contentScope,
            targetId,
            contentVersion: reportedFieldVersion.slice(0, 16),
          },
        });

        await this.repo.saveIdempotency(client, {
          adminId: owner.id,
          scope: 'hide_content',
          key: idempotencyKey,
          requestHash,
          responseStatus: 201,
          responseBody: dto,
          createdAt: currentNow,
          expiresAt: new Date(currentNow.getTime() + IDEMPOTENCY_TTL_MS),
        });

        return { status: 201, body: dto };
      },
      {
        readOnly: false,
        extendIdle: true,
        requireRecentAuth: true,
        requiredCapability: 'admin.content.moderate',
      },
    );
  }

  async restoreContent(
    access: string,
    context: AdminBrowserContext,
    measureId: string,
    rawBody: unknown,
    rawIdempotencyKey: string | string[] | undefined,
  ) {
    const correlationId = randomUUID();

    return this.adminAuth.authorized(
      access,
      context,
      async (client, owner) => {
        const idempotencyKey = parseRequiredIdempotencyKey(rawIdempotencyKey);
        const body = parseDto(restoreAdminContentBody, rawBody);
        const requestHash = computeIdempotencyRequestHash({
          measureId,
          reason: body.reason,
        });
        const currentNow = this.now();

        const snapshot = await this.repo.findContentModerationByIdInTx(
          client,
          measureId,
          false,
        );
        if (!snapshot) {
          throw new ApiError(
            404,
            'NOT_FOUND',
            'Medida de contenido no encontrada.',
          );
        }

        // Adquirir lock del recurso padre antes de bloquear la fila de moderación.
        let liveFieldVersion: string | null = null;
        if (
          snapshot.contentScope === 'user_avatar' ||
          snapshot.contentScope === 'user_league_name'
        ) {
          const lockedUser = await this.repo.lockUser(
            client,
            snapshot.targetId,
          );
          if (lockedUser) {
            liveFieldVersion =
              snapshot.contentScope === 'user_avatar'
                ? lockedUser.avatarKey
                  ? computeUserAvatarVersion(
                      lockedUser.id,
                      lockedUser.avatarKey,
                    )
                  : null
                : lockedUser.leagueName
                  ? computeUserLeagueNameVersion(
                      lockedUser.id,
                      lockedUser.leagueName,
                    )
                  : null;
          }
        } else {
          const lockedTournament = await this.repo.lockTournament(
            client,
            snapshot.targetId,
          );
          if (lockedTournament) {
            const val =
              snapshot.contentScope === 'tournament_name'
                ? lockedTournament.name
                : lockedTournament.description;
            liveFieldVersion = val
              ? computeTournamentFieldVersion(
                  snapshot.contentScope,
                  lockedTournament.id,
                  val,
                )
              : null;
          }
        }

        const stored = await this.repo.findIdempotency(
          client,
          owner.id,
          'restore_content',
          idempotencyKey,
          currentNow,
        );
        if (stored) {
          if (
            stored.requestHash.length === requestHash.length &&
            timingSafeEqual(stored.requestHash, requestHash)
          ) {
            return {
              status: stored.responseStatus,
              body: stored.responseBody,
            };
          }
          throw new ApiError(
            409,
            'IDEMPOTENCY_KEY_REUSED',
            'La clave de idempotencia ya fue utilizada con parámetros diferentes.',
          );
        }

        const locked = await this.repo.findContentModerationByIdInTx(
          client,
          measureId,
          true,
        );
        if (!locked) {
          throw new ApiError(
            404,
            'NOT_FOUND',
            'Medida de contenido no encontrada.',
          );
        }
        if (locked.status !== 'hidden') {
          throw new ApiError(
            409,
            'MEASURE_NOT_ACTIVE',
            'Esta medida de ocultamiento ya fue restaurada.',
          );
        }
        if (liveFieldVersion !== locked.contentVersion) {
          throw new ApiError(
            409,
            'CONTENT_VERSION_CHANGED',
            'La versión ocultada ya no coincide con el contenido actual del recurso y no puede restaurarse.',
          );
        }

        const restored = await this.repo.restoreContentModerationInTx(client, {
          measureId,
          reason: body.reason,
          adminId: owner.id,
          restoredAt: currentNow,
        });

        const remainingNums =
          await this.repo.listActiveHideMeasureNumbersForVersion(
            client,
            restored.contentScope,
            restored.targetId,
            restored.contentVersion,
          );
        const remainingActiveMeasureRefs = remainingNums.map((n) =>
          formatMeasureRef(n),
        );
        const effectiveVisibility =
          remainingActiveMeasureRefs.length > 0
            ? ('hidden' as const)
            : ('visible' as const);

        const measureDto = await this.toContentModerationDto(
          client,
          restored,
          true,
        );
        const responseBody = {
          measure: measureDto,
          effectiveVisibility,
          remainingActiveMeasureRefs,
        };

        await this.audit.record(client, {
          actorType: 'owner',
          actorAdminId: owner.id,
          action: 'content_restored',
          resourceType: 'content_moderation',
          resourceId: restored.id,
          caseId: restored.caseId,
          outcome: 'success',
          reason: body.reason,
          correlationId,
          metadata: {
            measureRef: measureDto.measureRef,
            contentScope: restored.contentScope,
            targetId: restored.targetId,
            effectiveVisibility,
            remainingActiveMeasuresCount: remainingActiveMeasureRefs.length,
            ...(measureDto.caseRef ? { caseRef: measureDto.caseRef } : {}),
          },
        });

        await this.repo.saveIdempotency(client, {
          adminId: owner.id,
          scope: 'restore_content',
          key: idempotencyKey,
          requestHash,
          responseStatus: 200,
          responseBody,
          createdAt: currentNow,
          expiresAt: new Date(currentNow.getTime() + IDEMPOTENCY_TTL_MS),
        });

        return { status: 200, body: responseBody };
      },
      {
        readOnly: false,
        extendIdle: true,
        requireRecentAuth: true,
        requiredCapability: 'admin.content.moderate',
      },
    );
  }

  async listCaseMeasures(
    access: string,
    context: AdminBrowserContext,
    caseId: string,
    rawQuery: unknown,
    verifyCaseExists: (client: PoolClient, id: string) => Promise<boolean>,
  ) {
    return this.adminAuth.authorized(
      access,
      context,
      async (client, owner) => {
        const query = parseDto(listAdminSublistMeasuresQuery, rawQuery);
        if (!(await verifyCaseExists(client, caseId))) {
          throw new ApiError(404, 'NOT_FOUND', 'Expediente no encontrado.');
        }
        const isCursor = query.cursor !== undefined;
        const page = isCursor ? null : (query.page ?? 1);
        const scope = { adminId: owner.id, caseId };
        const afterCursor = query.cursor
          ? decodeAdminCursor(
              this.config.csrfSecret,
              CASE_MEASURES_CURSOR_DOMAIN,
              query.cursor,
              scope,
              tsIdCursorSchema,
            )
          : undefined;

        const { rows, total } = await this.repo.listCaseMeasures(
          client,
          caseId,
          {
            limit: query.limit,
            ...(page !== null ? { page } : {}),
            ...(afterCursor ? { afterCursor } : {}),
          },
        );
        const hasNext = rows.length > query.limit;
        const pageRows = hasNext ? rows.slice(0, query.limit) : rows;
        const last = pageRows[pageRows.length - 1];
        const nextCursor =
          hasNext && last
            ? encodeAdminCursor(
                this.config.csrfSecret,
                CASE_MEASURES_CURSOR_DOMAIN,
                scope,
                { ts: last.linkedAt, id: last.id },
              )
            : null;

        const currentNow = this.now();
        const hiddenContentRows = pageRows.filter(
          (r) =>
            r.kind === 'content_hide' &&
            r.contentStatus === 'hidden' &&
            r.contentScope !== null &&
            r.contentTargetId !== null &&
            r.contentVersion !== null,
        );
        const userTargetIds = hiddenContentRows
          .filter(
            (r) =>
              r.contentScope === 'user_avatar' ||
              r.contentScope === 'user_league_name',
          )
          .map((r) => r.contentTargetId!);
        const tournamentTargetIds = hiddenContentRows
          .filter(
            (r) =>
              r.contentScope === 'tournament_name' ||
              r.contentScope === 'tournament_description',
          )
          .map((r) => r.contentTargetId!);

        const liveUsers = await this.repo.findLiveUserFieldsByIds(
          client,
          userTargetIds,
        );
        const liveTournaments = await this.repo.findLiveTournamentFieldsByIds(
          client,
          tournamentTargetIds,
        );

        const items = pageRows.map((row) => {
          if (row.kind === 'content_hide') {
            const scopeLabel = row.contentScope
              ? SCOPE_LABELS[row.contentScope]
              : 'Contenido';
            const versionMatches =
              row.contentStatus === 'hidden' &&
              row.contentScope !== null &&
              row.contentTargetId !== null &&
              row.contentVersion !== null
                ? this.matchesPreloadedLiveField(
                    row.contentScope,
                    row.contentTargetId,
                    row.contentVersion,
                    liveUsers,
                    liveTournaments,
                  )
                : false;
            return {
              id: row.id,
              measureRef: formatMeasureRef(row.measureNumber),
              kind: row.kind,
              status: row.contentStatus ?? ('hidden' as const),
              summary: `Ocultamiento · ${scopeLabel}`,
              reason: row.contentReason ?? '',
              contentScope: row.contentScope,
              canRestore: row.contentStatus === 'hidden' && versionMatches,
              linkedAt: row.linkedAt,
              createdAt: row.createdAt,
            };
          }
          const status =
            row.accountStatus === 'active' &&
            row.accountExpiresAt &&
            new Date(row.accountExpiresAt) <= currentNow
              ? ('expired' as const)
              : (row.accountStatus ?? ('active' as const));
          return {
            id: row.id,
            measureRef: formatMeasureRef(row.measureNumber),
            kind: row.kind,
            status,
            summary:
              row.kind === 'account_full_block'
                ? 'Bloqueo total temporal'
                : 'Acceso restringido temporal',
            reason: row.accountReason ?? '',
            contentScope: null,
            canRestore: false,
            linkedAt: row.linkedAt,
            createdAt: row.createdAt,
          };
        });

        return {
          mode: isCursor ? ('cursor' as const) : ('page' as const),
          limit: query.limit,
          total,
          page,
          totalPages: total !== null ? Math.ceil(total / query.limit) : null,
          nextCursor,
          hasNext,
          items,
        };
      },
      {
        readOnly: true,
        extendIdle: true,
        requiredCapability: 'admin.measures.read',
      },
    );
  }

  private matchesPreloadedLiveField(
    scope: ContentModerationScope,
    targetId: string,
    expectedVersion: string,
    liveUsers: ReadonlyMap<
      string,
      { readonly avatarKey: string | null; readonly leagueName: string | null }
    >,
    liveTournaments: ReadonlyMap<
      string,
      { readonly name: string | null; readonly description: string | null }
    >,
  ): boolean {
    if (scope === 'user_avatar' || scope === 'user_league_name') {
      const u = liveUsers.get(targetId);
      if (!u) return false;
      const live =
        scope === 'user_avatar'
          ? u.avatarKey
            ? computeUserAvatarVersion(targetId, u.avatarKey)
            : null
          : u.leagueName
            ? computeUserLeagueNameVersion(targetId, u.leagueName)
            : null;
      return live === expectedVersion;
    }
    const t = liveTournaments.get(targetId);
    if (!t) return false;
    const val = scope === 'tournament_name' ? t.name : t.description;
    return val
      ? computeTournamentFieldVersion(scope, targetId, val) === expectedVersion
      : false;
  }

  /**
   * Proyección para AdminCasesService.getDetail(): calcula los alcances moderables
   * exactos y las medidas activas de ocultamiento sobre el expediente sin N+1.
   */
  async inspectCaseContentModerationInTx(
    client: PoolClient,
    input: {
      caseId: string;
      caseStatus: 'received' | 'in_review' | 'closed';
      targetType:
        | 'user'
        | 'profile'
        | 'avatar'
        | 'tournament_name'
        | 'tournament_description'
        | 'match_evidence';
      reportedUserId: string | null;
      tournamentId: string | null;
      contextSnapshot: Record<string, unknown>;
      liveUserExists: boolean;
      liveLeagueName: string | null;
      liveAvatarKey: string | null;
      liveTournamentExists: boolean;
      liveTournamentName: string | null;
      liveTournamentDescription: string | null;
    },
  ) {
    const moderations = await this.repo.listCaseContentModerations(
      client,
      input.caseId,
    );
    const hiddenModerations = moderations.filter((m) => m.status === 'hidden');

    const userIdsToLoad = hiddenModerations
      .filter(
        (m) =>
          (m.contentScope === 'user_avatar' ||
            m.contentScope === 'user_league_name') &&
          m.targetId !== input.reportedUserId,
      )
      .map((m) => m.targetId);
    const tournamentIdsToLoad = hiddenModerations
      .filter(
        (m) =>
          (m.contentScope === 'tournament_name' ||
            m.contentScope === 'tournament_description') &&
          m.targetId !== input.tournamentId,
      )
      .map((m) => m.targetId);

    const liveUsers = await this.repo.findLiveUserFieldsByIds(
      client,
      userIdsToLoad,
    );
    if (input.reportedUserId && input.liveUserExists) {
      liveUsers.set(input.reportedUserId, {
        avatarKey: input.liveAvatarKey,
        leagueName: input.liveLeagueName,
      });
    }
    const liveTournaments = await this.repo.findLiveTournamentFieldsByIds(
      client,
      tournamentIdsToLoad,
    );
    if (input.tournamentId && input.liveTournamentExists) {
      liveTournaments.set(input.tournamentId, {
        name: input.liveTournamentName,
        description: input.liveTournamentDescription,
      });
    }

    const snap = input.contextSnapshot ?? {};
    const candidates: {
      scope: ContentModerationScope;
      targetId: string;
      reportedVersion: string;
      liveVersion: string | null;
    }[] = [];

    if (
      (input.targetType === 'avatar' || input.targetType === 'profile') &&
      input.reportedUserId
    ) {
      const snapAvatarKey = asStringOrNull(snap['avatarKeyRef']);
      if (snapAvatarKey) {
        candidates.push({
          scope: 'user_avatar',
          targetId: input.reportedUserId,
          reportedVersion: computeUserAvatarVersion(
            input.reportedUserId,
            snapAvatarKey,
          ),
          liveVersion:
            input.liveUserExists && input.liveAvatarKey
              ? computeUserAvatarVersion(
                  input.reportedUserId,
                  input.liveAvatarKey,
                )
              : null,
        });
      }
      if (input.targetType === 'profile') {
        const snapLeague = asStringOrNull(snap['leagueName']);
        if (snapLeague) {
          candidates.push({
            scope: 'user_league_name',
            targetId: input.reportedUserId,
            reportedVersion: computeUserLeagueNameVersion(
              input.reportedUserId,
              snapLeague,
            ),
            liveVersion:
              input.liveUserExists && input.liveLeagueName
                ? computeUserLeagueNameVersion(
                    input.reportedUserId,
                    input.liveLeagueName,
                  )
                : null,
          });
        }
      }
    } else if (
      (input.targetType === 'tournament_name' ||
        input.targetType === 'tournament_description') &&
      input.tournamentId
    ) {
      const snapValue =
        input.targetType === 'tournament_name'
          ? asStringOrNull(snap['name'])
          : asStringOrNull(snap['description']);
      if (snapValue) {
        const liveVal =
          input.targetType === 'tournament_name'
            ? input.liveTournamentName
            : input.liveTournamentDescription;
        candidates.push({
          scope: input.targetType,
          targetId: input.tournamentId,
          reportedVersion: computeTournamentFieldVersion(
            input.targetType,
            input.tournamentId,
            snapValue,
          ),
          liveVersion:
            input.liveTournamentExists && liveVal
              ? computeTournamentFieldVersion(
                  input.targetType,
                  input.tournamentId,
                  liveVal,
                )
              : null,
        });
      }
    }

    const activeNumsByKey =
      await this.repo.listActiveHideMeasureNumbersByTargets(client, [
        ...hiddenModerations.map((m) => ({
          scope: m.contentScope,
          targetId: m.targetId,
          contentVersion: m.contentVersion,
        })),
        ...candidates.map((c) => ({
          scope: c.scope,
          targetId: c.targetId,
          contentVersion: c.reportedVersion,
        })),
      ]);

    const activeHides = await Promise.all(
      hiddenModerations.map((m) => {
        const matches = this.matchesPreloadedLiveField(
          m.contentScope,
          m.targetId,
          m.contentVersion,
          liveUsers,
          liveTournaments,
        );
        const key = `${m.contentScope}:${m.targetId}:${m.contentVersion}`;
        return this.toContentModerationDto(
          client,
          m,
          matches,
          activeNumsByKey.get(key) ?? [],
        );
      }),
    );

    if (input.targetType === 'match_evidence') {
      return {
        supported: false,
        unsupportedReason:
          'El ocultamiento de evidencias deportivas está deshabilitado hasta aprobar una vía de revisión autorizada.',
        hideableScopes: [],
        activeHides,
      };
    }
    if (input.targetType === 'user') {
      return {
        supported: false,
        unsupportedReason:
          'El ocultamiento directo de nombres de usuario no está habilitado; aplica una suspensión temporal si corresponde.',
        hideableScopes: [],
        activeHides,
      };
    }

    const hideableScopes = candidates.map((c) => {
      const currentFieldMatches = c.liveVersion === c.reportedVersion;
      const alreadyHiddenByCase = activeHides.some(
        (h) =>
          h.contentScope === c.scope && h.contentVersion === c.reportedVersion,
      );
      const key = `${c.scope}:${c.targetId}:${c.reportedVersion}`;
      const allActiveForVersion = activeNumsByKey.get(key) ?? [];
      const isCurrentlyHidden =
        currentFieldMatches && allActiveForVersion.length > 0;
      let disabledReason: string | null = null;
      if (input.caseStatus !== 'in_review') {
        disabledReason =
          'El expediente debe estar En revisión para aplicar ocultamientos.';
      } else if (!currentFieldMatches) {
        disabledReason =
          'El contenido cambió tras la denuncia; no se puede ocultar la versión nueva.';
      } else if (alreadyHiddenByCase) {
        disabledReason = 'Esta versión ya fue ocultada desde este expediente.';
      }
      return {
        contentScope: c.scope,
        label: SCOPE_LABELS[c.scope],
        reportedFieldVersion: c.reportedVersion,
        currentFieldMatches,
        alreadyHiddenByCase,
        isCurrentlyHidden,
        canHide: disabledReason === null,
        disabledReason,
      };
    });

    return {
      supported: hideableScopes.length > 0,
      unsupportedReason:
        hideableScopes.length === 0
          ? 'No hay campos moderables disponibles en la captura de esta denuncia.'
          : null,
      hideableScopes,
      activeHides,
    };
  }

  async verifyMeasureForCaseCloseInTx(
    client: PoolClient,
    caseId: string,
    measureId: string,
    expectedTarget: {
      reportedUserId: string | null;
      tournamentId: string | null;
    },
  ): Promise<{ id: string; measureRef: string }> {
    const linked = await this.repo.findLinkedMeasureForCaseClose(
      client,
      caseId,
      measureId,
    );
    if (!linked) {
      throw new ApiError(
        409,
        'MEASURE_NOT_LINKED_TO_CASE',
        'La medida seleccionada no está registrada ni vinculada a este expediente.',
      );
    }
    const matchesUser =
      linked.targetUserId !== null &&
      linked.targetUserId === expectedTarget.reportedUserId;
    const matchesTournament =
      linked.targetTournamentId !== null &&
      linked.targetTournamentId === expectedTarget.tournamentId;
    if (!matchesUser && !matchesTournament) {
      throw new ApiError(
        409,
        'CASE_MEASURE_TARGET_MISMATCH',
        'La medida vinculada no coincide con el recurso denunciado en el expediente.',
      );
    }
    return {
      id: linked.id,
      measureRef: formatMeasureRef(linked.measureNumber),
    };
  }
}
