import { createHmac, timingSafeEqual } from 'node:crypto';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { ApiError } from '../../../shared/errors/api-error.js';
import type { BrowserContext } from '../../users/service/access-token.js';
import type { SessionsService } from '../../users/service/sessions.js';
import { parseDto } from '../../../shared/utils/parse-dto.js';
import {
  notificationCursor,
  notificationEvent,
  notificationId,
} from '../dto/notifications.js';
import type {
  NotificationEvent,
  NotificationFilter,
  NotificationItem,
  NotificationStore,
} from '../types.js';
import { NotificationsRepository } from '../repository/notifications.js';

type ListInput = {
  limit: number;
  filter: NotificationFilter;
  cursor?: string | undefined;
};
const listInput = z.strictObject({
  limit: z.number().int().min(1).max(50),
  filter: z.enum(['all', 'read', 'unread']),
  cursor: z.string().min(1).max(2048).optional(),
});
const phaseInput = z.strictObject({
  tournamentId: notificationId,
  phaseId: notificationId,
  moderatorIds: z.array(notificationId),
  participantIds: z.array(notificationId),
});
const invalidCursor = () =>
  new ApiError(422, 'VALIDATION_ERROR', 'El cursor no es válido.');

async function emitWith(
  repo: NotificationStore,
  client: PoolClient,
  event: NotificationEvent,
): Promise<number> {
  const valid = parseDto(notificationEvent, event);
  if (!valid.recipientIds.length) return 0;
  return repo.insert(client, {
    ...valid,
    recipientIds: [
      ...new Set(valid.recipientIds.map((id) => id.toLowerCase())),
    ].sort(),
  });
}
function phaseEvent(input: z.infer<typeof phaseInput>): NotificationEvent {
  const valid = parseDto(phaseInput, input);
  return {
    eventKey: `phase:${valid.phaseId.toLowerCase()}`,
    type: 'phase_started',
    target: {
      kind: 'tournament',
      id: valid.tournamentId.toLowerCase(),
      section: 'matches',
    },
    recipientIds: [...valid.moderatorIds, ...valid.participantIds],
  };
}
// No pool/transaction is created here: the domain producer supplies its own client.
export async function refreshReportNotification(
  client: PoolClient,
  event: NotificationEvent,
) {
  const valid = parseDto(notificationEvent, event);
  if (valid.type !== 'result_reported')
    throw new Error('Evento de reporte requerido.');
  await new NotificationsRepository().refreshReport(client, valid);
}
export function emit(
  client: PoolClient,
  event: NotificationEvent,
): Promise<number> {
  return emitWith(new NotificationsRepository(), client, event);
}

// Boundary for domain readers: never expose event keys in the public inbox.
export async function removalNotificationAudit(
  client: PoolClient,
  userId: string,
  id: string,
  tournamentId: string,
) {
  const event = await new NotificationsRepository().ownedRemoval(
    client,
    userId,
    id,
  );
  const key = event?.event_key.match(/^member-removal:([0-9a-f-]{36})$/i)?.[1];
  if (
    !event ||
    !key ||
    !notificationId.safeParse(key).success ||
    ![
      'participation_ended',
      'participation_withdrawn',
      'participation_expelled',
      'participation_disqualified',
    ].includes(event.type) ||
    event.target.kind !== 'tournament' ||
    event.target.id !== tournamentId
  ) {
    throw new ApiError(
      404,
      'NOT_FOUND',
      'El aviso de baja no está disponible.',
    );
  }
  return { auditId: key, type: event.type };
}
export function emitPhaseStarted(
  client: PoolClient,
  input: z.infer<typeof phaseInput>,
): Promise<number> {
  return emit(client, phaseEvent(input));
}

function safeItem(item: NotificationItem): NotificationItem {
  // Explicit projection prevents accidental disclosure of future repository fields.
  const target =
    item.target.kind === 'tournament'
      ? {
          kind: item.target.kind,
          id: item.target.id,
          section: item.target.section,
        }
      : { kind: item.target.kind, id: item.target.id };
  return {
    id: item.id,
    type: item.type,
    target,
    readAt: item.readAt,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };
}

