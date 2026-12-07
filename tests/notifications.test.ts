import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { PoolClient } from 'pg';
import { NotificationsService } from '../src/modules/notifications/service/notifications.js';
import type {
  NotificationEvent,
  NotificationItem,
  NotificationPageQuery,
  NotificationStore,
} from '../src/modules/notifications/types.js';
import type { SessionsService } from '../src/modules/users/service/sessions.js';
import type { BrowserContext } from '../src/modules/users/service/access-token.js';
import {
  notificationsQuery,
  emptyNotificationInput,
  notificationId,
  notificationEvent,
} from '../src/modules/notifications/dto/notifications.js';
import { parseDto } from '../src/shared/utils/parse-dto.js';

const context: BrowserContext = {
  origin: 'http://localhost:4200',
  client: 'web',
  csrfFamily: randomUUID(),
};
const client = {} as PoolClient;
test('notificaciones A2: baja solo a resumen, sin motivos ni campos privados', () => {
  const event = {
    type: 'participation_ended',
    eventKey: `member-removal:${randomUUID()}`,
    target: { kind: 'tournament', id: randomUUID(), section: 'overview' },
    recipientIds: [randomUUID()],
  };
  assert.deepEqual(parseDto(notificationEvent, event), event);
  for (const input of [
    { ...event, explanation: 'Privado' },
    { ...event, target: { ...event.target, explanation: 'Privado' } },
    { ...event, target: { ...event.target, section: 'matches' } },
    { ...event, target: { kind: 'match', id: randomUUID() } },
    { ...event, type: 'phase_started' },
  ])
    assert.throws(() => parseDto(notificationEvent, input), { status: 422 });
});
test('notificaciones A2: tipos de baja diferenciados conservan destino de resumen', () => {
  for (const type of [
    'participation_expelled',
    'participation_withdrawn',
    'participation_disqualified',
  ]) {
    const event = {
      type,
      eventKey: `member-removal:${randomUUID()}`,
      target: { kind: 'tournament', id: randomUUID(), section: 'overview' },
      recipientIds: [randomUUID()],
    };
    assert.deepEqual(parseDto(notificationEvent, event), event);
    assert.throws(
      () =>
        parseDto(notificationEvent, {
          ...event,
          target: { ...event.target, section: 'matches' },
        }),
      { status: 422 },
    );
  }
});
test('notificaciones DTO: defaults, límites, UUID y entradas estrictas', () => {
  assert.deepEqual(parseDto(notificationsQuery, {}), {
    limit: 20,
    filter: 'all',
  });
  assert.deepEqual(
    parseDto(notificationsQuery, { limit: '50', filter: 'unread' }),
    { limit: 50, filter: 'unread' },
  );
  for (const value of [
    { limit: '0' },
    { limit: '51' },
    { limit: '-1' },
    { limit: '01' },
    { limit: '1.5' },
    { limit: ['1', '2'] },
    { limit: { value: '1' } },
    { filter: ['all', 'read'] },
    { filter: 'other' },
    { cursor: '' },
    { cursor: 'x'.repeat(2049) },
    { userId: randomUUID() },
  ])
    assert.throws(() => parseDto(notificationsQuery, value), { status: 422 });
  assert.deepEqual(parseDto(emptyNotificationInput, {}), {});
  for (const value of [
    { readAt: '2026-01-01' },
    { userId: randomUUID() },
    [],
    null,
  ])
    assert.throws(() => parseDto(emptyNotificationInput, value), {
      status: 422,
    });
  assert.throws(() => parseDto(notificationId, 'invalid'), { status: 422 });
});
function item(createdAt = '2026-01-01T00:00:00.123456Z'): NotificationItem {
  return {
    id: randomUUID(),
    type: 'match_created',
    target: { kind: 'match', id: randomUUID() },
    readAt: null,
    createdAt,
    updatedAt: createdAt,
  };
}
function fixture() {
  let userId = randomUUID();
  let rows: NotificationItem[] = [];
  const queries: NotificationPageQuery[] = [];
  const events: NotificationEvent[] = [];
  const repo: NotificationStore = {
    async list(_client, user, query) {
      assert.equal(user, userId);
      queries.push(query);
      return rows;
    },
    async unreadCount() {
      return 7;
    },
    async markRead() {
      return undefined;
    },
    async markAllRead() {
      return 3;
    },
    async deleteRead() {
      return 2;
    },
    async insert(connection, event) {
      assert.equal(connection, client);
      events.push(event);
      return event.recipientIds.length;
    },
  };
  // Solo esta suite unitaria sustituye autorización; integración usa sesiones y JWT reales.
  const sessions = {
    async authorized(
      _access: string,
      _context: BrowserContext,
      work: (connection: PoolClient, user: { id: string }) => Promise<unknown>,
    ) {
      return work(client, { id: userId });
    },
  } as unknown as SessionsService;
  const service = new NotificationsService(
    repo,
    sessions,
    randomBytes(32).toString('hex'),
  );
  return {
    service,
    events,
    queries,
    setRows(value: NotificationItem[]) {
      rows = value;
    },
    changeUser() {
      userId = randomUUID();
    },
  };
}

