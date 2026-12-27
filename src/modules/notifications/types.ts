import type { PoolClient } from 'pg';

export type NotificationType =
  | 'match_created'
  | 'result_reported'
  | 'result_confirmed'
  | 'match_disputed'
  | 'round_started'
  | 'phase_started'
  | 'participation_ended'
  | 'participation_expelled'
  | 'participation_withdrawn'
  | 'participation_disqualified'
  | 'friend_request'
  | 'friend_request_accepted'
  | 'tournament_invitation'
  | 'tournament_invitation_accepted'
  | 'account_restricted'
  | 'account_restriction_lifted'
  | 'content_moderated';

export type NotificationTarget =
  | { kind: 'match'; id: string }
  | { kind: 'tournament'; id: string; section: 'overview' | 'matches' }
  | { kind: 'friend_request'; id: string }
  | { kind: 'tournament_invitation'; id: string }
  | { kind: 'account'; id: string };

export type NotificationItem = {
  id: string;
  type: NotificationType;
  target: NotificationTarget;
  readAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type NotificationFilter = 'all' | 'read' | 'unread';
export type NotificationPosition = { createdAt: string; id: string };
export type NotificationPageQuery = {
  limit: number;
  filter: NotificationFilter;
  after?: NotificationPosition;
};

// Only trusted domain services may supply recipients after checking domain permissions.
export type NotificationEvent = {
  eventKey: string;
  type: NotificationType;
  target: NotificationTarget;
  recipientIds: string[];
};

export interface NotificationStore {
  list(
    client: PoolClient,
    userId: string,
    query: NotificationPageQuery,
  ): Promise<NotificationItem[]>;
  unreadCount(client: PoolClient, userId: string): Promise<number>;
  markRead(
    client: PoolClient,
    userId: string,
    id: string,
  ): Promise<NotificationItem | undefined>;
  markAllRead(client: PoolClient, userId: string): Promise<number>;
  deleteRead(client: PoolClient, userId: string): Promise<number>;
  insert(client: PoolClient, event: NotificationEvent): Promise<number>;
}
