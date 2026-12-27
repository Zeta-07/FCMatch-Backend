import type { PoolClient } from 'pg';

export type AdminNotificationType =
  'safety_report_received' | 'admin_security_event' | 'system_job_failed';

export type AdminNotificationTarget =
  | { readonly kind: 'safety_case'; readonly id: string }
  | { readonly kind: 'security' }
  | { readonly kind: 'system' };

export interface AdminNotificationRow {
  readonly id: string;
  readonly seq: string;
  readonly type: AdminNotificationType;
  readonly target: AdminNotificationTarget;
  readonly readAt: string | null;
  readonly createdAt: string;
}

export interface EmitAdminNotificationInput {
  readonly type: AdminNotificationType;
  readonly eventKey: string;
  readonly target: AdminNotificationTarget;
}

const columns = `id, seq::text AS seq, type, target,
  to_char(read_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "readAt",
  to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt"`;

export class AdminNotificationsRepository {
  /**
   * Serializa la asignación de `seq` mediante el bloqueo de fila sobre
   * `fcmatch.admin_notification_counters` (bloqueo hoja mantenido hasta el COMMIT),
   * garantizando orden estricto de confirmación incluso ante transacciones concurrentes
   * que inician o finalizan fuera de orden.
   */
  async emitToActiveOwner(
    client: PoolClient,
    event: EmitAdminNotificationInput,
  ): Promise<{ emitted: boolean; seq: number | null }> {
    const owner = await client.query<{ id: string }>(
      `SELECT id FROM fcmatch.admin_accounts
       WHERE singleton_key = 1 AND status = 'active'`,
    );
    const adminId = owner.rows[0]?.id;
    if (!adminId) return { emitted: false, seq: null };

    return this.emitForAdmin(client, adminId, event);
  }

  async emitForAdmin(
    client: PoolClient,
    adminId: string,
    event: EmitAdminNotificationInput,
  ): Promise<{ emitted: boolean; seq: number | null }> {
    await client.query(
      `INSERT INTO fcmatch.admin_notification_counters (admin_id, last_seq)
       VALUES ($1::uuid, 0)
       ON CONFLICT (admin_id) DO NOTHING`,
      [adminId],
    );

    // Bloqueo hoja exclusivo: ninguna transacción concurrente puede asignar seq+1
    // ni confirmar un seq posterior antes de que esta transacción confirme o haga rollback.
    await client.query(
      `SELECT last_seq FROM fcmatch.admin_notification_counters
       WHERE admin_id = $1::uuid
       FOR UPDATE`,
      [adminId],
    );

    const existing = await client.query<{ seq: string }>(
      `SELECT seq::text AS seq FROM fcmatch.admin_notifications
       WHERE admin_id = $1::uuid AND type = $2 AND event_key = $3`,
      [adminId, event.type, event.eventKey],
    );
    if (existing.rows[0]) {
      return { emitted: false, seq: Number(existing.rows[0].seq) };
    }

    const next = await client.query<{ last_seq: string }>(
      `UPDATE fcmatch.admin_notification_counters
       SET last_seq = last_seq + 1
       WHERE admin_id = $1::uuid
       RETURNING last_seq::text AS last_seq`,
      [adminId],
    );
    const seq = Number(next.rows[0]!.last_seq);

    await client.query(
      `INSERT INTO fcmatch.admin_notifications (admin_id, seq, type, event_key, target)
       VALUES ($1::uuid, $2::bigint, $3, $4, $5::jsonb)`,
      [adminId, seq, event.type, event.eventKey, JSON.stringify(event.target)],
    );

    return { emitted: true, seq };
  }

  async list(
    client: PoolClient,
    adminId: string,
    query: {
      filter: 'all' | 'unread' | 'read';
      type:
        | 'all'
        | 'safety_report_received'
        | 'admin_security_event'
        | 'system_job_failed';
      limit: number;
      afterSeq?: number;
    },
  ): Promise<AdminNotificationRow[]> {
    const predicates = ['admin_id = $1::uuid'];
    const values: unknown[] = [adminId];
    if (query.filter === 'unread') predicates.push('read_at IS NULL');
    if (query.filter === 'read') predicates.push('read_at IS NOT NULL');
    if (query.type !== 'all') {
      values.push(query.type);
      predicates.push(`type = $${values.length}`);
    }
    if (query.afterSeq !== undefined) {
      values.push(query.afterSeq);
      predicates.push(`seq < $${values.length}::bigint`);
    }
    values.push(query.limit + 1);
    const result = await client.query<AdminNotificationRow>(
      `SELECT ${columns}
       FROM fcmatch.admin_notifications
       WHERE ${predicates.join(' AND ')}
       ORDER BY seq DESC
       LIMIT $${values.length}`,
      values,
    );
    return result.rows;
  }

  async unreadSummary(
    client: PoolClient,
    adminId: string,
  ): Promise<{ unreadCount: number; latestSeq: number }> {
    const result = await client.query<{
      unread_count: string;
      latest_seq: string;
    }>(
      `SELECT
         (SELECT count(*) FROM fcmatch.admin_notifications
          WHERE admin_id = $1::uuid AND read_at IS NULL)::text AS unread_count,
         COALESCE(
           (SELECT seq FROM fcmatch.admin_notifications
            WHERE admin_id = $1::uuid
            ORDER BY seq DESC
            LIMIT 1),
           0
         )::text AS latest_seq`,
      [adminId],
    );
    const row = result.rows[0]!;
    return {
      unreadCount: Number(row.unread_count),
      latestSeq: Number(row.latest_seq),
    };
  }

  async markRead(
    client: PoolClient,
    adminId: string,
    notificationId: string,
  ): Promise<AdminNotificationRow | undefined> {
    const result = await client.query<AdminNotificationRow>(
      `UPDATE fcmatch.admin_notifications
       SET read_at = COALESCE(read_at, clock_timestamp())
       WHERE admin_id = $1::uuid AND id = $2::uuid
       RETURNING ${columns}`,
      [adminId, notificationId],
    );
    return result.rows[0];
  }

  async markAllReadUpTo(
    client: PoolClient,
    adminId: string,
    upToSeq: number,
  ): Promise<number> {
    const result = await client.query(
      `UPDATE fcmatch.admin_notifications
       SET read_at = clock_timestamp()
       WHERE admin_id = $1::uuid
         AND seq <= $2::bigint
         AND read_at IS NULL`,
      [adminId, upToSeq],
    );
    return result.rowCount ?? 0;
  }
}
