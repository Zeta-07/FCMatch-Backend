import type { PoolClient } from 'pg';
import { ApiError } from '../../../shared/errors/api-error.js';
import type { SocialLimitsConfig } from '../../../shared/config/social.js';
import type { BrowserContext } from '../../../shared/types/browser-context.js';
import type { SessionsService } from '../../users/service/sessions.js';
import type { ProfilesService } from '../../users/service/profiles.js';
import type {
  BlockedUserItem,
  BlockedUsersPage,
  FriendsService,
} from '../../friends/service/friends.js';
import type { SocialPagination } from '../../friends/dto/friends.js';
import type { TournamentsService } from '../../tournaments/service/tournaments.js';
import type { MatchesService } from '../../matches/service/matches.js';
import type { CreateSafetyReportInput } from '../dto/safety.js';
import { SafetyRepository } from '../repository/safety.js';
import { contentVersionHash } from './content-moderation.js';

export type BlockUserResult = {
  blocked: BlockedUserItem;
};

export type SafetyReportReceipt = {
  id: string;
  status: 'received';
  createdAt: string;
};

export interface SafetyReportProjectionPort {
  projectFromSafetyReportInTx(
    client: PoolClient,
    report: {
      readonly id: string;
      readonly targetType: CreateSafetyReportInput['targetType'];
      readonly category: CreateSafetyReportInput['category'];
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
    },
  ): Promise<void>;
}

const notFound = (message = 'Recurso no encontrado.') =>
  new ApiError(404, 'NOT_FOUND', message);

export class SafetyService {
  constructor(
    private readonly repo: SafetyRepository,
    private readonly sessions: SessionsService,
    private readonly friends: FriendsService,
    private readonly profiles: ProfilesService,
    private readonly limits: SocialLimitsConfig,
    private readonly tournaments?: TournamentsService,
    private readonly matches?: MatchesService,
    private readonly adminProjector?: SafetyReportProjectionPort,
  ) {}

  async listBlocks(
    access: string,
    context: BrowserContext,
    query: SocialPagination,
  ): Promise<BlockedUsersPage> {
    return this.friends.listBlocks(access, context, query);
  }

  async blockUser(
    access: string,
    context: BrowserContext,
    targetPublicId: string,
  ): Promise<BlockUserResult> {
    const targetId = await this.friends.resolveTargetUserId(targetPublicId);
    if (!targetId) throw notFound('Usuario no encontrado.');
    const blocked = await this.sessions.authorizedWithUsers(
      access,
      context,
      [targetId],
      async (client, actor) => {
        const item = await this.friends.blockAndCleanupInTx(
          client,
          actor.id,
          targetId,
        );
        if (this.tournaments) {
          await this.tournaments.invalidatePendingInvitationsForBlock(
            client,
            actor.id,
            targetId,
          );
        }
        return item;
      },
    );
    return { blocked };
  }

  async unblockUser(
    access: string,
    context: BrowserContext,
    targetPublicId: string,
  ): Promise<void> {
    return this.friends.unblockUser(access, context, targetPublicId);
  }

