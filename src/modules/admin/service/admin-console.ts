import { z } from 'zod';
import { ApiError } from '../../../shared/errors/api-error.js';
import type { Config } from '../../../shared/config/env.js';
import type { AdminAuthConfig } from '../../../shared/config/admin-auth.js';
import type { AdminBrowserContext } from '../../../shared/types/admin-browser-context.js';
import type { AvatarStorage } from '../../../shared/storage/avatars.js';
import { parseDto } from '../../../shared/utils/parse-dto.js';
import type { AdminAuthService } from './admin-auth.js';
import {
  ADMIN_DEFAULT_LIMIT,
  ADMIN_SUBLIST_DEFAULT_LIMIT,
  decodeAdminCursor,
  encodeAdminCursor,
  formatCaseRef,
  listAdminAuditQuery,
  listAdminMatchesQuery,
  listAdminTournamentMatchesQuery,
  listAdminTournamentMembersQuery,
  listAdminTournamentsQuery,
  listAdminUsersQuery,
  listAdminUserTournamentsQuery,
  parseCaseNumberQuery,
  validateTournamentMatchPhaseRound,
} from '../dto/admin-queries.js';
import {
  AdminReadRepository,
  type AdminAuditEventRow,
  type AdminMatchRow,
  type AdminUserListRow,
} from '../repository/admin-read.js';
import { formatMeasureRef } from '../dto/admin-measures.js';
import { safeAvatarUrl, type AdminUserSummaryRefDto } from './admin-cases.js';

const USERS_CURSOR_DOMAIN = 'admin_users:v1';
const USER_TOURNAMENTS_CURSOR_DOMAIN = 'admin_user_tournaments:v1';
const TOURNAMENTS_CURSOR_DOMAIN = 'admin_tournaments:v1';
const TOURNAMENT_MEMBERS_CURSOR_DOMAIN = 'admin_tournament_members:v1';
const MATCHES_CURSOR_DOMAIN = 'admin_matches:v1';
const AUDIT_CURSOR_DOMAIN = 'admin_audit:v1';

const valueIdCursorSchema = z.strictObject({
  v: z.string().max(160),
  id: z.uuid(),
});

const tsIdCursorSchema = z.strictObject({
  ts: z.string().min(10).max(64),
  id: z.uuid(),
});

