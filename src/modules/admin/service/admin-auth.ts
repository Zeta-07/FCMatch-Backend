import { randomBytes, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { AdminAuthConfig } from '../../../shared/config/admin-auth.js';
import { ApiError } from '../../../shared/errors/api-error.js';
import type { AdminBrowserContext } from '../../../shared/types/admin-browser-context.js';
import type { PasswordCrypto } from '../../users/service/sessions.js';
import { abuseDigest, tokenDigest } from '../../users/service/registration.js';
import {
  AdminAuthRepository,
  AdminTransactionError,
  type AdminAccountRow,
  type AdminAttemptScope,
  type AdminSessionRow,
} from '../repository/admin-auth.js';
import { AdminAuditService } from './admin-audit.js';
import {
  AdminAccessTokens,
  adminUnauthenticated,
} from './admin-access-token.js';
import {
  buildTotpProvisioning,
  decryptTotpSecret,
  encryptTotpSecret,
  generateRecoveryCodes,
  generateTotpSecretBytes,
  normalizeRecoveryCode,
  recoveryCodeDigest,
  verifyTotpCode,
} from './totp-crypto.js';

export const ADMIN_SESSION_ABSOLUTE_SECONDS = 28_800; // 8 hours
export const ADMIN_SESSION_IDLE_SECONDS = 1_800; // 30 minutes
export const ADMIN_IDLE_WRITE_THROTTLE_SECONDS = 60;
export const ADMIN_RECENT_AUTH_SECONDS = 900; // 15 minutes
export const ADMIN_TOTP_PENDING_TTL_SECONDS = 900; // 15 minutes
export const ADMIN_CHALLENGE_TTL_SECONDS = 300; // 5 minutes

const LOGIN_IP_LIMIT = 15;
const LOGIN_IP_WINDOW_SECONDS = 900;
const LOGIN_IDENTITY_MAX_FAILURES = 5;
const LOGIN_IDENTITY_LOCK_SECONDS = 900;

const TOTP_CHALLENGE_MAX_FAILURES = 5;
const MFA_IP_LIMIT = 20;
const MFA_IP_WINDOW_SECONDS = 900;
const MFA_IDENTITY_MAX_FAILURES = 10;
const MFA_IDENTITY_LOCK_SECONDS = 900;

const RECOVERY_CHALLENGE_MAX_FAILURES = 3;
const RECOVERY_IP_LIMIT = 10;
const RECOVERY_IP_WINDOW_SECONDS = 1_800;
const RECOVERY_IDENTITY_MAX_FAILURES = 5;
const RECOVERY_IDENTITY_LOCK_SECONDS = 1_800;

const REAUTH_MAX_FAILURES = 5;
const REAUTH_LOCK_SECONDS = 900;

export const ADMIN_CAPABILITIES = [
  'admin.session.manage',
  'admin.security.manage',
  'admin.system.read',
  'admin.dashboard.read',
  'admin.reports.read',
  'admin.reports.review',
  'admin.users.read',
  'admin.tournaments.read',
  'admin.matches.read',
  'admin.audit.read',
  'admin.notifications.read',
  'admin.notifications.manage',
  'admin.measures.read',
  'admin.measures.manage',
  'admin.content.moderate',
  'admin.evidence.access',
] as const;

export type AdminCapability = (typeof ADMIN_CAPABILITIES)[number];
const ADMIN_CAPABILITY_SET: ReadonlySet<string> = new Set(ADMIN_CAPABILITIES);

export interface AdminAuthorizedOptions {
  readonly readOnly?: boolean;
  readonly extendIdle?: boolean;
  readonly requireRecentAuth?: boolean;
  readonly requiredCapability?: string;
}

export interface AdminSessionGrant {
  readonly accessToken: string;
  readonly tokenType: 'Bearer';
  readonly expiresIn: number;
  readonly sessionExpiresAt: string;
  readonly idleExpiresAt: string;
  readonly recentAuthExpiresAt: string | null;
  readonly family: string;
  readonly refreshToken: string;
  readonly remainingRecoveryCodes?: number;
}

export interface AdminSessionView {
  readonly admin: {
    readonly id: string;
    readonly displayName: string;
    readonly role: 'platform_owner';
  };
  readonly sessionExpiresAt: string;
  readonly idleExpiresAt: string;
  readonly recentAuthExpiresAt: string | null;
  readonly authMethod: 'totp' | 'recovery_code';
  readonly totpConfigured: boolean;
  readonly remainingRecoveryCodes: number;
  readonly capabilities: readonly string[];
}

function assertActiveRoot(
  root: AdminSessionRow | undefined,
  owner: AdminAccountRow | undefined,
  expectedAdminId: string,
): AdminSessionRow {
  if (!root || root.admin_id !== expectedAdminId || root.parent_id !== null)
    throw adminUnauthenticated();
  if (!owner || owner.status !== 'active')
    throw adminUnauthenticated(
      'ADMIN_SESSION_REVOKED',
      'La sesión administrativa fue revocada.',
    );
  if (root.revoked_at)
    throw adminUnauthenticated(
      'ADMIN_SESSION_REVOKED',
      'La sesión administrativa fue cerrada o revocada.',
    );
  if (root.expires_at <= root.now || root.idle_expires_at <= root.now)
    throw adminUnauthenticated(
      'ADMIN_SESSION_EXPIRED',
      'La sesión administrativa ha expirado.',
    );
  return root;
}

export class AdminAuthService {
  constructor(
    private readonly repo: AdminAuthRepository,
    private readonly audit: AdminAuditService,
    private readonly passwords: PasswordCrypto,
    private readonly tokens: AdminAccessTokens,
    private readonly config: AdminAuthConfig,
    private readonly now = () => Date.now(),
    grantedCapabilities: readonly string[] = ADMIN_CAPABILITIES,
  ) {
    this.grantedCapabilities = new Set(
      grantedCapabilities.filter((capability) =>
        ADMIN_CAPABILITY_SET.has(capability),
      ),
    );
  }

  private readonly grantedCapabilities: ReadonlySet<string>;

  private async tx<T>(
    work: (client: PoolClient) => Promise<T>,
    allowRollbackConfirmed = false,
  ): Promise<T> {
    try {
      return await this.repo.transaction(work);
    } catch (error) {
      if (error instanceof ApiError) throw error;
      const confirmed =
        allowRollbackConfirmed &&
        error instanceof AdminTransactionError &&
        error.rollbackConfirmed === true;
      throw new ApiError(
        503,
        'SERVICE_UNAVAILABLE',
        'El servicio no está disponible. Inténtalo más tarde.',
        confirmed ? [{ rollbackConfirmed: true }] : [],
      );
    }
  }

  private recentAuthExpiresIso(root: AdminSessionRow): string | null {
    if (!root.recent_auth_at) return null;
    const expiresMs =
      root.recent_auth_at.getTime() + ADMIN_RECENT_AUTH_SECONDS * 1000;
    if (expiresMs <= root.now.getTime()) return null;
    return new Date(expiresMs).toISOString();
  }

  private effectiveExpiry(root: AdminSessionRow): Date {
    return root.idle_expires_at < root.expires_at
      ? root.idle_expires_at
      : root.expires_at;
  }

  private async grant(
    root: AdminSessionRow,
    refreshToken: string,
    context: AdminBrowserContext,
    remainingRecoveryCodes?: number,
  ): Promise<AdminSessionGrant> {
    const issued = await this.tokens.issue(
      root.admin_id,
      root.id,
      this.effectiveExpiry(root),
      root.auth_method,
      context,
    );
    return {
      ...issued,
      tokenType: 'Bearer',
      sessionExpiresAt: root.expires_at.toISOString(),
      idleExpiresAt: root.idle_expires_at.toISOString(),
      recentAuthExpiresAt: this.recentAuthExpiresIso(root),
      family: root.id,
      refreshToken,
      ...(remainingRecoveryCodes !== undefined
        ? { remainingRecoveryCodes }
        : {}),
    };
  }

  private verifyCsrfMatch(root: AdminSessionRow, context: AdminBrowserContext) {
    if (
      root.client_origin !== context.origin ||
      root.id !== context.csrfFamily
    ) {
      throw new ApiError(
        403,
        'CSRF_INVALID',
        'La protección de la solicitud no es válida.',
      );
    }
  }

  private async checkIpLimit(
    scope: AdminAttemptScope,
    ip: string,
    limit: number,
    windowSeconds: number,
    correlationId: string,
  ) {
    const admitted = await this.tx(async (client) => {
      const row = await this.repo.bucket(
        client,
        scope,
        abuseDigest(this.config.abuseSecret, scope, ip),
        windowSeconds,
      );
      if (
        row.now.getTime() - row.window_started_at.getTime() >=
        windowSeconds * 1000
      ) {
        await this.repo.resetWindowBucket(client, row.id, windowSeconds, 1);
        return true;
      }
      if (row.attempts >= limit) {
        await this.audit.record(client, {
          actorType: 'system',
          actorAdminId: null,
          action: 'admin_auth_rate_limited',
          resourceType: 'admin_auth',
          outcome: 'denied',
          correlationId,
          metadata: { scope },
        });
        return false;
      }
      await this.repo.incrementWindowBucket(client, row.id);
      return true;
    });
    if (!admitted) {
      throw new ApiError(
        429,
        'RATE_LIMITED',
        'Demasiadas solicitudes. Inténtalo más tarde.',
        [{ retryAfter: windowSeconds }],
      );
    }
  }

  async binding(rawRefresh: string, origin: string): Promise<string> {
    if (!/^[A-Za-z0-9_-]{43}$/.test(rawRefresh)) return '';
    return this.tx(async (client) => {
      const row = await this.repo.byRefresh(client, tokenDigest(rawRefresh));
      return row && row.client_origin === origin ? row.family_id : '';
    });
  }

  async loginStep1(
    email: string,
    password: string,
    ip: string,
    context: AdminBrowserContext,
    device: string,
  ) {
    const correlationId = randomUUID();
    await this.checkIpLimit(
      'admin_login_ip',
      ip,
      LOGIN_IP_LIMIT,
      LOGIN_IP_WINDOW_SECONDS,
      correlationId,
    );

    const snapshot = await this.tx((client) =>
      this.repo.findOwnerByEmail(client, email),
    );
    const passwordMatches = await this.passwords.verify(
      snapshot?.password_hash,
      password,
    );
    const challengeToken = randomBytes(32).toString('base64url');

    const outcome = await this.tx(async (client) => {
      // Canonical lock order: acquire admin_accounts FOR NO KEY UPDATE before secondary tables.
      const owner = snapshot
        ? await this.repo.lockedOwner(client, snapshot.id)
        : undefined;
      const key = abuseDigest(
        this.config.abuseSecret,
        'admin_login_identity',
        email,
      );
      const bucket = await this.repo.bucket(
        client,
        'admin_login_identity',
        key,
        LOGIN_IDENTITY_LOCK_SECONDS,
      );
      if (bucket.locked_until && bucket.locked_until > bucket.now) {
        await this.audit.record(client, {
          actorType: 'system',
          actorAdminId: owner?.id ?? snapshot?.id ?? null,
          action: 'admin_login_locked',
          resourceType: 'admin_account',
          resourceId: owner?.id ?? snapshot?.id ?? null,
          outcome: 'denied',
          correlationId,
          metadata: { step: 'password' },
        });
        return { ok: false as const };
      }

      const prevFailures =
        bucket.now.getTime() - bucket.window_started_at.getTime() >=
        LOGIN_IDENTITY_LOCK_SECONDS * 1000
          ? 0
          : bucket.attempts;

      const activeFactor = owner
        ? await this.repo.activeTotp(client, owner.id, false)
        : undefined;

      if (
        !passwordMatches ||
        !owner ||
        owner.status !== 'active' ||
        owner.password_hash !== snapshot?.password_hash ||
        !activeFactor
      ) {
        const nextFailures = prevFailures + 1;
        const lock = nextFailures >= LOGIN_IDENTITY_MAX_FAILURES;
        await this.repo.setIdentityAttempts(
          client,
          'admin_login_identity',
          key,
          nextFailures,
          lock ? LOGIN_IDENTITY_LOCK_SECONDS : null,
          LOGIN_IDENTITY_LOCK_SECONDS * 2,
        );
        await this.audit.record(client, {
          actorType: 'system',
          actorAdminId: owner?.id ?? null,
          action: lock ? 'admin_login_locked' : 'admin_login_failed',
          resourceType: 'admin_account',
          resourceId: owner?.id ?? null,
          outcome: 'failure',
          correlationId,
          metadata: { step: 'password', locked: lock },
        });
        return { ok: false as const };
      }

      await this.repo.setIdentityAttempts(
        client,
        'admin_login_identity',
        key,
        0,
        null,
        LOGIN_IDENTITY_LOCK_SECONDS,
      );
      await this.repo.revokeActiveChallenges(client, owner.id, 'login_mfa');
      const challenge = await this.repo.createChallenge(client, {
        adminId: owner.id,
        purpose: 'login_mfa',
        tokenHash: tokenDigest(challengeToken),
        origin: context.origin,
        csrfBinding: context.csrfNonce || context.csrfFamily || '-',
        device,
        ttlSeconds: ADMIN_CHALLENGE_TTL_SECONDS,
      });
      await this.audit.record(client, {
        actorType: 'owner',
        actorAdminId: owner.id,
        action: 'admin_login_challenge_issued',
        resourceType: 'admin_auth_challenge',
        resourceId: challenge.id,
        outcome: 'success',
        correlationId,
        metadata: { purpose: 'login_mfa' },
      });
      return {
        ok: true as const,
        challengeToken,
        challengeExpiresAt: challenge.expires_at.toISOString(),
      };
    });

    if (!outcome.ok)
      throw adminUnauthenticated(
        'ADMIN_UNAUTHENTICATED',
        'Correo o contraseña incorrectos.',
      );

    return {
      challengeToken: outcome.challengeToken,
      challengeExpiresAt: outcome.challengeExpiresAt,
      mfaMethods: ['totp', 'recovery_code'] as const,
    };
  }

  async verifyTotpLogin(
    rawChallenge: string,
    code: string,
    ip: string,
    context: AdminBrowserContext,
  ): Promise<AdminSessionGrant> {
    const correlationId = randomUUID();
    await this.checkIpLimit(
      'admin_mfa_ip',
      ip,
      MFA_IP_LIMIT,
      MFA_IP_WINDOW_SECONDS,
      correlationId,
    );

    if (!/^[A-Za-z0-9_-]{43}$/.test(rawChallenge))
      throw adminUnauthenticated(
        'ADMIN_UNAUTHENTICATED',
        'No hay un desafío de verificación vigente.',
      );

    const refreshToken = randomBytes(32).toString('base64url');
    const result = await this.tx(async (client) => {
      // Canonical lock order: lock singleton admin_accounts BEFORE admin_auth_challenges
      // to prevent AB-BA deadlocks with loginStep1/changePassword/logoutAll/exceptionalRecoverOwner.
      const owner = await this.repo.findSingletonOwner(client, true);
      const challenge = await this.repo.findChallengeByHash(
        client,
        tokenDigest(rawChallenge),
        true,
      );
      const expectedCsrfBinding =
        context.csrfNonce || context.csrfFamily || '-';
      if (
        !challenge ||
        challenge.purpose !== 'login_mfa' ||
        challenge.client_origin !== context.origin ||
        challenge.csrf_binding !== expectedCsrfBinding ||
        challenge.consumed_at ||
        challenge.revoked_at ||
        challenge.expires_at <= challenge.now
      ) {
        return { kind: 'challenge_invalid' as const };
      }

      if (
        !owner ||
        owner.id !== challenge.admin_id ||
        owner.status !== 'active'
      ) {
        await this.repo.recordChallengeFailure(
          client,
          challenge.id,
          'totp',
          true,
        );
        return { kind: 'challenge_invalid' as const };
      }

      const key = abuseDigest(
        this.config.abuseSecret,
        'admin_mfa_identity',
        owner.id,
      );
      const bucket = await this.repo.bucket(
        client,
        'admin_mfa_identity',
        key,
        MFA_IDENTITY_LOCK_SECONDS,
      );
      if (bucket.locked_until && bucket.locked_until > bucket.now) {
        await this.audit.record(client, {
          actorType: 'owner',
          actorAdminId: owner.id,
          action: 'admin_mfa_locked',
          resourceType: 'admin_auth_challenge',
          resourceId: challenge.id,
          outcome: 'denied',
          correlationId,
          metadata: { method: 'totp' },
        });
        return { kind: 'locked' as const };
      }

      const factor = await this.repo.activeTotp(client, owner.id, true);
      if (!factor) {
        await this.repo.recordChallengeFailure(
          client,
          challenge.id,
          'totp',
          true,
        );
        return { kind: 'challenge_invalid' as const };
      }

      const secretBytes = decryptTotpSecret(
        {
          ciphertext: factor.secret_ciphertext,
          iv: factor.secret_iv,
          tag: factor.secret_tag,
          keyVersion: factor.key_version,
        },
        owner.id,
        factor.id,
        this.config.totpKeys,
      );

      const lastStep =
        factor.last_accepted_step !== null
          ? Number(factor.last_accepted_step)
          : null;
      const matchedStep = verifyTotpCode(
        secretBytes,
        code,
        this.now(),
        lastStep,
      );

      if (matchedStep === null) {
        const nextChallengeFailures = challenge.failed_totp_attempts + 1;
        const revokeChallenge =
          nextChallengeFailures >= TOTP_CHALLENGE_MAX_FAILURES;
        await this.repo.recordChallengeFailure(
          client,
          challenge.id,
          'totp',
          revokeChallenge,
        );
        const prevFailures =
          bucket.now.getTime() - bucket.window_started_at.getTime() >=
          MFA_IDENTITY_LOCK_SECONDS * 1000
            ? 0
            : bucket.attempts;
        const nextFailures = prevFailures + 1;
        const lock = nextFailures >= MFA_IDENTITY_MAX_FAILURES;
        await this.repo.setIdentityAttempts(
          client,
          'admin_mfa_identity',
          key,
          nextFailures,
          lock ? MFA_IDENTITY_LOCK_SECONDS : null,
          MFA_IDENTITY_LOCK_SECONDS * 2,
        );
        await this.audit.record(client, {
          actorType: 'owner',
          actorAdminId: owner.id,
          action: lock ? 'admin_mfa_locked' : 'admin_mfa_failed',
          resourceType: 'admin_auth_challenge',
          resourceId: challenge.id,
          outcome: 'failure',
          correlationId,
          metadata: {
            method: 'totp',
            challengeRevoked: revokeChallenge,
            locked: lock,
          },
        });
        return {
          kind: revokeChallenge
            ? ('challenge_revoked' as const)
            : ('mfa_invalid' as const),
        };
      }

      const stepAdvanced = await this.repo.advanceTotpStep(
        client,
        factor.id,
        matchedStep,
      );
      if (!stepAdvanced) {
        return { kind: 'mfa_invalid' as const };
      }

      const consumed = await this.repo.consumeChallenge(client, challenge.id);
      if (!consumed) return { kind: 'challenge_invalid' as const };

      await this.repo.setIdentityAttempts(
        client,
        'admin_mfa_identity',
        key,
        0,
        null,
        MFA_IDENTITY_LOCK_SECONDS,
      );

      // Single active admin session family: revoke any prior active family atomically.
      const replaced = await this.repo.revokeAllFamilies(
        client,
        owner.id,
        'replaced_by_new_login',
      );
      if (replaced) {
        await this.audit.record(client, {
          actorType: 'owner',
          actorAdminId: owner.id,
          action: 'admin_session_replaced',
          resourceType: 'admin_session',
          outcome: 'success',
          correlationId,
          metadata: { reason: 'replaced_by_new_login' },
        });
      }

      const root = await this.repo.createRootSession(client, {
        id: randomUUID(),
        adminId: owner.id,
        refreshHash: tokenDigest(refreshToken),
        origin: context.origin,
        device: challenge.device,
        authMethod: 'totp',
        absoluteSeconds: ADMIN_SESSION_ABSOLUTE_SECONDS,
        idleSeconds: ADMIN_SESSION_IDLE_SECONDS,
        setRecentAuth: true,
      });

      const remainingCodes = await this.repo.countRemainingRecoveryCodes(
        client,
        owner.id,
      );
      await this.audit.record(client, {
        actorType: 'owner',
        actorAdminId: owner.id,
        action: 'admin_login_succeeded',
        resourceType: 'admin_session',
        resourceId: root.id,
        outcome: 'success',
        correlationId,
        metadata: { method: 'totp' },
      });

      return { kind: 'ok' as const, root, remainingCodes };
    });

    if (result.kind === 'locked')
      throw new ApiError(
        429,
        'RATE_LIMITED',
        'Demasiados intentos fallidos de verificación. Inténtalo más tarde.',
        [{ retryAfter: MFA_IDENTITY_LOCK_SECONDS }],
      );
    if (result.kind === 'challenge_revoked')
      throw adminUnauthenticated(
        'ADMIN_UNAUTHENTICATED',
        'El desafío de verificación ha sido invalidado. Inicia sesión nuevamente.',
      );
    if (result.kind === 'challenge_invalid')
      throw adminUnauthenticated(
        'ADMIN_UNAUTHENTICATED',
        'El desafío de verificación expiró o no es válido. Inicia sesión nuevamente.',
      );
    if (result.kind !== 'ok')
      throw adminUnauthenticated(
        'ADMIN_UNAUTHENTICATED',
        'El código de verificación no es válido.',
      );

    return this.grant(
      result.root,
      refreshToken,
      context,
      result.remainingCodes,
    );
  }

  async verifyRecoveryCodeLogin(
    rawChallenge: string,
    rawCode: string,
    ip: string,
    context: AdminBrowserContext,
  ): Promise<AdminSessionGrant> {
    const correlationId = randomUUID();
    await this.checkIpLimit(
      'admin_recovery_ip',
      ip,
      RECOVERY_IP_LIMIT,
      RECOVERY_IP_WINDOW_SECONDS,
      correlationId,
    );

    if (!/^[A-Za-z0-9_-]{43}$/.test(rawChallenge))
      throw adminUnauthenticated(
        'ADMIN_UNAUTHENTICATED',
        'No hay un desafío de verificación vigente.',
      );

    const normalized = normalizeRecoveryCode(rawCode);
    const refreshToken = randomBytes(32).toString('base64url');

    const result = await this.tx(async (client) => {
      // Canonical lock order: lock singleton admin_accounts BEFORE admin_auth_challenges.
      const owner = await this.repo.findSingletonOwner(client, true);
      const challenge = await this.repo.findChallengeByHash(
        client,
        tokenDigest(rawChallenge),
        true,
      );
      const expectedCsrfBinding =
        context.csrfNonce || context.csrfFamily || '-';
      if (
        !challenge ||
        challenge.purpose !== 'login_mfa' ||
        challenge.client_origin !== context.origin ||
        challenge.csrf_binding !== expectedCsrfBinding ||
        challenge.consumed_at ||
        challenge.revoked_at ||
        challenge.expires_at <= challenge.now
      ) {
        return { kind: 'challenge_invalid' as const };
      }

      if (
        !owner ||
        owner.id !== challenge.admin_id ||
        owner.status !== 'active'
      ) {
        await this.repo.recordChallengeFailure(
          client,
          challenge.id,
          'recovery',
          true,
        );
        return { kind: 'challenge_invalid' as const };
      }

      const key = abuseDigest(
        this.config.abuseSecret,
        'admin_recovery_identity',
        owner.id,
      );
      const bucket = await this.repo.bucket(
        client,
        'admin_recovery_identity',
        key,
        RECOVERY_IDENTITY_LOCK_SECONDS,
      );
      if (bucket.locked_until && bucket.locked_until > bucket.now) {
        await this.audit.record(client, {
          actorType: 'owner',
          actorAdminId: owner.id,
          action: 'admin_recovery_locked',
          resourceType: 'admin_auth_challenge',
          resourceId: challenge.id,
          outcome: 'denied',
          correlationId,
          metadata: { method: 'recovery_code' },
        });
        return { kind: 'locked' as const };
      }

      const consumedCodeId = normalized
        ? await this.repo.consumeRecoveryCode(
            client,
            owner.id,
            recoveryCodeDigest(this.config.recoverySecret, normalized),
          )
        : null;

      if (!consumedCodeId) {
        const nextChallengeFailures = challenge.failed_recovery_attempts + 1;
        const revokeChallenge =
          nextChallengeFailures >= RECOVERY_CHALLENGE_MAX_FAILURES;
        await this.repo.recordChallengeFailure(
          client,
          challenge.id,
          'recovery',
          revokeChallenge,
        );
        const prevFailures =
          bucket.now.getTime() - bucket.window_started_at.getTime() >=
          RECOVERY_IDENTITY_LOCK_SECONDS * 1000
            ? 0
            : bucket.attempts;
        const nextFailures = prevFailures + 1;
        const lock = nextFailures >= RECOVERY_IDENTITY_MAX_FAILURES;
        await this.repo.setIdentityAttempts(
          client,
          'admin_recovery_identity',
          key,
          nextFailures,
          lock ? RECOVERY_IDENTITY_LOCK_SECONDS : null,
          RECOVERY_IDENTITY_LOCK_SECONDS * 2,
        );
        await this.audit.record(client, {
          actorType: 'owner',
          actorAdminId: owner.id,
          action: lock ? 'admin_recovery_locked' : 'admin_recovery_failed',
          resourceType: 'admin_auth_challenge',
          resourceId: challenge.id,
          outcome: 'failure',
          correlationId,
          metadata: {
            method: 'recovery_code',
            challengeRevoked: revokeChallenge,
            locked: lock,
          },
        });
        return {
          kind: revokeChallenge
            ? ('challenge_revoked' as const)
            : ('recovery_invalid' as const),
        };
      }

      const consumedChallenge = await this.repo.consumeChallenge(
        client,
        challenge.id,
      );
      if (!consumedChallenge) return { kind: 'challenge_invalid' as const };

      await this.repo.setIdentityAttempts(
        client,
        'admin_recovery_identity',
        key,
        0,
        null,
        RECOVERY_IDENTITY_LOCK_SECONDS,
      );

      const replaced = await this.repo.revokeAllFamilies(
        client,
        owner.id,
        'replaced_by_new_login',
      );
      if (replaced) {
        await this.audit.record(client, {
          actorType: 'owner',
          actorAdminId: owner.id,
          action: 'admin_session_replaced',
          resourceType: 'admin_session',
          outcome: 'success',
          correlationId,
          metadata: { reason: 'replaced_by_new_login' },
        });
      }

      // Recovery code login does NOT establish recent_auth_at (sensitive operations still require step-up).
      const root = await this.repo.createRootSession(client, {
        id: randomUUID(),
        adminId: owner.id,
        refreshHash: tokenDigest(refreshToken),
        origin: context.origin,
        device: challenge.device,
        authMethod: 'recovery_code',
        absoluteSeconds: ADMIN_SESSION_ABSOLUTE_SECONDS,
        idleSeconds: ADMIN_SESSION_IDLE_SECONDS,
        setRecentAuth: false,
      });

      const remainingCodes = await this.repo.countRemainingRecoveryCodes(
        client,
        owner.id,
      );
      await this.audit.record(client, {
        actorType: 'owner',
        actorAdminId: owner.id,
        action: 'admin_recovery_code_used',
        resourceType: 'admin_session',
        resourceId: root.id,
        outcome: 'success',
        correlationId,
        metadata: { remainingCodes },
      });

      return { kind: 'ok' as const, root, remainingCodes };
    });

    if (result.kind === 'locked')
      throw new ApiError(
        429,
        'RATE_LIMITED',
        'Demasiados intentos fallidos con códigos de recuperación. Inténtalo más tarde.',
        [{ retryAfter: RECOVERY_IDENTITY_LOCK_SECONDS }],
      );
    if (result.kind === 'challenge_revoked')
      throw adminUnauthenticated(
        'ADMIN_UNAUTHENTICATED',
        'El desafío de verificación ha sido invalidado. Inicia sesión nuevamente.',
      );
    if (result.kind === 'challenge_invalid')
      throw adminUnauthenticated(
        'ADMIN_UNAUTHENTICATED',
        'El desafío de verificación expiró o no es válido. Inicia sesión nuevamente.',
      );
    if (result.kind !== 'ok')
      throw adminUnauthenticated(
        'ADMIN_UNAUTHENTICATED',
        'El código de recuperación no es válido.',
      );

    return this.grant(
      result.root,
      refreshToken,
      context,
      result.remainingCodes,
    );
  }

  async refresh(
    rawRefresh: string,
    context: AdminBrowserContext,
  ): Promise<AdminSessionGrant> {
    if (!/^[A-Za-z0-9_-]{43}$/.test(rawRefresh)) throw adminUnauthenticated();

    const correlationId = randomUUID();
    const nextRefresh = randomBytes(32).toString('base64url');

    // rollbackConfirmed = true: if PostgreSQL fails before COMMIT, the refresh token was NOT consumed.
    const outcome = await this.tx(async (client) => {
      const candidate = await this.repo.byRefresh(
        client,
        tokenDigest(rawRefresh),
      );
      if (!candidate) return { kind: 'unauthenticated' as const };

      const owner = await this.repo.lockedOwner(client, candidate.admin_id);
      const family = await this.repo.session(client, candidate.family_id, true);
      if (!family) return { kind: 'unauthenticated' as const };

      this.verifyCsrfMatch(family, context);

      if (!owner || owner.status !== 'active' || family.revoked_at) {
        return { kind: 'revoked' as const };
      }

      if (
        family.expires_at <= family.now ||
        family.idle_expires_at <= family.now
      ) {
        return { kind: 'expired' as const };
      }

      const generation = await this.repo.session(client, candidate.id, true);
      if (!generation) return { kind: 'unauthenticated' as const };

      if (generation.consumed_at || generation.revoked_at) {
        await this.repo.revokeFamily(client, family.id, 'replay_detected');
        await this.audit.record(client, {
          actorType: 'owner',
          actorAdminId: owner.id,
          action: 'admin_session_replay_detected',
          resourceType: 'admin_session',
          resourceId: family.id,
          outcome: 'denied',
          correlationId,
          metadata: { familyRevoked: true },
        });
        return { kind: 'revoked' as const };
      }

      if (!(await this.repo.consumeSession(client, generation.id))) {
        return { kind: 'expired' as const };
      }

      // Automatic refresh rotates credentials WITHOUT extending idle_expires_at or expires_at.
      await this.repo.insertSuccessorSession(
        client,
        family.id,
        generation.id,
        tokenDigest(nextRefresh),
      );
      return { kind: 'ok' as const, family };
    }, true);

    if (outcome.kind === 'revoked')
      throw adminUnauthenticated(
        'ADMIN_SESSION_REVOKED',
        'La sesión administrativa fue cerrada o revocada.',
      );
    if (outcome.kind === 'expired')
      throw adminUnauthenticated(
        'ADMIN_SESSION_EXPIRED',
        'La sesión administrativa ha expirado.',
      );
    if (outcome.kind !== 'ok') throw adminUnauthenticated();

    return this.grant(outcome.family, nextRefresh, context);
  }

  async authorized<T>(
    access: string,
    context: AdminBrowserContext,
    work: (
      client: PoolClient,
      owner: AdminAccountRow,
      root: AdminSessionRow,
      meta: { readonly accessTokenExpiresAtMs: number },
    ) => Promise<T>,
    options: AdminAuthorizedOptions = {},
  ): Promise<T> {
    const claims = await this.tokens.verify(access, context);
    const readOnly = options.readOnly ?? false;
    const extendIdle = options.extendIdle ?? false;
    const requireRecentAuth = options.requireRecentAuth ?? false;
    const requiredCapability = options.requiredCapability;

    return this.tx(async (client) => {
      const owner = await this.repo.lockedOwner(client, claims.adminId);
      let root = assertActiveRoot(
        await this.repo.session(client, claims.familyId, true),
        owner,
        claims.adminId,
      );

      if (readOnly) {
        if (root.client_origin !== context.origin) throw adminUnauthenticated();
      } else {
        this.verifyCsrfMatch(root, context);
      }

      if (
        requiredCapability &&
        (!ADMIN_CAPABILITY_SET.has(requiredCapability) ||
          !this.grantedCapabilities.has(requiredCapability))
      ) {
        throw new ApiError(
          403,
          'ADMIN_FORBIDDEN',
          'No tienes permiso para realizar esta operación administrativa.',
        );
      }

      if (requireRecentAuth) {
        const recentMs = root.recent_auth_at?.getTime() ?? 0;
        const fresh =
          root.recent_auth_at !== null &&
          root.now.getTime() - recentMs <= ADMIN_RECENT_AUTH_SECONDS * 1000;
        if (!fresh) {
          throw new ApiError(
            403,
            'ADMIN_REAUTH_REQUIRED',
            'Se requiere reautenticación reciente para completar esta operación sensible.',
            [
              {
                maxAgeSeconds: ADMIN_RECENT_AUTH_SECONDS,
                reauthRequired: true,
              },
            ],
          );
        }
      }

      if (extendIdle) {
        const remainingIdleSeconds =
          (root.idle_expires_at.getTime() - root.now.getTime()) / 1000;
        if (
          remainingIdleSeconds <
          ADMIN_SESSION_IDLE_SECONDS - ADMIN_IDLE_WRITE_THROTTLE_SECONDS
        ) {
          root = await this.repo.touchInteractiveActivity(
            client,
            root.id,
            ADMIN_SESSION_IDLE_SECONDS,
          );
        }
      }

      return work(client, owner!, root, {
        accessTokenExpiresAtMs: claims.expiresAtMs,
      });
    });
  }

  async getSession(
    access: string,
    context: AdminBrowserContext,
  ): Promise<AdminSessionView> {
    // Passive read: NEVER extends idle_expires_at.
    return this.authorized(
      access,
      context,
      async (client, owner, root) => {
        const activeFactor = await this.repo.activeTotp(
          client,
          owner.id,
          false,
        );
        const remainingCodes = await this.repo.countRemainingRecoveryCodes(
          client,
          owner.id,
        );
        return {
          admin: {
            id: owner.id,
            displayName: owner.display_name,
            role: 'platform_owner',
          },
          sessionExpiresAt: root.expires_at.toISOString(),
          idleExpiresAt: root.idle_expires_at.toISOString(),
          recentAuthExpiresAt: this.recentAuthExpiresIso(root),
          authMethod: root.auth_method,
          totpConfigured: Boolean(activeFactor),
          remainingRecoveryCodes: remainingCodes,
          capabilities: [...this.grantedCapabilities],
        };
      },
      {
        readOnly: true,
        extendIdle: false,
        requiredCapability: 'admin.session.manage',
      },
    );
  }

  async reauthenticate(
    access: string,
    password: string,
    totpCode: string,
    context: AdminBrowserContext,
  ) {
    const correlationId = randomUUID();
    const claims = await this.tokens.verify(access, context);

    // Pre-verify password outside DB transaction to avoid holding locks during Argon2id.
    const snapshot = await this.tx((client) =>
      this.repo.findSingletonOwner(client, false),
    );
    const passwordMatches = await this.passwords.verify(
      snapshot?.id === claims.adminId ? snapshot.password_hash : undefined,
      password,
    );

    const outcome = await this.tx(async (client) => {
      const owner = await this.repo.lockedOwner(client, claims.adminId);
      const root = assertActiveRoot(
        await this.repo.session(client, claims.familyId, true),
        owner,
        claims.adminId,
      );
      this.verifyCsrfMatch(root, context);

      const key = abuseDigest(
        this.config.abuseSecret,
        'admin_reauth_identity',
        owner!.id,
      );
      const bucket = await this.repo.bucket(
        client,
        'admin_reauth_identity',
        key,
        REAUTH_LOCK_SECONDS,
      );
      if (bucket.locked_until && bucket.locked_until > bucket.now) {
        await this.audit.record(client, {
          actorType: 'owner',
          actorAdminId: owner!.id,
          action: 'admin_reauth_locked',
          resourceType: 'admin_session',
          resourceId: root.id,
          outcome: 'denied',
          correlationId,
        });
        return { kind: 'locked' as const };
      }

      const factor = await this.repo.activeTotp(client, owner!.id, true);
      let matchedStep: number | null = null;
      if (
        passwordMatches &&
        owner!.password_hash === snapshot?.password_hash &&
        factor
      ) {
        const secretBytes = decryptTotpSecret(
          {
            ciphertext: factor.secret_ciphertext,
            iv: factor.secret_iv,
            tag: factor.secret_tag,
            keyVersion: factor.key_version,
          },
          owner!.id,
          factor.id,
          this.config.totpKeys,
        );
        matchedStep = verifyTotpCode(
          secretBytes,
          totpCode,
          this.now(),
          factor.last_accepted_step !== null
            ? Number(factor.last_accepted_step)
            : null,
        );
      }

      if (matchedStep === null || !factor) {
        const prevFailures =
          bucket.now.getTime() - bucket.window_started_at.getTime() >=
          REAUTH_LOCK_SECONDS * 1000
            ? 0
            : bucket.attempts;
        const nextFailures = prevFailures + 1;
        const lock = nextFailures >= REAUTH_MAX_FAILURES;
        await this.repo.setIdentityAttempts(
          client,
          'admin_reauth_identity',
          key,
          nextFailures,
          lock ? REAUTH_LOCK_SECONDS : null,
          REAUTH_LOCK_SECONDS * 2,
        );
        await this.audit.record(client, {
          actorType: 'owner',
          actorAdminId: owner!.id,
          action: lock ? 'admin_reauth_locked' : 'admin_reauth_failed',
          resourceType: 'admin_session',
          resourceId: root.id,
          outcome: 'failure',
          correlationId,
          metadata: { locked: lock },
        });
        return { kind: 'invalid' as const };
      }

      if (!(await this.repo.advanceTotpStep(client, factor.id, matchedStep))) {
        return { kind: 'invalid' as const };
      }

      await this.repo.setIdentityAttempts(
        client,
        'admin_reauth_identity',
        key,
        0,
        null,
        REAUTH_LOCK_SECONDS,
      );
      const updated = await this.repo.markRecentAuth(
        client,
        root.id,
        ADMIN_SESSION_IDLE_SECONDS,
      );
      await this.audit.record(client, {
        actorType: 'owner',
        actorAdminId: owner!.id,
        action: 'admin_reauthenticated',
        resourceType: 'admin_session',
        resourceId: root.id,
        outcome: 'success',
        correlationId,
      });
      return { kind: 'ok' as const, root: updated };
    });

    if (outcome.kind === 'locked')
      throw new ApiError(
        429,
        'RATE_LIMITED',
        'Demasiados intentos fallidos de reautenticación. Inténtalo más tarde.',
        [{ retryAfter: REAUTH_LOCK_SECONDS }],
      );
    if (outcome.kind !== 'ok')
      throw adminUnauthenticated(
        'ADMIN_UNAUTHENTICATED',
        'Contraseña o código TOTP incorrectos.',
      );

    const issued = await this.tokens.issue(
      outcome.root.admin_id,
      outcome.root.id,
      this.effectiveExpiry(outcome.root),
      outcome.root.auth_method,
      context,
    );
    return {
      ...issued,
      tokenType: 'Bearer' as const,
      sessionExpiresAt: outcome.root.expires_at.toISOString(),
      idleExpiresAt: outcome.root.idle_expires_at.toISOString(),
      recentAuthExpiresAt: this.recentAuthExpiresIso(outcome.root),
    };
  }

  async changePassword(
    access: string,
    currentPassword: string,
    newPassword: string,
    context: AdminBrowserContext,
  ): Promise<void> {
    const correlationId = randomUUID();
    const claims = await this.tokens.verify(access, context);

    const snapshot = await this.tx((client) =>
      this.repo.findSingletonOwner(client, false),
    );
    const matchesCurrent = await this.passwords.verify(
      snapshot?.id === claims.adminId ? snapshot.password_hash : undefined,
      currentPassword,
    );
    const sameAsCurrent = matchesCurrent && currentPassword === newPassword;
    const nextHash =
      matchesCurrent && !sameAsCurrent
        ? await this.passwords.hash(newPassword)
        : '';

    const outcome = await this.tx(async (client) => {
      const owner = await this.repo.lockedOwner(client, claims.adminId);
      const root = assertActiveRoot(
        await this.repo.session(client, claims.familyId, true),
        owner,
        claims.adminId,
      );
      this.verifyCsrfMatch(root, context);

      const recentMs = root.recent_auth_at?.getTime() ?? 0;
      if (
        root.recent_auth_at === null ||
        root.now.getTime() - recentMs > ADMIN_RECENT_AUTH_SECONDS * 1000
      ) {
        return { kind: 'reauth_required' as const };
      }

      const key = abuseDigest(
        this.config.abuseSecret,
        'admin_password_change_identity',
        owner!.id,
      );
      const bucket = await this.repo.bucket(
        client,
        'admin_password_change_identity',
        key,
        REAUTH_LOCK_SECONDS,
      );
      if (bucket.locked_until && bucket.locked_until > bucket.now) {
        return { kind: 'locked' as const };
      }

      if (!matchesCurrent || owner!.password_hash !== snapshot?.password_hash) {
        const prevFailures =
          bucket.now.getTime() - bucket.window_started_at.getTime() >=
          REAUTH_LOCK_SECONDS * 1000
            ? 0
            : bucket.attempts;
        const nextFailures = prevFailures + 1;
        const lock = nextFailures >= REAUTH_MAX_FAILURES;
        await this.repo.setIdentityAttempts(
          client,
          'admin_password_change_identity',
          key,
          nextFailures,
          lock ? REAUTH_LOCK_SECONDS : null,
          REAUTH_LOCK_SECONDS * 2,
        );
        await this.audit.record(client, {
          actorType: 'owner',
          actorAdminId: owner!.id,
          action: 'admin_password_change_failed',
          resourceType: 'admin_account',
          resourceId: owner!.id,
          outcome: 'failure',
          correlationId,
          metadata: { locked: lock },
        });
        return { kind: 'invalid_current' as const };
      }

      if (sameAsCurrent) {
        return { kind: 'same_password' as const };
      }

      await this.repo.setIdentityAttempts(
        client,
        'admin_password_change_identity',
        key,
        0,
        null,
        REAUTH_LOCK_SECONDS,
      );
      await this.repo.updateOwnerPassword(client, owner!.id, nextHash);
      await this.repo.revokePendingTotp(client, owner!.id);
      await this.repo.revokeActiveChallenges(client, owner!.id);
      await this.repo.revokeAllFamilies(client, owner!.id, 'password_changed');
      await this.audit.record(client, {
        actorType: 'owner',
        actorAdminId: owner!.id,
        action: 'admin_password_changed',
        resourceType: 'admin_account',
        resourceId: owner!.id,
        outcome: 'success',
        correlationId,
      });
      return { kind: 'ok' as const };
    });

    if (outcome.kind === 'reauth_required')
      throw new ApiError(
        403,
        'ADMIN_REAUTH_REQUIRED',
        'Se requiere reautenticación reciente para cambiar la contraseña.',
        [{ maxAgeSeconds: ADMIN_RECENT_AUTH_SECONDS, reauthRequired: true }],
      );
    if (outcome.kind === 'locked')
      throw new ApiError(
        429,
        'RATE_LIMITED',
        'Demasiados intentos fallidos. Inténtalo más tarde.',
        [{ retryAfter: REAUTH_LOCK_SECONDS }],
      );
    if (outcome.kind === 'same_password')
      throw new ApiError(
        422,
        'VALIDATION_ERROR',
        'La nueva contraseña debe ser distinta a la actual.',
      );
    if (outcome.kind === 'invalid_current')
      throw new ApiError(
        422,
        'INVALID_CURRENT_PASSWORD',
        'La contraseña actual no es correcta.',
      );
  }

  async startTotpRotation(access: string, context: AdminBrowserContext) {
    const correlationId = randomUUID();
    return this.authorized(
      access,
      context,
      async (client, owner) => {
        await this.repo.revokePendingTotp(client, owner.id);
        const factorId = randomUUID();
        const secretBytes = generateTotpSecretBytes();
        const encrypted = encryptTotpSecret(
          secretBytes,
          owner.id,
          factorId,
          this.config.totpActiveKeyVersion,
          this.config.totpKeys,
        );
        await this.repo.insertTotpFactor(client, {
          id: factorId,
          adminId: owner.id,
          status: 'pending',
          ciphertext: encrypted.ciphertext,
          iv: encrypted.iv,
          tag: encrypted.tag,
          keyVersion: encrypted.keyVersion,
        });
        const provisioning = buildTotpProvisioning(secretBytes, owner.email);
        await this.audit.record(client, {
          actorType: 'owner',
          actorAdminId: owner.id,
          action: 'admin_totp_rotation_started',
          resourceType: 'admin_totp_factor',
          resourceId: factorId,
          outcome: 'success',
          correlationId,
        });
        return {
          otpauthUri: provisioning.otpauthUri,
          manualSecret: provisioning.manualSecret,
          digits: 6 as const,
          periodSeconds: 30 as const,
          algorithm: 'SHA1' as const,
        };
      },
      {
        readOnly: false,
        extendIdle: true,
        requireRecentAuth: true,
        requiredCapability: 'admin.security.manage',
      },
    );
  }

  async confirmTotpRotation(
    access: string,
    code: string,
    context: AdminBrowserContext,
  ) {
    const correlationId = randomUUID();
    const outcome = await this.authorized(
      access,
      context,
      async (client, owner) => {
        const pending = await this.repo.pendingTotp(client, owner.id, true);
        if (!pending) return { kind: 'not_pending' as const };

        if (
          pending.created_at.getTime() +
            ADMIN_TOTP_PENDING_TTL_SECONDS * 1000 <=
          pending.now.getTime()
        ) {
          await this.repo.revokePendingTotp(client, owner.id);
          await this.audit.record(client, {
            actorType: 'owner',
            actorAdminId: owner.id,
            action: 'admin_totp_rotation_expired',
            resourceType: 'admin_totp_factor',
            resourceId: pending.id,
            outcome: 'denied',
            correlationId,
          });
          return { kind: 'expired' as const };
        }

        const secretBytes = decryptTotpSecret(
          {
            ciphertext: pending.secret_ciphertext,
            iv: pending.secret_iv,
            tag: pending.secret_tag,
            keyVersion: pending.key_version,
          },
          owner.id,
          pending.id,
          this.config.totpKeys,
        );
        const matchedStep = verifyTotpCode(secretBytes, code, this.now(), null);
        if (matchedStep === null) {
          await this.audit.record(client, {
            actorType: 'owner',
            actorAdminId: owner.id,
            action: 'admin_totp_rotation_failed',
            resourceType: 'admin_totp_factor',
            resourceId: pending.id,
            outcome: 'failure',
            correlationId,
          });
          return { kind: 'invalid_code' as const };
        }

        // Deferred constraint trigger verifies active TOTP at COMMIT time.
        await this.repo.revokeActiveTotp(client, owner.id);
        await this.repo.activatePendingTotp(client, pending.id, matchedStep);

        const recoveryCodes = generateRecoveryCodes();
        const batchId = randomUUID();
        await this.repo.revokeAllRecoveryCodes(client, owner.id);
        await this.repo.insertRecoveryCodes(
          client,
          owner.id,
          batchId,
          recoveryCodes.map((c) =>
            recoveryCodeDigest(
              this.config.recoverySecret,
              normalizeRecoveryCode(c)!,
            ),
          ),
        );

        await this.audit.record(client, {
          actorType: 'owner',
          actorAdminId: owner.id,
          action: 'admin_totp_rotated',
          resourceType: 'admin_totp_factor',
          resourceId: pending.id,
          outcome: 'success',
          correlationId,
          metadata: { recoveryCodesRegenerated: recoveryCodes.length },
        });

        return {
          kind: 'ok' as const,
          totpConfigured: true as const,
          recoveryCodes,
          remainingRecoveryCodes: recoveryCodes.length,
        };
      },
      {
        readOnly: false,
        extendIdle: true,
        requireRecentAuth: true,
        requiredCapability: 'admin.security.manage',
      },
    );

    if (outcome.kind === 'not_pending')
      throw new ApiError(
        409,
        'TOTP_SETUP_NOT_PENDING',
        'No hay una rotación de autenticador pendiente para confirmar.',
      );
    if (outcome.kind === 'expired')
      throw new ApiError(
        409,
        'TOTP_SETUP_NOT_PENDING',
        'La rotación de autenticador expiró. Inicia una nueva rotación.',
      );
    if (outcome.kind === 'invalid_code')
      throw new ApiError(
        422,
        'INVALID_TOTP_CODE',
        'El código del nuevo autenticador no es válido.',
      );

    return {
      totpConfigured: outcome.totpConfigured,
      recoveryCodes: outcome.recoveryCodes,
      remainingRecoveryCodes: outcome.remainingRecoveryCodes,
    };
  }

  async cancelTotpRotation(access: string, context: AdminBrowserContext) {
    const correlationId = randomUUID();
    await this.authorized(
      access,
      context,
      async (client, owner) => {
        const revoked = await this.repo.revokePendingTotp(client, owner.id);
        if (revoked) {
          await this.audit.record(client, {
            actorType: 'owner',
            actorAdminId: owner.id,
            action: 'admin_totp_rotation_canceled',
            resourceType: 'admin_totp_factor',
            outcome: 'success',
            correlationId,
          });
        }
      },
      {
        readOnly: false,
        extendIdle: true,
        requireRecentAuth: false,
        requiredCapability: 'admin.security.manage',
      },
    );
  }

  async regenerateRecoveryCodes(access: string, context: AdminBrowserContext) {
    const correlationId = randomUUID();
    return this.authorized(
      access,
      context,
      async (client, owner) => {
        const recoveryCodes = generateRecoveryCodes();
        const batchId = randomUUID();
        await this.repo.revokeAllRecoveryCodes(client, owner.id);
        await this.repo.insertRecoveryCodes(
          client,
          owner.id,
          batchId,
          recoveryCodes.map((c) =>
            recoveryCodeDigest(
              this.config.recoverySecret,
              normalizeRecoveryCode(c)!,
            ),
          ),
        );
        await this.audit.record(client, {
          actorType: 'owner',
          actorAdminId: owner.id,
          action: 'admin_recovery_codes_regenerated',
          resourceType: 'admin_recovery_codes',
          resourceId: batchId,
          outcome: 'success',
          correlationId,
          metadata: { count: recoveryCodes.length },
        });
        return {
          recoveryCodes,
          remainingRecoveryCodes: recoveryCodes.length,
        };
      },
      {
        readOnly: false,
        extendIdle: true,
        requireRecentAuth: true,
        requiredCapability: 'admin.security.manage',
      },
    );
  }

  async logout(rawRefresh: string, context: AdminBrowserContext) {
    const correlationId = randomUUID();
    if (!/^[A-Za-z0-9_-]{43}$/.test(rawRefresh)) return;
    await this.tx(async (client) => {
      const row = await this.repo.byRefresh(client, tokenDigest(rawRefresh));
      if (!row) return;
      await this.repo.lockedOwner(client, row.admin_id);
      const root = await this.repo.session(client, row.family_id, true);
      if (!root) return;
      this.verifyCsrfMatch(root, context);
      await this.repo.revokePendingTotp(client, row.admin_id);
      const revoked = await this.repo.revokeFamily(client, root.id, 'logout');
      if (revoked) {
        await this.audit.record(client, {
          actorType: 'owner',
          actorAdminId: row.admin_id,
          action: 'admin_logout',
          resourceType: 'admin_session',
          resourceId: root.id,
          outcome: 'success',
          correlationId,
        });
      }
    });
  }

  async logoutAll(access: string, context: AdminBrowserContext) {
    const correlationId = randomUUID();
    // Deliberately does NOT require recent reauth so the owner can cut off access immediately.
    await this.authorized(
      access,
      context,
      async (client, owner, root) => {
        await this.repo.revokePendingTotp(client, owner.id);
        await this.repo.revokeAllFamilies(client, owner.id, 'logout_all');
        await this.repo.revokeActiveChallenges(client, owner.id);
        await this.audit.record(client, {
          actorType: 'owner',
          actorAdminId: owner.id,
          action: 'admin_logout_all',
          resourceType: 'admin_session',
          resourceId: root.id,
          outcome: 'success',
          correlationId,
        });
      },
      {
        readOnly: false,
        extendIdle: false,
        requireRecentAuth: false,
        requiredCapability: 'admin.session.manage',
      },
    );
  }

  async cleanupExpiredArtifacts(): Promise<number> {
    return this.tx((client) => this.repo.cleanupExpiredArtifacts(client));
  }

  // Operational CLI provisioning: never exposed via HTTP.
  async provisionOwner(input: {
    readonly email: string;
    readonly displayName: string;
    readonly password: string;
    readonly verifyInitialCode: (provisioning: {
      otpauthUri: string;
      manualSecret: string;
    }) => Promise<string>;
  }) {
    const normalizedEmail = input.email.trim().toLowerCase();
    const displayName = input.displayName.trim();
    const existing = await this.tx((client) =>
      this.repo.findSingletonOwner(client, false),
    );
    if (existing) {
      throw new ApiError(
        409,
        'ADMIN_ALREADY_PROVISIONED',
        'Ya existe una cuenta de propietario registrada.',
      );
    }

    const secretBytes = generateTotpSecretBytes();
    const provisioning = buildTotpProvisioning(secretBytes, normalizedEmail);
    const code = (await input.verifyInitialCode(provisioning)).trim();
    const matchedStep = verifyTotpCode(secretBytes, code, this.now(), null);
    if (matchedStep === null) {
      throw new ApiError(
        422,
        'INVALID_TOTP_CODE',
        'El código TOTP inicial no es válido. No se creó la cuenta administrativa.',
      );
    }

    const passwordHash = await this.passwords.hash(input.password);
    const recoveryCodes = generateRecoveryCodes();
    const batchId = randomUUID();
    const correlationId = randomUUID();

    return this.tx(async (client) => {
      const owner = await this.repo.insertOwner(client, {
        email: normalizedEmail,
        displayName,
        passwordHash,
        status: 'pending_setup',
      });
      const factorId = randomUUID();
      const encrypted = encryptTotpSecret(
        secretBytes,
        owner.id,
        factorId,
        this.config.totpActiveKeyVersion,
        this.config.totpKeys,
      );
      await this.repo.insertTotpFactor(client, {
        id: factorId,
        adminId: owner.id,
        status: 'active',
        ciphertext: encrypted.ciphertext,
        iv: encrypted.iv,
        tag: encrypted.tag,
        keyVersion: encrypted.keyVersion,
        lastAcceptedStep: matchedStep,
      });
      await this.repo.setOwnerStatus(client, owner.id, 'active');
      await this.repo.insertRecoveryCodes(
        client,
        owner.id,
        batchId,
        recoveryCodes.map((c) =>
          recoveryCodeDigest(
            this.config.recoverySecret,
            normalizeRecoveryCode(c)!,
          ),
        ),
      );
      await this.audit.record(client, {
        actorType: 'operator_cli',
        actorAdminId: owner.id,
        action: 'admin_account_provisioned',
        resourceType: 'admin_account',
        resourceId: owner.id,
        outcome: 'success',
        correlationId,
        metadata: { recoveryCodesCount: recoveryCodes.length },
      });
      return {
        adminId: owner.id,
        email: owner.email,
        displayName: owner.display_name,
        recoveryCodes,
      };
    });
  }

  // Operational CLI exceptional recovery: never exposed via HTTP, never leaves active account without verified MFA.
  async exceptionalRecoverOwner(input: {
    readonly reason: string;
    readonly newPassword?: string;
    readonly resetTotp?: boolean;
    readonly enableAccount?: boolean;
    readonly verifyNewTotp?: (provisioning: {
      otpauthUri: string;
      manualSecret: string;
    }) => Promise<string>;
  }) {
    const cleanReason = input.reason.trim();
    if (cleanReason.length < 5 || cleanReason.length > 500) {
      throw new ApiError(
        422,
        'VALIDATION_ERROR',
        'La recuperación excepcional exige un motivo operativo (5–500 caracteres).',
      );
    }
    if (!input.newPassword && !input.resetTotp && !input.enableAccount) {
      throw new ApiError(
        422,
        'VALIDATION_ERROR',
        'Indica al menos una acción de recuperación (--reset-password, --reset-totp o --enable).',
      );
    }

    const ownerSnapshot = await this.tx((client) =>
      this.repo.findSingletonOwner(client, false),
    );
    if (!ownerSnapshot) {
      throw new ApiError(
        404,
        'NOT_FOUND',
        'No existe ninguna cuenta de propietario aprovisionada.',
      );
    }

    let nextTotp:
      | { secretBytes: Buffer; matchedStep: number; recoveryCodes: string[] }
      | undefined;

    if (input.resetTotp) {
      if (!input.verifyNewTotp) {
        throw new ApiError(
          422,
          'VALIDATION_ERROR',
          'Re-enrolar TOTP requiere verificación en vivo del nuevo código antes de activar.',
        );
      }
      const secretBytes = generateTotpSecretBytes();
      const provisioning = buildTotpProvisioning(
        secretBytes,
        ownerSnapshot.email,
      );
      const code = (await input.verifyNewTotp(provisioning)).trim();
      const matchedStep = verifyTotpCode(secretBytes, code, this.now(), null);
      if (matchedStep === null) {
        throw new ApiError(
          422,
          'INVALID_TOTP_CODE',
          'El código del nuevo autenticador no es válido. No se aplicó la recuperación.',
        );
      }
      nextTotp = {
        secretBytes,
        matchedStep,
        recoveryCodes: generateRecoveryCodes(),
      };
    }

    const nextPasswordHash = input.newPassword
      ? await this.passwords.hash(input.newPassword)
      : undefined;
    const correlationId = randomUUID();

    return this.tx(async (client) => {
      const owner = await this.repo.findSingletonOwner(client, true);
      if (!owner) {
        throw new ApiError(
          404,
          'NOT_FOUND',
          'Cuenta administrativa no encontrada.',
        );
      }

      // Always invalidate all active sessions, challenges and pending TOTP on exceptional recovery.
      await this.repo.revokeAllFamilies(
        client,
        owner.id,
        'exceptional_recovery',
      );
      await this.repo.revokeActiveChallenges(client, owner.id);
      await this.repo.revokePendingTotp(client, owner.id);

      const willBeActive = input.enableAccount
        ? true
        : owner.status === 'active';

      if (nextTotp) {
        await this.repo.revokeActiveTotp(client, owner.id);
        const factorId = randomUUID();
        const encrypted = encryptTotpSecret(
          nextTotp.secretBytes,
          owner.id,
          factorId,
          this.config.totpActiveKeyVersion,
          this.config.totpKeys,
        );
        await this.repo.insertTotpFactor(client, {
          id: factorId,
          adminId: owner.id,
          status: 'active',
          ciphertext: encrypted.ciphertext,
          iv: encrypted.iv,
          tag: encrypted.tag,
          keyVersion: encrypted.keyVersion,
          lastAcceptedStep: nextTotp.matchedStep,
        });
        await this.repo.revokeAllRecoveryCodes(client, owner.id);
        await this.repo.insertRecoveryCodes(
          client,
          owner.id,
          randomUUID(),
          nextTotp.recoveryCodes.map((c) =>
            recoveryCodeDigest(
              this.config.recoverySecret,
              normalizeRecoveryCode(c)!,
            ),
          ),
        );
      } else if (willBeActive) {
        // Never leave an active account without a verified MFA factor.
        const currentFactor = await this.repo.activeTotp(
          client,
          owner.id,
          true,
        );
        if (!currentFactor) {
          throw new ApiError(
            409,
            'ADMIN_MFA_REQUIRED',
            'La cuenta carece de un factor TOTP verificado. Ejecuta recuperación con --reset-totp.',
          );
        }
      }

      if (nextPasswordHash) {
        await this.repo.updateOwnerPassword(client, owner.id, nextPasswordHash);
      }

      let resultingStatus: AdminAccountRow['status'] = owner.status;
      let accountEnabled = false;
      if (input.enableAccount && owner.status !== 'active') {
        await this.repo.setOwnerStatus(client, owner.id, 'active');
        resultingStatus = 'active';
        accountEnabled = true;
      }

      await this.audit.record(client, {
        actorType: 'operator_cli',
        actorAdminId: owner.id,
        action: 'admin_exceptional_recovery',
        resourceType: 'admin_account',
        resourceId: owner.id,
        outcome: 'success',
        reason: cleanReason,
        correlationId,
        metadata: {
          passwordReset: Boolean(nextPasswordHash),
          totpReset: Boolean(nextTotp),
          accountEnabled,
          resultingStatus,
        },
      });

      return {
        adminId: owner.id,
        status: resultingStatus,
        recoveryCodes: nextTotp?.recoveryCodes,
      };
    });
  }
}
