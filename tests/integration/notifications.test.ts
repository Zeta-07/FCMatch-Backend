import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { runner } from 'node-pg-migrate';
import request from 'supertest';
import type pg from 'pg';
import { createApp } from '../../src/app.js';
import { loadConfig } from '../../src/shared/config/env.js';
import { loadIdentityConfig } from '../../src/shared/config/identity.js';
import { createPool } from '../../src/shared/db/pool.js';
import { IdentityRepository } from '../../src/modules/users/repository/identity.js';
import { SessionsRepository } from '../../src/modules/users/repository/sessions.js';
import {
  RegistrationService,
  tokenDigest,
} from '../../src/modules/users/service/registration.js';
import { SessionsService } from '../../src/modules/users/service/sessions.js';
import {
  AccessTokens,
  type BrowserContext,
} from '../../src/modules/users/service/access-token.js';
import { createPasswordCrypto } from '../../src/modules/users/service/password.js';
import { NotificationsRepository } from '../../src/modules/notifications/repository/notifications.js';
import { NotificationsService } from '../../src/modules/notifications/service/notifications.js';
import type {
  NotificationEvent,
  NotificationItem,
} from '../../src/modules/notifications/types.js';

const base = loadConfig();
let pool: pg.Pool;
before(async () => {
  assert.ok(base.TEST_DATABASE_URL);
  assert.ok(new URL(base.TEST_DATABASE_URL).pathname.endsWith('_test'));
  assert.notEqual(
    new URL(base.TEST_DATABASE_URL).pathname,
    new URL(base.DATABASE_URL).pathname,
  );
  await runner({
    databaseUrl: base.TEST_DATABASE_URL,
    dir: 'migrations',
    direction: 'up',
    migrationsTable: 'schema_migrations',
    advisoryLockMode: 'wait',
    singleTransaction: true,
    checkOrder: true,
    log: () => {},
  });
  pool = createPool(base.TEST_DATABASE_URL);
});
after(async () => {
  if (pool) await pool.end();
});

