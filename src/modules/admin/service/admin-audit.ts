import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import {
  AdminAuditRepository,
  type AdminAuditActorType,
  type AdminAuditOutcome,
} from '../repository/admin-audit.js';

const FORBIDDEN_KEY_PATTERN =
  /password|secret|token|cookie|hash|totp|otp|recovery_code|authorization|signed|url|uri|cipher|key/i;

const MAX_METADATA_KEYS = 16;
const MAX_STRING_VALUE = 160;

export function sanitizeAuditMetadata(
  raw?: Record<string, unknown>,
): Record<string, string | number | boolean | null> {
  if (!raw) return {};
  const clean: Record<string, string | number | boolean | null> = {};
  let count = 0;
  for (const [key, value] of Object.entries(raw)) {
    if (count >= MAX_METADATA_KEYS) break;
    if (!/^[a-zA-Z0-9_]{1,48}$/.test(key) || FORBIDDEN_KEY_PATTERN.test(key))
      continue;
    if (
      value === null ||
      typeof value === 'boolean' ||
      (typeof value === 'number' && Number.isFinite(value))
    ) {
      clean[key] = value;
      count++;
    } else if (typeof value === 'string') {
      const sanitized = [...value]
        .filter((ch) => ch.codePointAt(0)! >= 32 && ch.codePointAt(0)! !== 127)
        .join('')
        .trim()
        .slice(0, MAX_STRING_VALUE);
      clean[key] = sanitized;
      count++;
    }
  }
  return clean;
}

export function sanitizeAuditReason(
  raw: string | null | undefined,
): string | null {
  if (!raw) return null;
  const cleaned = [...raw]
    .filter((ch) => ch.codePointAt(0)! >= 32 && ch.codePointAt(0)! !== 127)
    .join('')
    .trim()
    .slice(0, 500);
  return cleaned.length > 0 ? cleaned : null;
}

export class AdminAuditService {
  constructor(private readonly repo: AdminAuditRepository) {}

  async record(
    client: PoolClient | null,
    input: {
      readonly actorType: AdminAuditActorType;
      readonly actorAdminId: string | null;
      readonly action: string;
      readonly resourceType: string;
      readonly resourceId?: string | null;
      readonly caseId?: string | null;
      readonly outcome: AdminAuditOutcome;
      readonly reason?: string | null;
      readonly correlationId?: string;
      readonly metadata?: Record<string, unknown>;
    },
  ): Promise<string> {
    return this.repo.append(client, {
      actorType: input.actorType,
      actorAdminId: input.actorAdminId,
      action: input.action,
      resourceType: input.resourceType,
      resourceId: input.resourceId ?? null,
      caseId: input.caseId ?? null,
      outcome: input.outcome,
      reason: sanitizeAuditReason(input.reason),
      correlationId: input.correlationId ?? randomUUID(),
      metadata: sanitizeAuditMetadata(input.metadata),
    });
  }
}