export class NotificationsService {
  constructor(
    private readonly repo: NotificationStore,
    private readonly sessions: SessionsService,
    private readonly cursorSecret: string,
  ) {
    if (!cursorSecret) throw new Error('Falta el secreto de cursores.');
  }
  private mac(payload: string) {
    return createHmac('sha256', this.cursorSecret)
      .update(`notifications:v1\0${payload}`)
      .digest();
  }
  private decode(cursor: string, userId: string, input: ListInput) {
    if (
      cursor.length > 2048 ||
      !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(cursor)
    )
      throw invalidCursor();
    const [payload, signature] = cursor.split('.') as [string, string];
    const received = Buffer.from(signature, 'base64url');
    if (
      received.toString('base64url') !== signature ||
      received.length !== 32 ||
      !timingSafeEqual(received, this.mac(payload))
    )
      throw invalidCursor();
    let value: unknown;
    try {
      const bytes = Buffer.from(payload, 'base64url');
      if (bytes.toString('base64url') !== payload) throw invalidCursor();
      value = JSON.parse(bytes.toString('utf8')) as unknown;
    } catch {
      throw invalidCursor();
    }
    const parsed = notificationCursor.safeParse(value);
    if (
      !parsed.success ||
      parsed.data.userId !== userId ||
      parsed.data.filter !== input.filter ||
      parsed.data.limit !== input.limit
    )
      throw invalidCursor();
    return { createdAt: parsed.data.createdAt, id: parsed.data.id };
  }
  private encode(item: NotificationItem, userId: string, input: ListInput) {
    const value = notificationCursor.parse({
      version: 1,
      purpose: 'notifications:v1',
      userId,
      filter: input.filter,
      limit: input.limit,
      order: 'created_at_desc,id_desc',
      createdAt: item.createdAt,
      id: item.id,
    });
    const payload = Buffer.from(JSON.stringify(value)).toString('base64url');
    return `${payload}.${this.mac(payload).toString('base64url')}`;
  }
  async list(access: string, context: BrowserContext, input: ListInput) {
    const query = parseDto(listInput, input);
    return this.sessions.authorized(
      access,
      context,
      async (client, user) => {
        const after = query.cursor
          ? this.decode(query.cursor, user.id, query)
          : undefined;
        const rows = await this.repo.list(client, user.id, {
          limit: query.limit,
          filter: query.filter,
          ...(after ? { after } : {}),
        });
        const items = rows.slice(0, query.limit).map(safeItem);
        return {
          items,
          nextCursor:
            rows.length > query.limit && items.length
              ? this.encode(items[items.length - 1]!, user.id, query)
              : null,
        };
      },
      true,
    );
  }
  async unreadCount(access: string, context: BrowserContext) {
    return this.sessions.authorized(
      access,
      context,
      async (client, user) => ({
        unreadCount: await this.repo.unreadCount(client, user.id),
      }),
      true,
    );
  }
  async markRead(access: string, context: BrowserContext, id: string) {
    const key = parseDto(notificationId, id);
    return this.sessions.authorized(
      access,
      context,
      async (client, user) => {
        const item = await this.repo.markRead(client, user.id, key);
        if (!item)
          throw new ApiError(
            404,
            'NOT_FOUND',
            'No se encontró la notificación.',
          );
        return safeItem(item);
      },
      false,
    );
  }
  async markAllRead(access: string, context: BrowserContext) {
    return this.sessions.authorized(
      access,
      context,
      async (client, user) => ({
        updatedCount: await this.repo.markAllRead(client, user.id),
      }),
      false,
    );
  }
  async deleteRead(access: string, context: BrowserContext) {
    return this.sessions.authorized(
      access,
      context,
      async (client, user) => ({
        deletedCount: await this.repo.deleteRead(client, user.id),
      }),
      false,
    );
  }
  // Internal producer API: caller owns the transaction and domain authorization.
  async emit(client: PoolClient, event: NotificationEvent): Promise<number> {
    return emitWith(this.repo, client, event);
  }
  async emitPhaseStarted(
    client: PoolClient,
    input: z.infer<typeof phaseInput>,
  ): Promise<number> {
    return this.emit(client, phaseEvent(input));
  }
}
