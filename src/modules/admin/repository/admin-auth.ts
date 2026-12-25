import type { Pool, PoolClient } from 'pg';
import { ApiError } from '../../../shared/errors/api-error.js';

export class AdminTransactionError extends Error {
  constructor(
    readonly causeError: unknown,
    readonly rollbackConfirmed: boolean,
  ) {
    super('Error en transacción administrativa.');
    this.name = 'AdminTransactionError';
  }
}

export type AdminAccountRow = {
  id: string;
  email: string;
  display_name: string;
  password_hash: string;
  status: 'pending_setup' | 'active' | 'disabled';
  password_changed_at: Date;
  created_at: Date;
  updated_at: Date;
  now: Date;
};

export type AdminTotpFactorRow = {
  id: string;
  admin_id: string;
  status: 'pending' | 'active' | 'revoked';
  secret_ciphertext: Buffer;
  secret_iv: Buffer;
  secret_tag: Buffer;
  key_version: number;
  last_accepted_step: string | null;
  activated_at: Date | null;
  revoked_at: Date | null;
  created_at: Date;
  now: Date;
};

export type AdminChallengeRow = {
  id: string;
  admin_id: string;
  purpose: 'login_mfa' | 'reauth_mfa';
  token_hash: Buffer;
  client_origin: string;
  csrf_binding: string;
  device: string;
  failed_totp_attempts: number;
  failed_recovery_attempts: number;
  expires_at: Date;
  consumed_at: Date | null;
  revoked_at: Date | null;
  created_at: Date;
  now: Date;
};

export type AdminSessionRow = {
  id: string;
  admin_id: string;
  family_id: string;
  parent_id: string | null;
  client_origin: string;
  device: string;
  auth_method: 'totp' | 'recovery_code';
  expires_at: Date;
  idle_expires_at: Date;
  last_activity_at: Date;
  recent_auth_at: Date | null;
  consumed_at: Date | null;
  revoked_at: Date | null;
  revocation_reason: string | null;
  created_at: Date;
  now: Date;
};

export type AdminAttemptBucketRow = {
  id: string;
  attempts: number;
  window_started_at: Date;
  locked_until: Date | null;
  expires_at: Date;
  now: Date;
};

export type AdminAttemptScope =
  | 'admin_login_ip'
  | 'admin_login_identity'
  | 'admin_mfa_ip'
  | 'admin_mfa_identity'
  | 'admin_recovery_ip'
  | 'admin_recovery_identity'
  | 'admin_reauth_identity'
  | 'admin_password_change_identity';

export type AdminRevocationReason =
  | 'logout'
  | 'logout_all'
  | 'replaced_by_new_login'
  | 'replay_detected'
  | 'password_changed'
  | 'totp_rotated'
  | 'exceptional_recovery'
  | 'account_disabled'
  | 'expired';

export class AdminAuthRepository {
  constructor(private readonly pool: Pool) {}

  async transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    let client: PoolClient;
    try {
      client = await this.pool.connect();
    } catch (error) {
      // Never connected to PostgreSQL: zero writes possible -> rollback confirmed.
      throw new AdminTransactionError(error, true);
    }