async function fixture() {
  const config = loadIdentityConfig(
    {
      ...base,
      CORS_ORIGINS: ['http://localhost:4200', 'http://localhost:8100'],
    },
    {
      IDENTITY_CSRF_SECRET: randomBytes(32).toString('hex'),
      IDENTITY_ABUSE_SECRET: randomBytes(32).toString('hex'),
      IDENTITY_WEB_ORIGIN: 'http://localhost:4200',
      IDENTITY_MOBILE_ORIGIN: 'http://localhost:8100',
      IDENTITY_API_ORIGIN: 'http://localhost:3000',
    },
  );
  const passwords = await createPasswordCrypto();
  const tokens = new AccessTokens(
    randomBytes(32).toString('hex'),
    config.apiOrigin,
  );
  const noMail = async () => {
    throw new Error('Esta fixture sintética no debe enviar correo');
  };
  const registration = new RegistrationService(
    new IdentityRepository(pool),
    passwords.hash,
    noMail,
    config.abuseSecret,
  );
  const sessions = new SessionsService(
    new SessionsRepository(pool),
    passwords,
    tokens,
    config.abuseSecret,
    registration,
    noMail,
  );
  const repo = new NotificationsRepository();
  const service = new NotificationsService(
    repo,
    sessions,
    randomBytes(32).toString('hex'),
  );
  const app = createApp(
    { ...base, CORS_ORIGINS: [config.webOrigin, config.mobileOrigin] },
    pool,
    { service: registration, config, sessions, notifications: service },
  );
  const userIds: string[] = [];
  const passwordHash = await passwords.hash(
    'Contraseña sintética de notificaciones',
  );
  async function user() {
    const id = randomUUID();
    userIds.push(id);
    await pool.query(
      `INSERT INTO fcmatch.users (id,email,username,password_hash,email_verified_at)
      VALUES ($1,$2,$3,$4,CURRENT_TIMESTAMP)`,
      [
        id,
        `${id}@fcmatch.test`,
        `n_${id.replaceAll('-', '').slice(0, 24)}`,
        passwordHash,
      ],
    );
    const family = randomUUID();
    const refresh = randomBytes(32).toString('base64url');
    await pool.query(
      `INSERT INTO fcmatch.sessions
      (id,family_id,user_id,refresh_token_hash,client_context,client_origin,device,expires_at)
      VALUES ($1,$1,$2,$3,'web',$4,'Fixture sintética RF-19',CURRENT_TIMESTAMP + interval '1 day')`,
      [family, id, tokenDigest(refresh), config.webOrigin],
    );
    const bootstrap = await request(app)
      .get('/api/v1/auth/csrf')
      .set('Origin', config.webOrigin)
      .set('Cookie', `fcmatch_refresh_web=${refresh}`);
    assert.equal(bootstrap.status, 200);
    const jar = new Map([['fcmatch_refresh_web', refresh]]);
    // Bootstrap primero elimina el antiguo Path /auth y después emite /api/v1.
    for (const cookie of (bootstrap.headers['set-cookie'] ??
      []) as unknown as string[]) {
      const first = cookie.split(';')[0]!;
      const equal = first.indexOf('=');
      const name = first.slice(0, equal);
      const value = first.slice(equal + 1);
      if (value) jar.set(name, value);
      else jar.delete(name);
    }
    const cookies = [...jar]
      .map(([name, value]) => `${name}=${value}`)
      .join('; ');
    const context: BrowserContext = {
      origin: config.webOrigin,
      client: 'web',
      csrfFamily: family,
    };
    const { accessToken } = await tokens.issue(
      id,
      family,
      new Date(Date.now() + 3_600_000),
      context,
    );
    await sessions.authenticate(accessToken, context);
    function req(
      method: 'get' | 'patch' | 'post' | 'delete',
      path = '',
      csrf = true,
    ) {
      const agent = request(app);
      const result = agent[method](`/api/v1/notifications${path}`)
        .set('Origin', config.webOrigin)
        .set('Authorization', `Bearer ${accessToken}`)
        .set('Cookie', cookies);
      if (csrf) result.set('X-CSRF-Token', bootstrap.body.csrfToken);
      return result;
    }
    return { id, context, accessToken, req };
  }
  async function emit(
    recipientIds: string[],
    override: Partial<NotificationEvent> = {},
  ) {
    const event: NotificationEvent = {
      eventKey: randomUUID(),
      type: 'match_created',
      target: { kind: 'match', id: randomUUID() },
      recipientIds,
      ...override,
    };
    const client = await pool.connect();
    try {
      return { event, count: await service.emit(client, event) };
    } finally {
      client.release();
    }
  }
  return {
    app,
    user,
    emit,
    service,
    sessions,
    repo,
    async close() {
      await pool.query(
        'DELETE FROM fcmatch.notifications WHERE user_id = ANY($1::uuid[])',
        [userIds],
      );
      await pool.query(
        'DELETE FROM fcmatch.sessions WHERE user_id = ANY($1::uuid[])',
        [userIds],
      );
      await pool.query('DELETE FROM fcmatch.users WHERE id = ANY($1::uuid[])', [
        userIds,
      ]);
    },
  };
}