  async createReport(
    access: string,
    context: BrowserContext,
    input: CreateSafetyReportInput,
  ): Promise<SafetyReportReceipt> {
    return this.sessions.authorized(access, context, async (client, actor) => {
      let targetId: string;
      let reportedUserId: string | null;
      let tournamentId: string | null = null;
      let matchId: string | null = null;
      let contentVersion: string;
      let contextSnapshot: Record<string, unknown>;
      let retentionCandidate:
        | {
            readonly kind: 'avatar' | 'match_evidence';
            readonly sourceId: string;
            readonly sourceKey: string;
            readonly sourceVersion: string;
            readonly contentType: string | null;
            readonly sizeBytes: number | null;
          }
        | undefined;

      if (
        input.targetType === 'user' ||
        input.targetType === 'profile' ||
        input.targetType === 'avatar'
      ) {
        const target = await this.profiles.inspectForSafetyReport(
          client,
          input.targetId,
        );
        if (!target) throw notFound('Usuario no encontrado.');
        if (target.id === actor.id) {
          throw new ApiError(
            422,
            'VALIDATION_ERROR',
            'No puedes denunciarte a ti mismo.',
          );
        }
        if (input.targetType === 'avatar' && !target.avatarKey) {
          throw notFound(
            'El usuario no tiene un avatar activo para denunciar.',
          );
        }
        targetId = target.id;
        reportedUserId = target.id;
        contentVersion =
          input.targetType === 'user'
            ? contentVersionHash({
                v: 1,
                targetType: 'user',
                targetId: target.id,
                username: target.username,
                publicNumber: target.publicNumber,
              })
            : input.targetType === 'profile'
              ? contentVersionHash({
                  v: 1,
                  targetType: 'profile',
                  targetId: target.id,
                  username: target.username,
                  leagueName: target.leagueName,
                  avatarKey: target.avatarKey,
                })
              : contentVersionHash({
                  v: 1,
                  targetType: 'avatar',
                  targetId: target.id,
                  avatarKey: target.avatarKey,
                });
        // Metadatos y snapshot textuales; sin copias adicionales de imágenes en R2.
        contextSnapshot = {
          targetType: input.targetType,
          publicId: target.publicId,
          publicNumber: target.publicNumber,
          username: target.username,
          leagueName: target.leagueName,
          avatarKeyRef: target.avatarKey,
        };
        if (input.targetType === 'avatar' && target.avatarKey) {
          retentionCandidate = {
            kind: 'avatar',
            sourceId: target.avatarKey,
            sourceKey: target.avatarKey,
            sourceVersion: contentVersion,
            contentType: null,
            sizeBytes: null,
          };
        }
      } else if (
        input.targetType === 'tournament_name' ||
        input.targetType === 'tournament_description'
      ) {
        if (!this.tournaments) throw notFound('Torneo no encontrado.');
        const tournament = await this.tournaments.inspectForSafetyReport(
          client,
          actor.id,
          input.targetId,
        );
        if (!tournament) throw notFound('Torneo no encontrado.');
        if (tournament.organizerId === actor.id) {
          throw new ApiError(
            422,
            'VALIDATION_ERROR',
            'No puedes denunciar tu propio torneo.',
          );
        }
        if (
          input.targetType === 'tournament_description' &&
          !tournament.description
        ) {
          throw notFound('El torneo no tiene una descripción para denunciar.');
        }
        targetId = tournament.id;
        reportedUserId = tournament.organizerId;
        tournamentId = tournament.id;
        contentVersion = contentVersionHash({
          v: 1,
          targetType: input.targetType,
          tournamentId: tournament.id,
          value:
            input.targetType === 'tournament_name'
              ? tournament.name
              : tournament.description,
        });
        contextSnapshot = {
          targetType: input.targetType,
          tournamentId: tournament.id,
          status: tournament.status,
          name: tournament.name,
          description: tournament.description,
        };
      } else {
        if (!this.matches) throw notFound('Evidencia no encontrada.');
        const evidence = await this.matches.inspectEvidenceForSafetyReport(
          client,
          actor.id,
          input.targetId,
        );
        if (!evidence) throw notFound('Evidencia no encontrada.');
        if (evidence.reporterId === actor.id) {
          throw new ApiError(
            422,
            'VALIDATION_ERROR',
            'No puedes denunciar tu propia evidencia.',
          );
        }
        targetId = evidence.evidenceId;
        reportedUserId = evidence.reporterId;
        tournamentId = evidence.tournamentId;
        matchId = evidence.matchId;
        contentVersion = contentVersionHash({
          v: 1,
          targetType: 'match_evidence',
          evidenceId: evidence.evidenceId,
          objectKey: evidence.objectKey,
          contentType: evidence.contentType,
          size: evidence.size,
        });
        // Metadatos y referencia textual; sin copia adicional de la imagen en R2.
        contextSnapshot = {
          targetType: 'match_evidence',
          evidenceId: evidence.evidenceId,
          matchId: evidence.matchId,
          tournamentId: evidence.tournamentId,
          objectKeyRef: evidence.objectKey,
          contentType: evidence.contentType,
          size: evidence.size,
          uploadedAt: evidence.createdAt,
        };
        retentionCandidate = {
          kind: 'match_evidence',
          sourceId: evidence.evidenceId,
          sourceKey: evidence.objectKey,
          sourceVersion: contentVersion,
          contentType: evidence.contentType,
          sizeBytes: evidence.size,
        };
      }

      // Los duplicados por (denunciante, objeto, content_version) no consumen cuota (decisión 20/12/2026).
      const duplicate = await this.repo.findDuplicate(
        client,
        actor.id,
        input.targetType,
        targetId,
        contentVersion,
      );
      if (duplicate) {
        throw new ApiError(
          409,
          'REPORT_ALREADY_SUBMITTED',
          'Ya enviaste una denuncia para esta versión del contenido.',
        );
      }

      const reportsHour = await this.repo.countReportsSince(
        client,
        actor.id,
        60,
      );
      if (reportsHour >= this.limits.safetyReports.maxPerHour) {
        throw new ApiError(
          429,
          'RATE_LIMITED',
          'Alcanzaste el límite de denuncias por hora. Inténtalo más tarde.',
          [{ retryAfter: 3600 }],
        );
      }
      const reportsDay = await this.repo.countReportsSince(
        client,
        actor.id,
        1_440,
      );
      if (reportsDay >= this.limits.safetyReports.maxPerDay) {
        throw new ApiError(
          429,
          'RATE_LIMITED',
          'Alcanzaste el límite diario de denuncias. Inténtalo mañana.',
          [{ retryAfter: 86_400 }],
        );
      }

      try {
        const created = await this.repo.insertReport(client, {
          reporterUserId: actor.id,
          reportedUserId,
          targetType: input.targetType,
          targetId,
          tournamentId,
          matchId,
          contentVersion,
          category: input.category,
          detail: input.detail ?? null,
          contextSnapshot,
        });
        if (this.adminProjector) {
          await this.adminProjector.projectFromSafetyReportInTx(client, {
            id: created.id,
            targetType: input.targetType,
            category: input.category,
            reportedUserId,
            tournamentId,
            matchId,
            createdAt: created.created_at.toISOString(),
            ...(retentionCandidate ? { retentionCandidate } : {}),
          });
        }
        return {
          id: created.id,
          status: created.status,
          createdAt: created.created_at.toISOString(),
        };
      } catch (error) {
        const db = error as { code?: string; constraint?: string };
        if (
          db.code === '23505' &&
          db.constraint === 'safety_reports_dedup_uq'
        ) {
          throw new ApiError(
            409,
            'REPORT_ALREADY_SUBMITTED',
            'Ya enviaste una denuncia para esta versión del contenido.',
          );
        }
        throw error;
      }
    });
  }
}