test('notificaciones cursor: lookahead, firma, usuario/filtro/límite y microsegundos', async () => {
  const f = fixture();
  const first = item();
  const second = item('2026-01-01T00:00:00.123455Z');
  f.setRows([first, second]);
  const page = await f.service.list('synthetic', context, {
    limit: 1,
    filter: 'all',
  });
  assert.deepEqual(page.items, [first]);
  assert.equal(typeof page.nextCursor, 'string');
  assert.ok(page.nextCursor);
  f.setRows([]);
  const end = await f.service.list('synthetic', context, {
    limit: 1,
    filter: 'all',
    cursor: page.nextCursor,
  });
  assert.equal(end.nextCursor, null);
  assert.deepEqual(f.queries.at(-1)?.after, {
    createdAt: first.createdAt,
    id: first.id,
  });
  for (const query of [
    { limit: 1, filter: 'all' as const, cursor: `${page.nextCursor}x` },
    { limit: 2, filter: 'all' as const, cursor: page.nextCursor },
    { limit: 1, filter: 'unread' as const, cursor: page.nextCursor },
  ])
    await assert.rejects(f.service.list('synthetic', context, query), {
      status: 422,
    });
  f.changeUser();
  await assert.rejects(
    f.service.list('synthetic', context, {
      limit: 1,
      filter: 'all',
      cursor: page.nextCursor,
    }),
    { status: 422 },
  );
});

test('notificaciones servicio: contadores y 404 indistinguible', async () => {
  const f = fixture();
  assert.deepEqual(await f.service.unreadCount('synthetic', context), {
    unreadCount: 7,
  });
  assert.deepEqual(await f.service.markAllRead('synthetic', context), {
    updatedCount: 3,
  });
  assert.deepEqual(await f.service.deleteRead('synthetic', context), {
    deletedCount: 2,
  });
  await assert.rejects(f.service.markRead('synthetic', context, randomUUID()), {
    status: 404,
  });
});

test('RF-19 sintético: emisor deduplica destinatarios y no genera correo/push', async () => {
  const f = fixture();
  const recipient = randomUUID();
  const event: NotificationEvent = {
    eventKey: randomUUID(),
    type: 'match_disputed',
    target: { kind: 'match', id: randomUUID() },
    recipientIds: [recipient, recipient],
  };
  assert.equal(await f.service.emit(client, event), 1);
  assert.deepEqual(f.events[0]?.recipientIds, [recipient]);
  assert.equal(await f.service.emit(client, { ...event, recipientIds: [] }), 0);
});

test('RF-19 sintético: validación runtime impide tipos/destinos y motivos privados', async () => {
  const f = fixture();
  const event: NotificationEvent = {
    eventKey: randomUUID(),
    type: 'match_disputed',
    target: { kind: 'match', id: randomUUID() },
    recipientIds: [randomUUID()],
  };
  for (const invalid of [
    { ...event, type: 'email' },
    { ...event, target: { kind: 'friend_request', id: randomUUID() } },
    { ...event, target: { kind: 'match', id: 'not-a-uuid' } },
    { ...event, target: { ...event.target, url: 'https://external.invalid' } },
    { ...event, reason: 'Motivo privado que no debe persistirse' },
    { ...event, recipientIds: ['invalid'] },
    { ...event, eventKey: '' },
    { ...event, eventKey: ` ${event.eventKey}` },
    { ...event, eventKey: `${event.eventKey} ` },
    null,
  ])
    await assert.rejects(f.service.emit(client, invalid as NotificationEvent));
  assert.equal(f.events.length, 0);
});

test('RF-19 sintético: fase normaliza UUID mayúsculas antes de crear clave y destino', async () => {
  const f = fixture();
  const phase = {
    tournamentId: 'abcdefab-1234-4567-89ab-abcdefabcdef',
    phaseId: 'abcdefab-4321-4567-89ab-abcdefabcdef',
    moderatorIds: [randomUUID()],
    participantIds: [randomUUID()],
  };
  await f.service.emitPhaseStarted(client, phase);
  await f.service.emitPhaseStarted(client, {
    ...phase,
    tournamentId: phase.tournamentId.toUpperCase(),
    phaseId: phase.phaseId.toUpperCase(),
  });
  assert.equal(f.events.length, 2);
  assert.deepEqual(f.events[1], f.events[0]);
  assert.equal(f.events[0]?.eventKey, `phase:${phase.phaseId}`);
  assert.equal(f.events[0]?.target.id, phase.tournamentId);
});