test('notificaciones reales: paginación estable con empates y microsegundos, filtros y contador global', async () => {
  const f = await fixture();
  try {
    const a = await f.user();
    const ids = Array.from({ length: 5 }, () => randomUUID())
      .sort()
      .reverse();
    for (let i = 0; i < ids.length; i++)
      await pool.query(
        `INSERT INTO fcmatch.notifications (id,user_id,type,event_key,target,created_at)
       VALUES ($1,$2,'match_created',$3,$4::jsonb,$5::timestamptz)`,
        [
          ids[i],
          a.id,
          randomUUID(),
          JSON.stringify({ kind: 'match', id: randomUUID() }),
          i < 2
            ? '2026-01-01T00:00:00.123456Z'
            : `2026-01-01T00:00:00.12345${6 - i}Z`,
        ],
      );
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const response = await a
        .req('get')
        .query({ limit: 1, filter: 'all', ...(cursor ? { cursor } : {}) });
      assert.equal(response.status, 200);
      seen.push(
        ...response.body.items.map((item: NotificationItem) => item.id),
      );
      cursor = response.body.nextCursor;
      assert.ok(seen.length <= 5, 'Cursor debe terminar sin duplicados');
    } while (cursor);
    assert.deepEqual(seen, ids);
    assert.equal(
      (await a.req('patch', `/${ids[0]}/read`).send({})).status,
      200,
    );
    const count = await a.req('get', '/unread-count');
    assert.deepEqual(count.body, { unreadCount: 4 });
    for (const [filter, expected] of [
      ['read', 1],
      ['unread', 4],
      ['all', 5],
    ] as const) {
      const result = await a.req('get').query({ limit: 20, filter });
      assert.equal(result.status, 200);
      assert.equal(result.body.items.length, expected);
      assert.equal(result.body.nextCursor, null);
    }
  } finally {
    await f.close();
  }
});

test('notificaciones reales: aislamiento, lectura idempotente, bulk propio y tombstone no revive', async () => {
  const f = await fixture();
  try {
    const a = await f.user();
    const b = await f.user();
    const emitted = await f.emit([a.id, b.id]);
    const own = (await a.req('get')).body.items[0] as NotificationItem;
    const other = (await b.req('get')).body.items[0] as NotificationItem;
    const absent = await a.req('patch', `/${randomUUID()}/read`).send({});
    const foreign = await a.req('patch', `/${other.id}/read`).send({});
    assert.equal(absent.status, 404);
    assert.equal(foreign.status, 404);
    assert.deepEqual(absent.body, foreign.body);
    const first = await a.req('patch', `/${own.id}/read`).send({});
    const second = await a.req('patch', `/${own.id}/read`);
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.ok(first.body.readAt);
    assert.equal(first.body.readAt, second.body.readAt);
    await f.emit([a.id, b.id]);
    assert.deepEqual((await a.req('delete', '/read').send({})).body, {
      deletedCount: 1,
    });
    assert.deepEqual((await b.req('get', '/unread-count')).body, {
      unreadCount: 2,
    });
    assert.equal((await f.emit([a.id, b.id], emitted.event)).count, 0);
    const tombstone = (
      await pool.query(
        'SELECT read_at,deleted_at FROM fcmatch.notifications WHERE id=$1',
        [own.id],
      )
    ).rows[0];
    assert.ok(tombstone.read_at);
    assert.ok(tombstone.deleted_at);
    assert.equal((await a.req('patch', `/${own.id}/read`)).status, 404);
    assert.deepEqual((await a.req('post', '/read-all').send({})).body, {
      updatedCount: 1,
    });
    assert.deepEqual((await a.req('post', '/read-all')).body, {
      updatedCount: 0,
    });
    assert.deepEqual((await a.req('delete', '/read')).body, {
      deletedCount: 1,
    });
    assert.deepEqual((await a.req('delete', '/read')).body, {
      deletedCount: 0,
    });
    assert.equal((await b.req('get')).body.items.length, 2);
  } finally {
    await f.close();
  }
});

