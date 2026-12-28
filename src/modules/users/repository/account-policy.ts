import type { PoolClient } from 'pg';

export type AccountMeasureMode = 'restricted' | 'full_block';

export interface ActiveAccountMeasureRow {
  readonly measureId: string;
  readonly measureNumber: string;
  readonly userId: string;
  readonly mode: AccountMeasureMode;
  readonly startsAt: string;
  readonly expiresAt: string;
}

export class AccountPolicyRepository {
  async findActiveMeasure(
    client: PoolClient,
    userId: string,
    now: Date,
  ): Promise<ActiveAccountMeasureRow | undefined> {
    const res = await client.query<ActiveAccountMeasureRow>(
      `SELECT
         am.measure_id AS "measureId",
         m.measure_number::text AS "measureNumber",
         am.user_id AS "userId",
         am.mode,
         to_char(am.starts_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "startsAt",
         to_char(am.expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "expiresAt"
       FROM fcmatch.admin_account_measures am
       JOIN fcmatch.admin_measures m ON m.id = am.measure_id
       WHERE am.user_id = $1::uuid
         AND am.status = 'active'
         AND am.expires_at > $2::timestamptz
       LIMIT 1`,
      [userId, now.toISOString()],
    );
    return res.rows[0];
  }

  async findActiveMeasuresForUsers(
    client: PoolClient,
    userIds: readonly string[],
    now: Date,
  ): Promise<ActiveAccountMeasureRow[]> {
    if (userIds.length === 0) return [];
    const res = await client.query<ActiveAccountMeasureRow>(
      `SELECT
         am.measure_id AS "measureId",
         m.measure_number::text AS "measureNumber",
         am.user_id AS "userId",
         am.mode,
         to_char(am.starts_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "startsAt",
         to_char(am.expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "expiresAt"
       FROM fcmatch.admin_account_measures am
       JOIN fcmatch.admin_measures m ON m.id = am.measure_id
       WHERE am.user_id = ANY($1::uuid[])
         AND am.status = 'active'
         AND am.expires_at > $2::timestamptz`,
      [userIds, now.toISOString()],
    );
    return res.rows;
  }
}
