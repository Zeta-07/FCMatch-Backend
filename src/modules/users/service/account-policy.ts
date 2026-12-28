import type { PoolClient } from 'pg';
import { ApiError } from '../../../shared/errors/api-error.js';
import {
  AccountPolicyRepository,
  type ActiveAccountMeasureRow,
} from '../repository/account-policy.js';
import type { SessionsRepository } from '../repository/sessions.js';

export interface AccountRestrictionNotice {
  readonly mode: 'restricted';
  readonly expiresAt: string;
  readonly supportContact: string | null;
}

export class AccountPolicyService {
  constructor(
    private readonly repo: AccountPolicyRepository,
    private readonly sessionsRepo: SessionsRepository,
    private readonly supportContactEmail: string | null = null,
    private readonly now: () => Date = () => new Date(),
  ) {}

  currentTime(): Date {
    return this.now();
  }

  supportContact(): string | null {
    const trimmed = this.supportContactEmail?.trim() ?? '';
    return trimmed.length > 0 ? trimmed : null;
  }

  async getActiveInTx(
    client: PoolClient,
    userId: string,
  ): Promise<ActiveAccountMeasureRow | undefined> {
    return this.repo.findActiveMeasure(client, userId, this.now());
  }

  async getOwnRestrictionNoticeInTx(
    client: PoolClient,
    userId: string,
  ): Promise<AccountRestrictionNotice | null> {
    const active = await this.getActiveInTx(client, userId);
    if (!active || active.mode !== 'restricted') return null;
    return {
      mode: 'restricted',
      expiresAt: active.expiresAt,
      supportContact: this.supportContact(),
    };
  }

  throwSuspended(active: ActiveAccountMeasureRow): never {
    throw new ApiError(
      403,
      'ACCOUNT_SUSPENDED',
      'Tu cuenta se encuentra suspendida temporalmente.',
      [
        {
          mode: 'full_block',
          expiresAt: active.expiresAt,
          supportContact: this.supportContact(),
        },
      ],
    );
  }

  async assertNotFullBlockedInTx(
    client: PoolClient,
    userId: string,
  ): Promise<ActiveAccountMeasureRow | undefined> {
    const active = await this.getActiveInTx(client, userId);
    if (active?.mode === 'full_block') {
      this.throwSuspended(active);
    }
    return active;
  }

  async assertActorAllowedInTx(
    client: PoolClient,
    userId: string,
    message = 'Tu cuenta tiene una restricción temporal activa y no puede realizar esta acción.',
  ): Promise<void> {
    const active = await this.assertNotFullBlockedInTx(client, userId);
    if (active?.mode === 'restricted') {
      throw new ApiError(403, 'ACCOUNT_RESTRICTED', message, [
        {
          mode: 'restricted',
          expiresAt: active.expiresAt,
          supportContact: this.supportContact(),
        },
      ]);
    }
  }

  async assertTargetEligibleInTx(
    client: PoolClient,
    targetUserId: string,
    message = 'El usuario seleccionado no puede asumir esta función en este momento.',
  ): Promise<void> {
    const active = await this.getActiveInTx(client, targetUserId);
    if (active) {
      throw new ApiError(409, 'TARGET_USER_RESTRICTED', message);
    }
  }

  async revokeAllUserSessionsInTx(
    client: PoolClient,
    userId: string,
    measureId?: string,
  ): Promise<void> {
    if (measureId) {
      await this.sessionsRepo.revokeAllForMeasure(client, userId, measureId);
      return;
    }
    await this.sessionsRepo.revokeAll(client, userId);
  }
}