test('notificaciones reales: 401/422/CSRF403 y revocación por servicio real', async () => {
  const f = await fixture();
  try {
    const a = await f.user();
    const b = await f.user();
    await f.emit([a.id]);
    await f.emit([a.id]);
    assert.equal(
      (
        await request(f.app)
          .get('/api/v1/notifications')
          .set('Origin', a.context.origin)
      ).status,
      401,
    );
    assert.equal(
      (
        await request(f.app)
          .get('/api/v1/notifications')
          .set('Origin', a.context.origin)
          .set('Authorization', 'Bearer invalid')
      ).status,
      401,
    );
    for (const query of [
      { limit: 0 },
      { limit: 101 },
      { limit: 1.5 },
      { filter: 'private' },
      { cursor: 'invalid' },
      { userId: b.id },
      { limit: ['1', '2'] },
    ])
      assert.equal((await a.req('get').query(query)).status, 422);
    const first = await a.req('get').query({ limit: 1, filter: 'all' });
    const cursor = first.body.nextCursor as string;
    assert.ok(cursor);
    for (const [who, query] of [
      [a, { limit: 2, filter: 'all', cursor }],
      [a, { limit: 1, filter: 'read', cursor }],
      [b, { limit: 1, filter: 'all', cursor }],
    ] as const)
      assert.equal((await who.req('get').query(query)).status, 422);
    const id = first.body.items[0].id as string;
    assert.equal(first.headers['cache-control'], 'no-store');
    assert.equal(
      (
        await request(f.app)
          .get('/api/v1/notifications/unread-count')
          .set('Origin', a.context.origin)
      ).status,
      401,
    );
    assert.equal(
      (await a.req('get').set('Origin', 'http://localhost:8100')).status,
      401,
    );
    assert.equal(
      (await a.req('get').set('Origin', 'http://example.invalid')).status,
      403,
    );
    assert.equal(
      (await a.req('post', '/read-all').query({ userId: b.id }).send({}))
        .status,
      422,
    );
    assert.equal(
      (await a.req('post', '/read-all').type('text/plain').send('payload'))
        .status,
      415,
    );
    const malformed = await a
      .req('post', '/read-all')
      .type('application/json')
      .send('{');
    assert.equal(malformed.status, 400);
    assert.equal(malformed.body.error.code, 'INVALID_JSON');
    assert.equal(
      (await a.req('post', '/read-all').send({ extra: 'x'.repeat(2048) }))
        .status,
      413,
    );
    for (const [method, path] of [
      ['patch', `/${id}/read`],
      ['post', '/read-all'],
      ['delete', '/read'],
    ] as const) {
      assert.equal((await a.req(method, path, false).send({})).status, 403);
      assert.equal(
        (await a.req(method, path).send({ userId: b.id })).status,
        422,
      );
    }
    assert.equal((await a.req('patch', '/invalid/read').send({})).status, 422);
    assert.deepEqual((await a.req('get', '/unread-count')).body, {
      unreadCount: 2,
    });
    await f.sessions.logoutAll(a.accessToken, a.context);
    assert.equal((await a.req('get')).status, 401);
    assert.equal((await a.req('post', '/read-all').send({})).status, 401);
    assert.equal((await b.req('get')).status, 200);
  } finally {
    await f.close();
  }
});

test('RF-19 sintético real: emisión concurrente única, rollback y agrupación por fase sin spam', async () => {
  const f = await fixture();
  const c1 = await pool.connect();
  const c2 = await pool.connect();
  try {
    const a = await f.user();
    const b = await f.user();
    const outsider = await f.user();
    const event: NotificationEvent = {
      eventKey: randomUUID(),
      type: 'match_created',
      target: { kind: 'match', id: randomUUID() },
      recipientIds: [a.id, a.id],
    };
    await c1.query('BEGIN');
    assert.equal(await f.service.emit(c1, event), 1);
    // La segunda conexión comienza mientras la clave única de la primera sigue sin confirmar.
    const duplicate = f.service.emit(c2, event);
    await c1.query('COMMIT');
    assert.equal(await duplicate, 0);
    await c1.query('BEGIN');
    const rolledBack = { ...event, eventKey: randomUUID() };
    assert.equal(await f.service.emit(c1, rolledBack), 1);
    await c1.query('ROLLBACK');
    assert.equal(await f.service.emit(c2, rolledBack), 1);
    const phase = {
      tournamentId: randomUUID(),
      phaseId: randomUUID(),
      moderatorIds: [a.id, a.id],
      participantIds: [a.id, b.id, b.id],
    };
    assert.equal(await f.service.emitPhaseStarted(c1, phase), 2);
    assert.equal(await f.service.emitPhaseStarted(c2, phase), 0);
    assert.equal(
      await f.service.emitPhaseStarted(c1, { ...phase, phaseId: randomUUID() }),
      2,
    );
    assert.equal((await outsider.req('get')).body.items.length, 0);
    const rows = (await b.req('get')).body.items as NotificationItem[];
    assert.equal(rows.length, 2);
    assert.ok(
      rows.every(
        (row) =>
          row.type === 'phase_started' &&
          row.target.kind === 'tournament' &&
          row.target.id === phase.tournamentId,
      ),
    );
    assert.ok(
      rows.every((row) => !('reason' in row) && !('recipientIds' in row)),
    );
  } finally {
    await c1.query('ROLLBACK');
    c1.release();
    c2.release();
    await f.close();
  }
});

