import type { Pool, PoolClient } from 'pg';

export type AdminAuditActorType = 'owner' | 'operator_cli' | 'system';
export type AdminAuditOutcome = 'success' | 'failure' | 'denied';

export interface AdminAuditRecordInput {
  readonly actorType: AdminAuditActorType;
  readonly actorAdminId: string | null;
  readonly action: string;
  readonly resourceType: string;
  readonly resourceId: string | null;
  readonly caseId?: string | null;
  readonly outcome: AdminAuditOutcome;
  readonly reason?: string | null;
  readonly correlationId: string;
  readonly metadata: Record<string, string | number | boolean | null>;
}

export class AdminAuditRepository {
  constructor(private readonly pool: Pool) {}

  async append(
    client: PoolClient | null,
    entry: AdminAuditRecordInput,
  ): Promise<string> {
    const runner = client ?? this.pool;
    const result = await runner.query<{ id: string }>(
      `INSERT INTO fcmatch.admin_audit_events (
        actor_type,
        actor_admin_id,
        action,
        resource_type,
        resource_id,
        case_id,
        outcome,
        reason,
        correlation_id,
        metadata
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)
      RETURNING id`,
      [
        entry.actorType,
        entry.actorAdminId,
        entry.action,
        entry.resourceType,
        entry.resourceId,
        entry.caseId ?? null,
        entry.outcome,
        entry.reason ?? null,
        entry.correlationId,
        JSON.stringify(entry.metadata),
      ],
    );
    return result.rows[0]!.id;
  }
}