    let commitStarted = false;
    let releaseError: Error | boolean | undefined;
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL lock_timeout = '3s'");
      const result = await work(client);
      commitStarted = true;
      await client.query('COMMIT');
      return result;
    } catch (error) {
      if (commitStarted) {
        // COMMIT was already dispatched: outcome is AMBIGUOUS. Destroy socket and never confirm rollback.
        releaseError = error instanceof Error ? error : true;
        throw new AdminTransactionError(error, false);
      }
      let rollbackOk = false;
      try {
        await client.query('ROLLBACK');
        rollbackOk = true;
      } catch (rollbackError) {
        releaseError = rollbackError instanceof Error ? rollbackError : true;
      }
      if (error instanceof ApiError) throw error;
      throw new AdminTransactionError(error, rollbackOk);
    } finally {
      client.release(releaseError);
    }
  }

  async findOwnerByEmail(client: PoolClient, email: string) {
    return (
      await client.query<AdminAccountRow>(
        'SELECT *, clock_timestamp() AS now FROM fcmatch.admin_accounts WHERE email = $1',
        [email],
      )
    ).rows[0];
  }

  async findSingletonOwner(client: PoolClient, lock = false) {
    return (
      await client.query<AdminAccountRow>(
        `SELECT *, clock_timestamp() AS now FROM fcmatch.admin_accounts WHERE singleton_key = 1${lock ? ' FOR NO KEY UPDATE' : ''}`,
      )
    ).rows[0];
  }

  async lockedOwner(client: PoolClient, id: string) {
    return (
      await client.query<AdminAccountRow>(
        'SELECT *, clock_timestamp() AS now FROM fcmatch.admin_accounts WHERE id = $1 FOR NO KEY UPDATE',
        [id],
      )
    ).rows[0];
  }

  async insertOwner(
    client: PoolClient,
    input: {
      email: string;
      displayName: string;
      passwordHash: string;
      status: 'pending_setup' | 'active';
    },
  ) {
    return (
      await client.query<AdminAccountRow>(
        `WITH ts AS (SELECT clock_timestamp() AS t)
        INSERT INTO fcmatch.admin_accounts (email, display_name, password_hash, status, password_changed_at, created_at, updated_at)
        SELECT $1, $2, $3, $4, ts.t, ts.t, ts.t FROM ts
        RETURNING *, clock_timestamp() AS now`,
        [input.email, input.displayName, input.passwordHash, input.status],
      )
    ).rows[0]!;
  }

  async setOwnerStatus(
    client: PoolClient,
    adminId: string,
    status: 'pending_setup' | 'active' | 'disabled',
  ) {
    await client.query(
      'UPDATE fcmatch.admin_accounts SET status = $2 WHERE id = $1',
      [adminId, status],
    );
  }

  async updateOwnerPassword(
    client: PoolClient,
    adminId: string,
    passwordHash: string,
  ) {
    await client.query(
      'UPDATE fcmatch.admin_accounts SET password_hash = $2, password_changed_at = clock_timestamp() WHERE id = $1',
      [adminId, passwordHash],
    );
  }

  async activeTotp(client: PoolClient, adminId: string, lock = true) {
    return (
      await client.query<AdminTotpFactorRow>(
        `SELECT *, clock_timestamp() AS now FROM fcmatch.admin_totp_factors
        WHERE admin_id = $1 AND status = 'active'${lock ? ' FOR UPDATE' : ''}`,
        [adminId],
      )
    ).rows[0];
  }

  async pendingTotp(client: PoolClient, adminId: string, lock = true) {
    return (
      await client.query<AdminTotpFactorRow>(
        `SELECT *, clock_timestamp() AS now FROM fcmatch.admin_totp_factors
        WHERE admin_id = $1 AND status = 'pending'${lock ? ' FOR UPDATE' : ''}`,
        [adminId],
      )
    ).rows[0];
  }

  async revokePendingTotp(client: PoolClient, adminId: string) {
    const result = await client.query(
      `UPDATE fcmatch.admin_totp_factors
      SET status = 'revoked', revoked_at = clock_timestamp()
      WHERE admin_id = $1 AND status = 'pending'`,
      [adminId],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async revokeActiveTotp(client: PoolClient, adminId: string) {
    await client.query(
      `UPDATE fcmatch.admin_totp_factors
      SET status = 'revoked', revoked_at = clock_timestamp()
      WHERE admin_id = $1 AND status = 'active'`,
      [adminId],
    );
  }

  async insertTotpFactor(
    client: PoolClient,
    input: {
      id: string;
      adminId: string;
      status: 'pending' | 'active';
      ciphertext: Buffer;
      iv: Buffer;
      tag: Buffer;
      keyVersion: number;
      lastAcceptedStep?: number | null;
    },
  ) {
    return (
      await client.query<AdminTotpFactorRow>(
        `WITH ts AS (SELECT clock_timestamp() AS t)
        INSERT INTO fcmatch.admin_totp_factors (
          id, admin_id, status, secret_ciphertext, secret_iv, secret_tag,
          key_version, last_accepted_step, activated_at, created_at, updated_at
        )
        SELECT
          $1, $2, $3, $4, $5, $6, $7, $8,
          CASE WHEN $3 = 'active' THEN ts.t ELSE NULL END,
          ts.t, ts.t
        FROM ts
        RETURNING *, clock_timestamp() AS now`,
        [
          input.id,
          input.adminId,
          input.status,
          input.ciphertext,
          input.iv,
          input.tag,
          input.keyVersion,
          input.lastAcceptedStep ?? null,
        ],
      )
    ).rows[0]!;
  }

  async activatePendingTotp(
    client: PoolClient,
    factorId: string,
    matchedStep: number,
  ) {
    await client.query(
      `UPDATE fcmatch.admin_totp_factors
      SET status = 'active', activated_at = clock_timestamp(), last_accepted_step = $2
      WHERE id = $1 AND status = 'pending'`,
      [factorId, matchedStep],
    );
  }

  async advanceTotpStep(
    client: PoolClient,
    factorId: string,
    matchedStep: number,
  ) {
    const result = await client.query(
      `UPDATE fcmatch.admin_totp_factors
      SET last_accepted_step = $2
      WHERE id = $1 AND status = 'active'
      AND (last_accepted_step IS NULL OR last_accepted_step < $2)
      RETURNING id`,
      [factorId, matchedStep],
    );
    return result.rowCount === 1;
  }

  async revokeAllRecoveryCodes(client: PoolClient, adminId: string) {
    await client.query(
      `UPDATE fcmatch.admin_recovery_codes
      SET revoked_at = clock_timestamp()
      WHERE admin_id = $1 AND used_at IS NULL AND revoked_at IS NULL`,
      [adminId],
    );
  }

  async insertRecoveryCodes(
    client: PoolClient,
    adminId: string,
    batchId: string,
    hashes: readonly Buffer[],
  ) {
    for (const hash of hashes) {
      await client.query(
        `INSERT INTO fcmatch.admin_recovery_codes (admin_id, batch_id, code_hash)
        VALUES ($1, $2, $3)`,
        [adminId, batchId, hash],
      );
    }
  }

  async consumeRecoveryCode(client: PoolClient, adminId: string, hash: Buffer) {
    const result = await client.query<{ id: string }>(
      `UPDATE fcmatch.admin_recovery_codes
      SET used_at = clock_timestamp()
      WHERE admin_id = $1 AND code_hash = $2 AND used_at IS NULL AND revoked_at IS NULL
      RETURNING id`,
      [adminId, hash],
    );
    return result.rows[0]?.id ?? null;
  }

  async countRemainingRecoveryCodes(client: PoolClient, adminId: string) {
    const result = await client.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM fcmatch.admin_recovery_codes
      WHERE admin_id = $1 AND used_at IS NULL AND revoked_at IS NULL`,
      [adminId],
    );
    return Number(result.rows[0]?.count ?? '0');
  }

  async revokeActiveChallenges(
    client: PoolClient,
    adminId: string,
    purpose?: 'login_mfa' | 'reauth_mfa',
  ) {
    if (purpose) {
      await client.query(
        `UPDATE fcmatch.admin_auth_challenges
        SET revoked_at = clock_timestamp()
        WHERE admin_id = $1 AND purpose = $2 AND consumed_at IS NULL AND revoked_at IS NULL`,
        [adminId, purpose],
      );
    } else {
      await client.query(
        `UPDATE fcmatch.admin_auth_challenges
        SET revoked_at = clock_timestamp()
        WHERE admin_id = $1 AND consumed_at IS NULL AND revoked_at IS NULL`,
        [adminId],
      );
    }
  }

  async createChallenge(
    client: PoolClient,
    input: {
      adminId: string;
      purpose: 'login_mfa' | 'reauth_mfa';
      tokenHash: Buffer;
      origin: string;
      csrfBinding: string;
      device: string;
      ttlSeconds: number;
    },
  ) {
    return (
      await client.query<AdminChallengeRow>(
        `INSERT INTO fcmatch.admin_auth_challenges (
          admin_id, purpose, token_hash, client_origin, csrf_binding, device, expires_at
        ) VALUES (
          $1, $2, $3, $4, $5, $6, clock_timestamp() + make_interval(secs => $7)
        ) RETURNING *, clock_timestamp() AS now`,
        [
          input.adminId,
          input.purpose,
          input.tokenHash,
          input.origin,
          input.csrfBinding,
          input.device,
          input.ttlSeconds,
        ],
      )
    ).rows[0]!;
  }

  async findChallengeByHash(client: PoolClient, hash: Buffer, lock = true) {
    return (
      await client.query<AdminChallengeRow>(
        `SELECT *, clock_timestamp() AS now FROM fcmatch.admin_auth_challenges
        WHERE token_hash = $1${lock ? ' FOR UPDATE' : ''}`,
        [hash],
      )
    ).rows[0];
  }

  async recordChallengeFailure(
    client: PoolClient,
    challengeId: string,
    kind: 'totp' | 'recovery',
    revoke: boolean,
  ) {
    const col =
      kind === 'totp' ? 'failed_totp_attempts' : 'failed_recovery_attempts';
    await client.query(
      `UPDATE fcmatch.admin_auth_challenges
      SET ${col} = ${col} + 1,
          revoked_at = CASE WHEN $2 THEN COALESCE(revoked_at, clock_timestamp()) ELSE revoked_at END
      WHERE id = $1`,
      [challengeId, revoke],
    );
  }

  async consumeChallenge(client: PoolClient, challengeId: string) {
    const result = await client.query(
      `UPDATE fcmatch.admin_auth_challenges
      SET consumed_at = clock_timestamp()
      WHERE id = $1 AND consumed_at IS NULL AND revoked_at IS NULL AND expires_at > clock_timestamp()
      RETURNING id`,
      [challengeId],
    );
    return result.rowCount === 1;
  }

  async byRefresh(client: PoolClient, hash: Buffer) {
    return (
      await client.query<AdminSessionRow>(
        'SELECT *, clock_timestamp() AS now FROM fcmatch.admin_sessions WHERE refresh_token_hash = $1',
        [hash],
      )
    ).rows[0];
  }

  async session(client: PoolClient, id: string, lock = true) {
    return (
      await client.query<AdminSessionRow>(
        `SELECT *, clock_timestamp() AS now FROM fcmatch.admin_sessions WHERE id = $1${lock ? ' FOR UPDATE' : ''}`,
        [id],
      )
    ).rows[0];
  }

  async createRootSession(
    client: PoolClient,
    input: {
      id: string;
      adminId: string;
      refreshHash: Buffer;
      origin: string;
      device: string;
      authMethod: 'totp' | 'recovery_code';
      absoluteSeconds: number;
      idleSeconds: number;
      setRecentAuth: boolean;
    },
  ) {
    return (
      await client.query<AdminSessionRow>(
        `WITH ts AS (SELECT clock_timestamp() AS t)
        INSERT INTO fcmatch.admin_sessions (
          id, family_id, admin_id, refresh_token_hash, client_origin, device,
          auth_method, expires_at, idle_expires_at, last_activity_at, recent_auth_at,
          created_at, updated_at
        )
        SELECT
          $1, $1, $2, $3, $4, $5, $6,
          ts.t + make_interval(secs => $7),
          ts.t + make_interval(secs => $8),
          ts.t,
          CASE WHEN $9 THEN ts.t ELSE NULL END,
          ts.t, ts.t
        FROM ts
        RETURNING *, clock_timestamp() AS now`,
        [
          input.id,
          input.adminId,
          input.refreshHash,
          input.origin,
          input.device,
          input.authMethod,
          input.absoluteSeconds,
          Math.min(input.idleSeconds, input.absoluteSeconds),
          input.setRecentAuth,
        ],
      )
    ).rows[0]!;
  }

  async consumeSession(client: PoolClient, id: string) {
    const result = await client.query(
      `UPDATE fcmatch.admin_sessions
      SET consumed_at = clock_timestamp()
      WHERE id = $1 AND consumed_at IS NULL AND revoked_at IS NULL
        AND expires_at > clock_timestamp()
      RETURNING id`,
      [id],
    );
    return result.rowCount === 1;
  }

  async insertSuccessorSession(
    client: PoolClient,
    rootId: string,
    parentId: string,
    refreshHash: Buffer,
  ) {
    // Preserve exact PostgreSQL microsecond timestamps from root without touching idle_expires_at.
    await client.query(
      `INSERT INTO fcmatch.admin_sessions (
        admin_id, family_id, parent_id, refresh_token_hash,
        client_origin, device, auth_method, expires_at, idle_expires_at,
        last_activity_at, recent_auth_at
      )
      SELECT
        admin_id, id, $2, $3,
        client_origin, device, auth_method, expires_at, idle_expires_at,
        last_activity_at, recent_auth_at
      FROM fcmatch.admin_sessions WHERE id = $1`,
      [rootId, parentId, refreshHash],
    );
  }

  async touchInteractiveActivity(
    client: PoolClient,
    familyId: string,
    idleSeconds: number,
  ) {
    const result = await client.query<AdminSessionRow>(
      `UPDATE fcmatch.admin_sessions
      SET last_activity_at = clock_timestamp(),
          idle_expires_at = LEAST(expires_at, clock_timestamp() + make_interval(secs => $2))
      WHERE id = $1 AND parent_id IS NULL AND revoked_at IS NULL
      RETURNING *, clock_timestamp() AS now`,
      [familyId, idleSeconds],
    );
    return result.rows[0]!;
  }

  async markRecentAuth(
    client: PoolClient,
    familyId: string,
    idleSeconds: number,
  ) {
    const result = await client.query<AdminSessionRow>(
      `UPDATE fcmatch.admin_sessions
      SET recent_auth_at = clock_timestamp(),
          last_activity_at = clock_timestamp(),
          idle_expires_at = LEAST(expires_at, clock_timestamp() + make_interval(secs => $2))
      WHERE id = $1 AND parent_id IS NULL AND revoked_at IS NULL
      RETURNING *, clock_timestamp() AS now`,
      [familyId, idleSeconds],
    );
    return result.rows[0]!;
  }

  async revokeFamily(
    client: PoolClient,
    familyId: string,
    reason: AdminRevocationReason,
  ) {
    const result = await client.query(
      `UPDATE fcmatch.admin_sessions
      SET revoked_at = clock_timestamp(), revocation_reason = $2
      WHERE family_id = $1 AND revoked_at IS NULL`,
      [familyId, reason],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async revokeAllFamilies(
    client: PoolClient,
    adminId: string,
    reason: AdminRevocationReason,
  ) {
    await client.query(
      'SELECT id FROM fcmatch.admin_sessions WHERE admin_id = $1 AND parent_id IS NULL ORDER BY id FOR UPDATE',
      [adminId],
    );
    const result = await client.query(
      `UPDATE fcmatch.admin_sessions
      SET revoked_at = clock_timestamp(), revocation_reason = $2
      WHERE admin_id = $1 AND revoked_at IS NULL`,
      [adminId, reason],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async bucket(
    client: PoolClient,
    scope: AdminAttemptScope,
    key: Buffer,
    windowSeconds: number,
  ): Promise<AdminAttemptBucketRow> {
    await client.query(
      `INSERT INTO fcmatch.admin_auth_attempts (scope, key_hash, expires_at)
      VALUES ($1, $2, clock_timestamp() + make_interval(secs => $3))
      ON CONFLICT (scope, key_hash) DO NOTHING`,
      [scope, key, windowSeconds],
    );
    return (
      await client.query<AdminAttemptBucketRow>(
        `SELECT id, attempts, window_started_at, locked_until, expires_at, clock_timestamp() AS now
        FROM fcmatch.admin_auth_attempts
        WHERE scope = $1 AND key_hash = $2 FOR UPDATE`,
        [scope, key],
      )
    ).rows[0]!;
  }

  async resetWindowBucket(
    client: PoolClient,
    id: string,
    windowSeconds: number,
    attempts = 1,
  ) {
    await client.query(
      `UPDATE fcmatch.admin_auth_attempts
      SET attempts = $3,
          window_started_at = clock_timestamp(),
          locked_until = NULL,
          expires_at = clock_timestamp() + make_interval(secs => $2)
      WHERE id = $1`,
      [id, windowSeconds, attempts],
    );
  }

  async incrementWindowBucket(client: PoolClient, id: string) {
    await client.query(
      'UPDATE fcmatch.admin_auth_attempts SET attempts = attempts + 1 WHERE id = $1',
      [id],
    );
  }

  async setIdentityAttempts(
    client: PoolClient,
    scope: AdminAttemptScope,
    key: Buffer,
    attempts: number,
    lockSeconds: number | null,
    retentionSeconds: number,
  ) {
    await client.query(
      `UPDATE fcmatch.admin_auth_attempts
      SET attempts = $3,
          window_started_at = clock_timestamp(),
          locked_until = CASE WHEN $4::int IS NOT NULL THEN clock_timestamp() + make_interval(secs => $4) ELSE NULL END,
          expires_at = clock_timestamp() + make_interval(secs => $5)
      WHERE scope = $1 AND key_hash = $2`,
      [scope, key, attempts, lockSeconds, retentionSeconds],
    );
  }

  async cleanupExpiredArtifacts(client: PoolClient): Promise<number> {
    const challenges = await client.query(
      `DELETE FROM fcmatch.admin_auth_challenges
      WHERE expires_at < clock_timestamp() - interval '1 hour'`,
    );
    const attempts = await client.query(
      `DELETE FROM fcmatch.admin_auth_attempts
      WHERE expires_at < clock_timestamp()
        AND (locked_until IS NULL OR locked_until < clock_timestamp())`,
    );
    const pendingTotp = await client.query(
      `UPDATE fcmatch.admin_totp_factors
      SET status = 'revoked', revoked_at = clock_timestamp()
      WHERE status = 'pending'
        AND created_at < clock_timestamp() - interval '15 minutes'`,
    );
    return (
      (challenges.rowCount ?? 0) +
      (attempts.rowCount ?? 0) +
      (pendingTotp.rowCount ?? 0)
    );
  }
}