export class AdminConsoleService {
  constructor(
    private readonly repo: AdminReadRepository,
    private readonly adminAuth: AdminAuthService,
    private readonly adminConfig: AdminAuthConfig,
    private readonly appConfig: Config,
    private readonly avatarStorage: AvatarStorage | null,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private projectUserAccountState(row: AdminUserListRow) {
    const activeMeasure =
      row.activeMeasureId &&
      row.activeMeasureNumber &&
      row.activeMeasureMode &&
      row.activeMeasureStartsAt &&
      row.activeMeasureExpiresAt &&
      row.activeMeasureReason
        ? {
            id: row.activeMeasureId,
            measureRef: formatMeasureRef(row.activeMeasureNumber),
            mode: row.activeMeasureMode,
            startsAt: row.activeMeasureStartsAt,
            expiresAt: row.activeMeasureExpiresAt,
            reason: row.activeMeasureReason,
            primaryCaseId: row.activeMeasurePrimaryCaseId,
            primaryCaseRef: row.activeMeasurePrimaryCaseNumber
              ? formatCaseRef(row.activeMeasurePrimaryCaseNumber)
              : null,
          }
        : null;
    const accountStatus = activeMeasure
      ? activeMeasure.mode
      : row.emailVerified
        ? ('active' as const)
        : ('email_unverified' as const);
    return { accountStatus, activeMeasure };
  }

  async verifyUserExists(
    client: Parameters<AdminReadRepository['userExists']>[0],
    id: string,
  ) {
    return this.repo.userExists(client, id);
  }

  async verifyTournamentExists(
    client: Parameters<AdminReadRepository['tournamentExists']>[0],
    id: string,
  ) {
    return this.repo.tournamentExists(client, id);
  }

  async getDashboard(access: string, context: AdminBrowserContext) {
    return this.adminAuth.authorized(
      access,
      context,
      async (client, owner) => {
        const currentNow = this.now();
        const counts = await this.repo.dashboardCounts(
          client,
          owner.id,
          currentNow,
        );
        return {
          ...counts,
          observedAt: currentNow.toISOString(),
        };
      },
      {
        readOnly: true,
        extendIdle: true,
        requiredCapability: 'admin.dashboard.read',
      },
    );
  }

  async getSystemStatus(access: string, context: AdminBrowserContext) {
    return this.adminAuth.authorized(
      access,
      context,
      async (client) => {
        const observedAt = new Date().toISOString();
        const db = await this.repo.systemSnapshot(client);

        const storageConfigured =
          this.appConfig.STORAGE_PROVIDER !== 'disabled';
        const mailConfigured = Boolean(
          this.appConfig.SMTP_HOST && this.appConfig.SMTP_FROM,
        );

        return {
          observedAt,
          services: {
            api: {
              status: 'operational' as const,
              source: 'live_check' as const,
              detail: 'API administrativa respondiendo con normalidad.',
              observedAt,
            },
            database: {
              status: db.databaseOk
                ? ('operational' as const)
                : ('unavailable' as const),
              source: 'live_check' as const,
              detail: db.databaseOk
                ? 'Conexión PostgreSQL verificada en vivo.'
                : 'No se pudo verificar la conexión con PostgreSQL.',
              observedAt,
            },
            storage: {
              status: storageConfigured
                ? ('configured_unverified' as const)
                : ('not_configured' as const),
              source: 'configuration' as const,
              detail: storageConfigured
                ? 'Almacenamiento configurado; disponibilidad de objetos no verificada en esta consulta.'
                : 'Almacenamiento de objetos deshabilitado en este entorno.',
              observedAt,
            },
            mail: {
              status: mailConfigured
                ? ('configured_unverified' as const)
                : ('not_configured' as const),
              source: 'configuration' as const,
              detail: mailConfigured
                ? 'Servicio SMTP configurado; la entrega real de correo no se verifica desde el panel.'
                : 'Servicio de correo no configurado en este entorno.',
              observedAt,
            },
          },
          jobs: db.jobs.map((job) => ({
            job: job.job,
            status:
              job.lastRunAt === null
                ? ('no_runs_recorded' as const)
                : job.succeeded
                  ? ('ok' as const)
                  : ('failed' as const),
            lastRunAt: job.lastRunAt,
            succeeded: job.succeeded,
            processed: job.processed,
          })),
          reconciliation: {
            pendingReportsCount: db.pendingReportsCount,
            legacyBackfilledCount: db.legacyBackfilledCount,
            lastReconciledAt: db.lastReconciledAt,
          },
        };
      },
      {
        readOnly: true,
        extendIdle: true,
        requiredCapability: 'admin.system.read',
      },
    );
  }

  async listUsers(
    access: string,
    context: AdminBrowserContext,
    rawQuery: unknown,
  ) {
    return this.adminAuth.authorized(
      access,
      context,
      async (client, owner) => {
        const query = parseDto(listAdminUsersQuery, rawQuery);
        const limit = query.limit ?? ADMIN_DEFAULT_LIMIT;
        const isCursor = query.cursor !== undefined;
        const page = isCursor ? null : (query.page ?? 1);

        const scope = {
          adminId: owner.id,
          q: query.q ?? null,
          accountStatus: query.accountStatus,
          sortBy: query.sortBy,
          sortDir: query.sortDir,
        };
        const afterCursor = query.cursor
          ? decodeAdminCursor(
              this.adminConfig.csrfSecret,
              USERS_CURSOR_DOMAIN,
              query.cursor,
              scope,
              valueIdCursorSchema,
            )
          : undefined;

        const { rows, total } = await this.repo.listUsers(client, {
          ...(query.q ? { q: query.q } : {}),
          accountStatus: query.accountStatus,
          sortBy: query.sortBy,
          sortDir: query.sortDir,
          limit,
          ...(page !== null ? { page } : {}),
          ...(afterCursor ? { afterCursor } : {}),
          now: this.now(),
        });

        const hasNext = rows.length > limit;
        const pageRows = hasNext ? rows.slice(0, limit) : rows;
        const last = pageRows[pageRows.length - 1];
        const nextCursor =
          hasNext && last
            ? encodeAdminCursor(
                this.adminConfig.csrfSecret,
                USERS_CURSOR_DOMAIN,
                scope,
                {
                  v:
                    query.sortBy === 'username'
                      ? last.usernameSort
                      : last.createdAt,
                  id: last.id,
                },
              )
            : null;

        const items = await Promise.all(
          pageRows.map(async (row) => {
            const { accountStatus, activeMeasure } =
              this.projectUserAccountState(row);
            return {
              id: row.id,
              publicId: row.publicId,
              publicNumber: row.publicNumber,
              username: row.username,
              leagueName: row.leagueName,
              avatarUrl: await safeAvatarUrl(this.avatarStorage, row.avatarKey),
              accountStatus,
              activeMeasure,
              emailVerified: row.emailVerified,
              openReportsCount: row.openReportsCount,
              tournamentsCount: row.tournamentsCount,
              createdAt: row.createdAt,
            };
          }),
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
        requiredCapability: 'admin.users.read',
      },
    );
  }

  async getUserDetail(
    access: string,
    context: AdminBrowserContext,
    userId: string,
  ) {
    return this.adminAuth.authorized(
      access,
      context,
      async (client) => {
        const row = await this.repo.findUserDetail(client, userId, this.now());
        if (!row) {
          throw new ApiError(404, 'NOT_FOUND', 'Usuario no encontrado.');
        }
        const { accountStatus, activeMeasure } =
          this.projectUserAccountState(row);
        return {
          id: row.id,
          publicId: row.publicId,
          publicNumber: row.publicNumber,
          username: row.username,
          leagueName: row.leagueName,
          avatarUrl: await safeAvatarUrl(this.avatarStorage, row.avatarKey),
          accountStatus,
          activeMeasure,
          emailVerified: row.emailVerified,
          openReportsCount: row.openReportsCount,
          totalReportsCount: row.totalReportsCount,
          tournamentsCount: row.tournamentsCount,
          organizedTournamentsCount: row.organizedTournamentsCount,
          createdAt: row.createdAt,
          updatedAt: row.updatedAt,
        };
      },
      {
        readOnly: true,
        extendIdle: true,
        requiredCapability: 'admin.users.read',
      },
    );
  }

  async listUserTournaments(
    access: string,
    context: AdminBrowserContext,
    userId: string,
    rawQuery: unknown,
  ) {
    return this.adminAuth.authorized(
      access,
      context,
      async (client, owner) => {
        const query = parseDto(listAdminUserTournamentsQuery, rawQuery);
        const limit = query.limit ?? ADMIN_SUBLIST_DEFAULT_LIMIT;
        const isCursor = query.cursor !== undefined;
        const page = isCursor ? null : (query.page ?? 1);

        const exists = await this.repo.userExists(client, userId);
        if (!exists) {
          throw new ApiError(404, 'NOT_FOUND', 'Usuario no encontrado.');
        }
        const scope = { adminId: owner.id, userId, status: query.status };
        const afterCursor = query.cursor
          ? decodeAdminCursor(
              this.adminConfig.csrfSecret,
              USER_TOURNAMENTS_CURSOR_DOMAIN,
              query.cursor,
              scope,
              tsIdCursorSchema,
            )
          : undefined;

        const { rows, total } = await this.repo.listUserTournaments(
          client,
          userId,
          {
            status: query.status,
            limit,
            ...(page !== null ? { page } : {}),
            ...(afterCursor ? { afterCursor } : {}),
          },
        );
        const hasNext = rows.length > limit;
        const pageRows = hasNext ? rows.slice(0, limit) : rows;
        const last = pageRows[pageRows.length - 1];
        const nextCursor =
          hasNext && last
            ? encodeAdminCursor(
                this.adminConfig.csrfSecret,
                USER_TOURNAMENTS_CURSOR_DOMAIN,
                scope,
                { ts: last.updatedAt, id: last.tournamentId },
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
          items: pageRows,
        };
      },
      {
        readOnly: true,
        extendIdle: true,
        requiredCapability: 'admin.users.read',
      },
    );
  }

  async listTournaments(
    access: string,
    context: AdminBrowserContext,
    rawQuery: unknown,
  ) {
    return this.adminAuth.authorized(
      access,
      context,
      async (client, owner) => {
        const query = parseDto(listAdminTournamentsQuery, rawQuery);
        const limit = query.limit ?? ADMIN_DEFAULT_LIMIT;
        const isCursor = query.cursor !== undefined;
        const page = isCursor ? null : (query.page ?? 1);

        const scope = {
          adminId: owner.id,
          q: query.q ?? null,
          status: query.status,
          format: query.format,
          sortBy: query.sortBy,
          sortDir: query.sortDir,
        };
        const afterCursor = query.cursor
          ? decodeAdminCursor(
              this.adminConfig.csrfSecret,
              TOURNAMENTS_CURSOR_DOMAIN,
              query.cursor,
              scope,
              valueIdCursorSchema,
            )
          : undefined;

        const { rows, total } = await this.repo.listTournaments(client, {
          ...(query.q ? { q: query.q } : {}),
          status: query.status,
          format: query.format,
          sortBy: query.sortBy,
          sortDir: query.sortDir,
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
                this.adminConfig.csrfSecret,
                TOURNAMENTS_CURSOR_DOMAIN,
                scope,
                {
                  v: query.sortBy === 'name' ? last.nameSort : last.sortTs,
                  id: last.id,
                },
              )
            : null;

        const items = await Promise.all(
          pageRows.map(async (row) => ({
            id: row.id,
            name: row.name,
            format: row.format,
            status: row.status,
            maxParticipants: row.maxParticipants,
            activeParticipantsCount: row.activeParticipantsCount,
            disputedMatchesCount: row.disputedMatchesCount,
            openReportsCount: row.openReportsCount,
            organizer: {
              id: row.organizerId,
              publicId: row.organizerPublicId,
              publicNumber: row.organizerPublicNumber,
              username: row.organizerUsername,
              avatarUrl: await safeAvatarUrl(
                this.avatarStorage,
                row.organizerAvatarKey,
              ),
            },
            createdAt: row.createdAt,
            updatedAt: row.updatedAt,
          })),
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
        requiredCapability: 'admin.tournaments.read',
      },
    );
  }

  async getTournamentDetail(
    access: string,
    context: AdminBrowserContext,
    tournamentId: string,
  ) {
    return this.adminAuth.authorized(
      access,
      context,
      async (client) => {
        const result = await this.repo.findTournamentDetail(
          client,
          tournamentId,
        );
        if (!result) {
          throw new ApiError(404, 'NOT_FOUND', 'Torneo no encontrado.');
        }
        const { tournament: t, collaborators } = result;
        const collaboratorDtos = await Promise.all(
          collaborators.map(async (c) => ({
            id: c.id,
            publicId: c.publicId,
            publicNumber: c.publicNumber,
            username: c.username,
            avatarUrl: await safeAvatarUrl(this.avatarStorage, c.avatarKey),
          })),
        );
        return {
          id: t.id,
          name: t.name,
          description: t.description,
          badge: t.badge,
          format: t.format,
          advanceMode: t.advanceMode,
          status: t.status,
          maxParticipants: t.maxParticipants,
          activeParticipantsCount: t.activeParticipantsCount,
          collaboratorsCount: t.collaboratorsCount,
          matchesCount: t.matchesCount,
          disputedMatchesCount: t.disputedMatchesCount,
          openReportsCount: t.openReportsCount,
          organizer: {
            id: t.organizerId,
            publicId: t.organizerPublicId,
            publicNumber: t.organizerPublicNumber,
            username: t.organizerUsername,
            avatarUrl: await safeAvatarUrl(
              this.avatarStorage,
              t.organizerAvatarKey,
            ),
          },
          collaborators: collaboratorDtos,
          createdAt: t.createdAt,
          updatedAt: t.updatedAt,
        };
      },
      {
        readOnly: true,
        extendIdle: true,
        requiredCapability: 'admin.tournaments.read',
      },
    );
  }

  async listTournamentMembers(
    access: string,
    context: AdminBrowserContext,
    tournamentId: string,
    rawQuery: unknown,
  ) {
    return this.adminAuth.authorized(
      access,
      context,
      async (client, owner) => {
        const query = parseDto(listAdminTournamentMembersQuery, rawQuery);
        const limit = query.limit ?? ADMIN_SUBLIST_DEFAULT_LIMIT;
        const isCursor = query.cursor !== undefined;
        const page = isCursor ? null : (query.page ?? 1);

        const exists = await this.repo.tournamentExists(client, tournamentId);
        if (!exists) {
          throw new ApiError(404, 'NOT_FOUND', 'Torneo no encontrado.');
        }
        const scope = {
          adminId: owner.id,
          tournamentId,
          participationStatus: query.participationStatus,
        };
        const afterCursor = query.cursor
          ? decodeAdminCursor(
              this.adminConfig.csrfSecret,
              TOURNAMENT_MEMBERS_CURSOR_DOMAIN,
              query.cursor,
              scope,
              tsIdCursorSchema,
            )
          : undefined;

        const { rows, total } = await this.repo.listTournamentMembers(
          client,
          tournamentId,
          {
            participationStatus: query.participationStatus,
            limit,
            ...(page !== null ? { page } : {}),
            ...(afterCursor ? { afterCursor } : {}),
          },
        );
        const hasNext = rows.length > limit;
        const pageRows = hasNext ? rows.slice(0, limit) : rows;
        const last = pageRows[pageRows.length - 1];
        const nextCursor =
          hasNext && last
            ? encodeAdminCursor(
                this.adminConfig.csrfSecret,
                TOURNAMENT_MEMBERS_CURSOR_DOMAIN,
                scope,
                { ts: last.createdAt, id: last.memberId },
              )
            : null;

        const items = await Promise.all(
          pageRows.map(async (row) => ({
            memberId: row.memberId,
            user: {
              id: row.userId,
              publicId: row.userPublicId,
              publicNumber: row.userPublicNumber,
              username: row.userUsername,
              avatarUrl: await safeAvatarUrl(
                this.avatarStorage,
                row.userAvatarKey,
              ),
            },
            isOrganizer: row.isOrganizer,
            isCollaborator: row.isCollaborator,
            isParticipant: row.isParticipant,
            participationStatus: row.participationStatus,
            createdAt: row.createdAt,
          })),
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
        requiredCapability: 'admin.tournaments.read',
      },
    );
  }

  private async mapMatchRow(row: AdminMatchRow) {
    const homeUser: AdminUserSummaryRefDto | null =
      row.homeUserId &&
      row.homePublicId &&
      row.homePublicNumber &&
      row.homeUsername
        ? {
            id: row.homeUserId,
            publicId: row.homePublicId,
            publicNumber: row.homePublicNumber,
            username: row.homeUsername,
            avatarUrl: await safeAvatarUrl(
              this.avatarStorage,
              row.homeAvatarKey,
            ),
          }
        : null;
    const awayUser: AdminUserSummaryRefDto | null =
      row.awayUserId &&
      row.awayPublicId &&
      row.awayPublicNumber &&
      row.awayUsername
        ? {
            id: row.awayUserId,
            publicId: row.awayPublicId,
            publicNumber: row.awayPublicNumber,
            username: row.awayUsername,
            avatarUrl: await safeAvatarUrl(
              this.avatarStorage,
              row.awayAvatarKey,
            ),
          }
        : null;

    return {
      id: row.id,
      tournamentId: row.tournamentId,
      tournamentName: row.tournamentName,
      status: row.status,
      leg: row.leg,
      phase: row.phase,
      roundNumber: row.roundNumber,
      groupNumber: row.groupNumber,
      homeUser,
      awayUser,
      confirmedHomeScore: row.confirmedHomeScore,
      confirmedAwayScore: row.confirmedAwayScore,
      reportedHomeScore: row.reportedHomeScore,
      reportedAwayScore: row.reportedAwayScore,
      hasActiveDispute: row.hasActiveDispute,
      disputeReason: row.disputeReason,
      confirmedAt: row.confirmedAt,
      createdAt: row.createdAt,
    };
  }

  async listTournamentMatches(
    access: string,
    context: AdminBrowserContext,
    tournamentId: string,
    rawQuery: unknown,
  ) {
    return this.adminAuth.authorized(
      access,
      context,
      async (client, owner) => {
        const query = parseDto(listAdminTournamentMatchesQuery, rawQuery);
        const limit = query.limit ?? ADMIN_SUBLIST_DEFAULT_LIMIT;
        const isCursor = query.cursor !== undefined;
        const page = isCursor ? null : (query.page ?? 1);

        const info = await this.repo.findTournamentFormat(client, tournamentId);
        if (!info) {
          throw new ApiError(404, 'NOT_FOUND', 'Torneo no encontrado.');
        }
        validateTournamentMatchPhaseRound(
          info.format,
          query.phase,
          query.round,
        );
        const scope = {
          adminId: owner.id,
          tournamentId,
          status: query.status,
          phase: query.phase,
          round: query.round ?? null,
          sortDir: 'desc',
        };
        const afterCursor = query.cursor
          ? decodeAdminCursor(
              this.adminConfig.csrfSecret,
              MATCHES_CURSOR_DOMAIN,
              query.cursor,
              scope,
              tsIdCursorSchema,
            )
          : undefined;

        const { rows, total } = await this.repo.listMatches(client, {
          tournamentId,
          status: query.status,
          phase: query.phase,
          ...(query.round !== undefined ? { round: query.round } : {}),
          sortDir: 'desc',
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
                this.adminConfig.csrfSecret,
                MATCHES_CURSOR_DOMAIN,
                scope,
                { ts: last.createdAt, id: last.id },
              )
            : null;

        const items = await Promise.all(
          pageRows.map((row) => this.mapMatchRow(row)),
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
        requiredCapability: 'admin.matches.read',
      },
    );
  }

  async listMatches(
    access: string,
    context: AdminBrowserContext,
    rawQuery: unknown,
  ) {
    return this.adminAuth.authorized(
      access,
      context,
      async (client, owner) => {
        const query = parseDto(listAdminMatchesQuery, rawQuery);
        const limit = query.limit ?? ADMIN_DEFAULT_LIMIT;
        const isCursor = query.cursor !== undefined;
        const page = isCursor ? null : (query.page ?? 1);

        const scope = {
          adminId: owner.id,
          tournamentId: query.tournamentId ?? null,
          status: query.status,
          q: query.q ?? null,
          sortDir: query.sortDir,
        };
        const afterCursor = query.cursor
          ? decodeAdminCursor(
              this.adminConfig.csrfSecret,
              MATCHES_CURSOR_DOMAIN,
              query.cursor,
              scope,
              tsIdCursorSchema,
            )
          : undefined;

        const { rows, total } = await this.repo.listMatches(client, {
          ...(query.tournamentId ? { tournamentId: query.tournamentId } : {}),
          status: query.status,
          ...(query.q ? { q: query.q } : {}),
          sortDir: query.sortDir,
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
                this.adminConfig.csrfSecret,
                MATCHES_CURSOR_DOMAIN,
                scope,
                { ts: last.createdAt, id: last.id },
              )
            : null;

        const items = await Promise.all(
          pageRows.map((row) => this.mapMatchRow(row)),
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
        requiredCapability: 'admin.matches.read',
      },
    );
  }

  async getMatchDetail(
    access: string,
    context: AdminBrowserContext,
    matchId: string,
  ) {
    return this.adminAuth.authorized(
      access,
      context,
      async (client) => {
        const row = await this.repo.findMatchDetail(client, matchId);
        if (!row) {
          throw new ApiError(404, 'NOT_FOUND', 'Partido no encontrado.');
        }
        const base = await this.mapMatchRow(row);
        return {
          ...base,
          tournamentFormat: row.tournamentFormat,
          tournamentStatus: row.tournamentStatus,
          reportedAt: row.reportedAt,
          disputeOpenedAt: row.disputeOpenedAt,
          disputeResolvedAt: row.disputeResolvedAt,
          evidenceCount: row.evidenceCount,
          relatedReportsCount: row.relatedReportsCount,
        };
      },
      {
        readOnly: true,
        extendIdle: true,
        requiredCapability: 'admin.matches.read',
      },
    );
  }

  private mapAuditRow(row: AdminAuditEventRow) {
    return {
      id: row.id,
      occurredAt: row.occurredAt,
      actorType: row.actorType,
      action: row.action,
      resourceType: row.resourceType,
      resourceId: row.resourceId,
      caseId: row.caseId,
      caseRef: row.caseNumber ? formatCaseRef(row.caseNumber) : null,
      outcome: row.outcome,
      reason: row.reason,
      correlationId: row.correlationId,
      metadata: row.metadata ?? {},
    };
  }

  async listAuditEvents(
    access: string,
    context: AdminBrowserContext,
    rawQuery: unknown,
  ) {
    return this.adminAuth.authorized(
      access,
      context,
      async (client, owner) => {
        const query = parseDto(listAdminAuditQuery, rawQuery);
        const limit = query.limit ?? ADMIN_DEFAULT_LIMIT;
        const caseNumber = query.q ? parseCaseNumberQuery(query.q) : null;

        const scope = {
          adminId: owner.id,
          q: query.q ?? null,
          action: query.action ?? null,
          outcome: query.outcome,
          resourceType: query.resourceType ?? null,
          from: query.from?.toISOString() ?? null,
          to: query.to?.toISOString() ?? null,
        };
        const after = query.cursor
          ? decodeAdminCursor(
              this.adminConfig.csrfSecret,
              AUDIT_CURSOR_DOMAIN,
              query.cursor,
              scope,
              tsIdCursorSchema,
            )
          : undefined;

        const rows = await this.repo.listAuditEvents(client, {
          caseNumber,
          ...(query.q ? { q: query.q } : {}),
          ...(query.action ? { action: query.action } : {}),
          outcome: query.outcome,
          ...(query.resourceType ? { resourceType: query.resourceType } : {}),
          ...(query.from ? { from: query.from } : {}),
          ...(query.to ? { to: query.to } : {}),
          limit,
          ...(after ? { after: { occurredAt: after.ts, id: after.id } } : {}),
        });

        const hasNext = rows.length > limit;
        const pageRows = hasNext ? rows.slice(0, limit) : rows;
        const last = pageRows[pageRows.length - 1];
        const nextCursor =
          hasNext && last
            ? encodeAdminCursor(
                this.adminConfig.csrfSecret,
                AUDIT_CURSOR_DOMAIN,
                scope,
                { ts: last.occurredAt, id: last.id },
              )
            : null;

        return {
          limit,
          nextCursor,
          hasNext,
          items: pageRows.map((row) => this.mapAuditRow(row)),
        };
      },
      {
        readOnly: true,
        extendIdle: true,
        requiredCapability: 'admin.audit.read',
      },
    );
  }

  async getAuditEvent(
    access: string,
    context: AdminBrowserContext,
    eventId: string,
  ) {
    return this.adminAuth.authorized(
      access,
      context,
      async (client) => {
        const row = await this.repo.findAuditEventById(client, eventId);
        if (!row) {
          throw new ApiError(
            404,
            'NOT_FOUND',
            'Evento de auditoría no encontrado.',
          );
        }
        return this.mapAuditRow(row);
      },
      {
        readOnly: true,
        extendIdle: true,
        requiredCapability: 'admin.audit.read',
      },
    );
  }
}