test('notificaciones reales: mark/delete/emisión coordinados entre dos conexiones no resucitan tombstone', async () => {
  const f = await fixture();
  const c1 = await pool.connect();
  const c2 = await pool.connect();
  try {
    const a = await f.user();
    const { event } = await f.emit([a.id]);
    const id = (await a.req('get')).body.items[0].id as string;
    await c1.query('BEGIN');
    const read = await f.repo.markRead(c1, a.id, id);
    assert.ok(read?.readAt);
    const reread = f.repo.markRead(c2, a.id, id);
    await c1.query('COMMIT');
    assert.equal((await reread)?.readAt, read.readAt);
    await c1.query('BEGIN');
    assert.equal(await f.repo.deleteRead(c1, a.id), 1);
    const replay = f.service.emit(c2, event);
    await c1.query('COMMIT');
    assert.equal(await replay, 0);
    assert.equal(await f.repo.markRead(c2, a.id, id), undefined);
    assert.deepEqual((await a.req('get', '/unread-count')).body, {
      unreadCount: 0,
    });
    assert.equal((await a.req('get')).body.items.length, 0);
  } finally {
    await c1.query('ROLLBACK');
    c1.release();
    c2.release();
    await f.close();
  }
});

test('notificaciones reales: lectura masiva no consume emisiones posteriores a su sentencia', async () => {
  const f = await fixture();
  const reader = await pool.connect();
  const producer = await pool.connect();
  try {
    const a = await f.user();
    await f.emit([a.id]);
    await reader.query('BEGIN');
    assert.equal(await f.repo.markAllRead(reader, a.id), 1);
    // The first transaction is still open; a distinct event commits on another connection.
    assert.equal(
      await f.service.emit(producer, {
        eventKey: randomUUID(),
        type: 'match_created',
        target: { kind: 'match', id: randomUUID() },
        recipientIds: [a.id],
      }),
      1,
    );
    await reader.query('COMMIT');
    assert.deepEqual((await a.req('get', '/unread-count')).body, {
      unreadCount: 1,
    });
    assert.deepEqual((await a.req('delete', '/read')).body, {
      deletedCount: 1,
    });
    assert.equal((await a.req('get')).body.items.length, 1);
    assert.deepEqual((await a.req('post', '/read-all')).body, {
      updatedCount: 1,
    });
    assert.deepEqual((await a.req('post', '/read-all')).body, {
      updatedCount: 0,
    });
  } finally {
    await reader.query('ROLLBACK');
    reader.release();
    producer.release();
    await f.close();
  }
});

