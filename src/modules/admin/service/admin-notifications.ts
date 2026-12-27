import { z } from 'zod';
import { ApiError } from '../../../shared/errors/api-error.js';
import type { AdminAuthConfig } from '../../../shared/config/admin-auth.js';
import type { AdminBrowserContext } from '../../../shared/types/admin-browser-context.js';
import type { AdminAuthService } from './admin-auth.js';
import {
  ADMIN_DEFAULT_LIMIT,
  decodeAdminCursor,
  encodeAdminCursor,
  listAdminNotificationsQuery,
  markAllAdminNotificationsReadBody,
} from '../dto/admin-queries.js';
import {
  AdminNotificationsRepository,
  type AdminNotificationRow,
  type AdminNotificationTarget,
  type AdminNotificationType,
} from '../repository/admin-notifications.js';
import { parseDto } from '../../../shared/utils/parse-dto.js';

const NOTIFICATIONS_CURSOR_DOMAIN = 'admin_notifications:v1';
const notifCursorKeySchema = z.strictObject({
  seq: z.number().int().min(1),
});

export interface AdminNotificationItemDto {
  readonly id: string;
  readonly seq: number;
  readonly type: AdminNotificationType;
  readonly target: AdminNotificationTarget;
  readonly readAt: string | null;
  readonly createdAt: string;
}

function toDto(row: AdminNotificationRow): AdminNotificationItemDto {
  return {
    id: row.id,
    seq: Number(row.seq),
    type: row.type,
    target:
      row.target.kind === 'safety_case'
        ? { kind: 'safety_case', id: row.target.id }
        : { kind: row.target.kind },
    readAt: row.readAt,
    createdAt: row.createdAt,
  };
}

export class AdminNotificationsService {
  constructor(
    private readonly repo: AdminNotificationsRepository,
    private readonly adminAuth: AdminAuthService,
    private readonly config: AdminAuthConfig,
  ) {}

  async list(access: string, context: AdminBrowserContext, rawQuery: unknown) {
    return this.adminAuth.authorized(
      access,
      context,
      async (client, owner) => {
        const query = parseDto(listAdminNotificationsQuery, rawQuery);
        const limit = query.limit ?? ADMIN_DEFAULT_LIMIT;

        const scope = {
          adminId: owner.id,
          filter: query.filter,
          type: query.type,
        };
        const afterSeq = query.cursor
          ? decodeAdminCursor(
              this.config.csrfSecret,
              NOTIFICATIONS_CURSOR_DOMAIN,
              query.cursor,
              scope,
              notifCursorKeySchema,
            ).seq
          : undefined;

        const [rows, summary] = await Promise.all([
          this.repo.list(client, owner.id, {
            filter: query.filter,
            type: query.type,
            limit,
            ...(afterSeq !== undefined ? { afterSeq } : {}),
          }),
          this.repo.unreadSummary(client, owner.id),
        ]);

        const hasNext = rows.length > limit;
        const pageRows = hasNext ? rows.slice(0, limit) : rows;
        const last = pageRows[pageRows.length - 1];
        const nextCursor =
          hasNext && last
            ? encodeAdminCursor(
                this.config.csrfSecret,
                NOTIFICATIONS_CURSOR_DOMAIN,
                scope,
                { seq: Number(last.seq) },
              )
            : null;

        return {
          limit,
          unreadCount: summary.unreadCount,
          latestSeq: summary.latestSeq,
          nextCursor,
          hasNext,
          items: pageRows.map(toDto),
        };
      },
      {
        readOnly: true,
        extendIdle: true,
        requiredCapability: 'admin.notifications.read',
      },
    );
  }

  /**
   * Lectura pasiva de la campana: NUNCA extiende idle_expires_at (decisión #233 / D5).
   */
  async unreadCount(access: string, context: AdminBrowserContext) {
    return this.adminAuth.authorized(
      access,
      context,
      async (client, owner) => this.repo.unreadSummary(client, owner.id),
      {
        readOnly: true,
        extendIdle: false,
        requiredCapability: 'admin.notifications.read',
      },
    );
  }

  async markRead(
    access: string,
    context: AdminBrowserContext,
    notificationId: string,
  ) {
    return this.adminAuth.authorized(
      access,
      context,
      async (client, owner) => {
        const updated = await this.repo.markRead(
          client,
          owner.id,
          notificationId,
        );
        if (!updated) {
          throw new ApiError(
            404,
            'NOT_FOUND',
            'El aviso administrativo solicitado no existe.',
          );
        }
        const summary = await this.repo.unreadSummary(client, owner.id);
        return {
          item: toDto(updated),
          unreadCount: summary.unreadCount,
          latestSeq: summary.latestSeq,
        };
      },
      {
        readOnly: false,
        extendIdle: true,
        requiredCapability: 'admin.notifications.manage',
      },
    );
  }

  async markAllRead(
    access: string,
    context: AdminBrowserContext,
    rawBody: unknown,
  ) {
    return this.adminAuth.authorized(
      access,
      context,
      async (client, owner) => {
        const body = parseDto(markAllAdminNotificationsReadBody, rawBody);
        const updatedCount = await this.repo.markAllReadUpTo(
          client,
          owner.id,
          body.upToSeq,
        );
        const summary = await this.repo.unreadSummary(client, owner.id);
        return {
          updatedCount,
          unreadCount: summary.unreadCount,
          latestSeq: summary.latestSeq,
        };
      },
      {
        readOnly: false,
        extendIdle: true,
        requiredCapability: 'admin.notifications.manage',
      },
    );
  }
}
