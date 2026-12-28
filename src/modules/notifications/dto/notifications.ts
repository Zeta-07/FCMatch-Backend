import { z } from 'zod';

export const notificationId = z.uuid();
export const emptyNotificationInput = z.strictObject({});
export const notificationsQuery = z.strictObject({
  limit: z
    .string()
    .regex(/^[1-9][0-9]?$/)
    .transform(Number)
    .pipe(z.number().int().min(1).max(50))
    .default(20),
  filter: z.enum(['all', 'read', 'unread']).default('all'),
  cursor: z.string().min(1).max(2048).optional(),
});

export const notificationTarget = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('match'), id: notificationId }),
  z.strictObject({
    kind: z.literal('tournament'),
    id: notificationId,
    section: z.enum(['overview', 'matches']),
  }),
  z.strictObject({ kind: z.literal('friend_request'), id: notificationId }),
  z.strictObject({
    kind: z.literal('tournament_invitation'),
    id: notificationId,
  }),
  z.strictObject({ kind: z.literal('account'), id: notificationId }),
]);
export const notificationEvent = z
  .strictObject({
    eventKey: z
      .string()
      .min(1)
      .max(200)
      .refine((value) => value === value.trim()),
    type: z.enum([
      'match_created',
      'result_reported',
      'result_confirmed',
      'match_disputed',
      'round_started',
      'phase_started',
      'participation_ended',
      'participation_expelled',
      'participation_withdrawn',
      'participation_disqualified',
      'friend_request',
      'friend_request_accepted',
      'tournament_invitation',
      'tournament_invitation_accepted',
      'account_restricted',
      'account_restriction_lifted',
      'content_moderated',
    ]),
    target: notificationTarget,
    recipientIds: z.array(notificationId),
  })
  .superRefine((event, context) => {
    if (event.type === 'content_moderated') {
      const validTarget =
        event.target.kind === 'account' ||
        (event.target.kind === 'tournament' &&
          event.target.section === 'overview');
      if (!validTarget) {
        context.addIssue({
          code: 'custom',
          message: 'Destino incompatible con el evento.',
        });
      }
      return;
    }
    if (
      event.type === 'account_restricted' ||
      event.type === 'account_restriction_lifted'
    ) {
      if (event.target.kind !== 'account') {
        context.addIssue({
          code: 'custom',
          message: 'Destino incompatible con el evento.',
        });
      }
      return;
    }
    const participation =
      event.type === 'participation_ended' ||
      event.type === 'participation_expelled' ||
      event.type === 'participation_withdrawn' ||
      event.type === 'participation_disqualified';
    const kind =
      event.type === 'friend_request' ||
      event.type === 'friend_request_accepted'
        ? 'friend_request'
        : event.type === 'tournament_invitation' ||
            event.type === 'tournament_invitation_accepted'
          ? 'tournament_invitation'
          : event.type === 'round_started' ||
              event.type === 'phase_started' ||
              participation
            ? 'tournament'
            : 'match';
    if (
      event.target.kind !== kind ||
      (kind === 'tournament' &&
        event.target.kind === 'tournament' &&
        event.target.section !== (participation ? 'overview' : 'matches'))
    )
      context.addIssue({
        code: 'custom',
        message: 'Destino incompatible con el evento.',
      });
  });

// Preserve PostgreSQL microseconds; Date.toISOString() would lose precision.
export const notificationTimestamp = z.iso.datetime({ precision: 6 });
export const notificationCursor = z.strictObject({
  version: z.literal(1),
  purpose: z.literal('notifications:v1'),
  userId: notificationId,
  filter: z.enum(['all', 'read', 'unread']),
  limit: z.number().int().min(1).max(50),
  order: z.literal('created_at_desc,id_desc'),
  createdAt: notificationTimestamp,
  id: notificationId,
});