test('notificaciones reales: restricciones, índices parciales, marcas inmutables y runner repetible', async () => {
  const f = await fixture();
  try {
    const a = await f.user();
    const { event } = await f.emit([a.id]);
    const id = (await a.req('get')).body.items[0].id as string;
    await assert.rejects(
      pool.query(
        `INSERT INTO fcmatch.notifications (user_id,type,event_key,target)
      SELECT user_id,type,event_key,target FROM fcmatch.notifications WHERE id=$1`,
        [id],
      ),
      { code: '23505' },
    );
    for (const [type, target] of [
      ['invalid', { kind: 'match', id: randomUUID() }],
      ['match_created', { kind: 'match' }],
      [
        'match_disputed',
        { kind: 'match', id: randomUUID(), reason: 'privado' },
      ],
      ['friend_request', { kind: 'match', id: randomUUID() }],
    ] as const)
      await assert.rejects(
        pool.query(
          `INSERT INTO fcmatch.notifications (user_id,type,event_key,target)
      VALUES ($1,$2,$3,$4::jsonb)`,
          [a.id, type, randomUUID(), JSON.stringify(target)],
        ),
        { code: '23514' },
      );
    await assert.rejects(
      pool.query(
        'UPDATE fcmatch.notifications SET deleted_at=clock_timestamp() WHERE id=$1',
        [id],
      ),
      { code: '23514' },
    );
    await a.req('patch', `/${id}/read`).send({}).expect(200);
    await a.req('delete', '/read').send({}).expect(200);
    for (const column of ['read_at', 'deleted_at'] as const)
      await assert.rejects(
        pool.query(
          `UPDATE fcmatch.notifications SET ${column}=NULL WHERE id=$1`,
          [id],
        ),
        { code: '23514' },
      );
    const indexes = (
      await pool.query<{ indexdef: string }>(`SELECT indexdef FROM pg_indexes
      WHERE schemaname='fcmatch' AND tablename='notifications'`)
    ).rows.map((row) => row.indexdef);
    assert.ok(
      indexes.some(
        (definition) =>
          /user_id, created_at DESC, id DESC/.test(definition) &&
          /deleted_at IS NULL/.test(definition),
      ),
    );
    assert.ok(
      indexes.some(
        (definition) =>
          /read_at IS NULL/.test(definition) &&
          /deleted_at IS NULL/.test(definition),
      ),
    );
    await runner({
      databaseUrl: base.TEST_DATABASE_URL!,
      dir: 'migrations',
      direction: 'up',
      migrationsTable: 'schema_migrations',
      advisoryLockMode: 'wait',
      singleTransaction: true,
      checkOrder: true,
      log: () => {},
    });
    assert.equal((await f.emit([a.id], event)).count, 0);
    assert.equal((await a.req('get')).body.items.length, 0);
  } finally {
    await f.close();
  }
});

test('RF-19 sintético real: alternar mayúsculas de UUID no duplica fase ni revive tombstone', async () => {
  const f = await fixture();
  const client = await pool.connect();
  try {
    const a = await f.user();
    const phase = {
      tournamentId: 'abcdefab-1234-4567-89ab-abcdefabcdef',
      phaseId: 'abcdefab-4321-4567-89ab-abcdefabcdef',
      moderatorIds: [a.id],
      participantIds: [a.id],
    };
    const uppercase = {
      ...phase,
      tournamentId: phase.tournamentId.toUpperCase(),
      phaseId: phase.phaseId.toUpperCase(),
    };
    assert.equal(await f.service.emitPhaseStarted(client, uppercase), 1);
    assert.equal(await f.service.emitPhaseStarted(client, phase), 0);
    const listed = await a.req('get');
    assert.equal(listed.body.items.length, 1);
    const notification = listed.body.items[0] as NotificationItem;
    assert.equal(notification.target.id, phase.tournamentId);
    await a.req('patch', `/${notification.id}/read`).send({}).expect(200);
    await a.req('delete', '/read').send({}).expect(200);
    assert.equal(await f.service.emitPhaseStarted(client, phase), 0);
    assert.equal(await f.service.emitPhaseStarted(client, uppercase), 0);
    assert.equal((await a.req('get')).body.items.length, 0);
    const stored = await pool.query(
      'SELECT id,deleted_at FROM fcmatch.notifications WHERE user_id=$1',
      [a.id],
    );
    assert.equal(stored.rowCount, 1);
    assert.equal(stored.rows[0].id, notification.id);
    assert.ok(stored.rows[0].deleted_at);
  } finally {
    client.release();
    await f.close();
  }
});
