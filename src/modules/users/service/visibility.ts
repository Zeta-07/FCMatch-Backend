import type { PoolClient } from 'pg';

export type ViewerRelationshipStatus =
  'self' | 'none' | 'friends' | 'outgoing_request' | 'incoming_request';

export type ViewerRelationship = {
  status: ViewerRelationshipStatus;
  requestId: string | null;
  canSendRequest: boolean;
  cooldownUntil: string | null;
};

// Puerto de solo lectura inyectado desde la composición de app para evitar
// dependencias circulares entre users y friends/safety (AGENTS.md §2.1).
export interface VisibilityPolicy {
  isBlockedBetween(
    client: PoolClient,
    viewerUserId: string,
    targetUserId: string,
  ): Promise<boolean>;
  blockedUserIds(
    client: PoolClient,
    viewerUserId: string,
  ): Promise<readonly string[]>;
  relationships(
    client: PoolClient,
    viewerUserId: string,
    targetUserIds: readonly string[],
  ): Promise<ReadonlyMap<string, ViewerRelationship>>;
}

export const defaultVisibilityPolicy: VisibilityPolicy = {
  async isBlockedBetween() {
    return false;
  },
  async blockedUserIds() {
    return [];
  },
  async relationships() {
    return new Map<string, ViewerRelationship>();
  },
};
