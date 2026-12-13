import type { PoolClient } from 'pg';
import type {
  NotificationEvent,
  NotificationItem,
  NotificationPageQuery,
  NotificationStore,
} from '../types.js';

// Format in PostgreSQL, not JS Date, to preserve all six microsecond digits in cursors.
const columns = `id, type, target,
  to_char(read_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "readAt",
  to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt",
  to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "updatedAt"`;

export class NotificationsRepository implements NotificationStore {
  async ownedRemoval(client: PoolClient, userId: string, id: string) {
    return (
      await client.query<{
        event_key: string;
        type: string;
        target: NotificationItem['target'];
      }>(
        `SELECT event_key, type, target FROM fcmatch.notifications
       WHERE id=$1::uuid AND user_id=$2::uuid AND deleted_at IS NULL`,
        [id, userId],
      )
    ).rows[0];
  }
  async refreshReport(client: PoolClient, event: NotificationEvent) {
    await client.query(
      `UPDATE fcmatch.notifications SET read_at=COALESCE(read_at,clock_timestamp()),deleted_at=clock_timestamp() WHERE user_id=ANY($1::uuid[]) AND type='result_reported' AND target=$2::jsonb AND event_key<>$3 AND deleted_at IS NULL`,
      [event.recipientIds, JSON.stringify(event.target), event.eventKey],
    );
    await this.insert(client, event);
  }
  async list(
    client: PoolClient,
    userId: string,
    query: NotificationPageQuery,
  ): Promise<NotificationItem[]> {
    const predicates = ['user_id = $1::uuid', 'deleted_at IS NULL'];
    const values: unknown[] = [userId];
    if (query.filter === 'read') predicates.push('read_at IS NOT NULL');
    if (query.filter === 'unread') predicates.push('read_at IS NULL');
    if (query.after) {
      values.push(query.after.createdAt, query.after.id);
      predicates.push('(created_at, id) < ($2::timestamptz, $3::uuid)');
    }
    values.push(query.limit + 1);
    const result = await client.query<NotificationItem>(
      `SELECT ${columns} FROM fcmatch.notifications
       WHERE ${predicates.join(' AND ')}
       ORDER BY created_at DESC, id DESC LIMIT $${values.length}`,
      values,
    );
    return result.rows;
  }

  async unreadCount(client: PoolClient, userId: string): Promise<number> {
    const result = await client.query<{ count: string }>(
      `SELECT count(*) AS count FROM fcmatch.notifications
       WHERE user_id = $1::uuid AND deleted_at IS NULL AND read_at IS NULL`,
      [userId],
    );
    return Number(result.rows[0]!.count);
  }

  async markRead(
    client: PoolClient,
    userId: string,
    id: string,
  ): Promise<NotificationItem | undefined> {
    const result = await client.query<NotificationItem>(
      `UPDATE fcmatch.notifications SET read_at = COALESCE(read_at, clock_timestamp())
       WHERE id = $2::uuid AND user_id = $1::uuid AND deleted_at IS NULL
       RETURNING ${columns}`,
      [userId, id],
    );
    return result.rows[0];
  }

  async markAllRead(client: PoolClient, userId: string): Promise<number> {
    const result = await client.query(
      `UPDATE fcmatch.notifications SET read_at = clock_timestamp()
       WHERE user_id = $1::uuid AND deleted_at IS NULL AND read_at IS NULL`,
      [userId],
    );
    return result.rowCount ?? 0;
  }

  async deleteRead(client: PoolClient, userId: string): Promise<number> {
    const result = await client.query(
      `UPDATE fcmatch.notifications SET deleted_at = clock_timestamp()
       WHERE user_id = $1::uuid AND deleted_at IS NULL AND read_at IS NOT NULL`,
      [userId],
    );
    return result.rowCount ?? 0;
  }

  async insert(client: PoolClient, event: NotificationEvent): Promise<number> {
    const recipientIds = [...new Set(event.recipientIds)].sort();
    if (recipientIds.length === 0) return 0;
    const result = await client.query(
      `INSERT INTO fcmatch.notifications (user_id, type, event_key, target)
       SELECT recipient_id, $2, $3, $4::jsonb
       FROM unnest($1::uuid[]) AS recipients(recipient_id)
       ORDER BY recipient_id
       ON CONFLICT (user_id, type, event_key) DO NOTHING`,
      [recipientIds, event.type, event.eventKey, JSON.stringify(event.target)],
    );
    return result.rowCount ?? 0;
  }
}
