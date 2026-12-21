import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadSocialLimitsConfig } from '../src/shared/config/social.js';
import { notificationEvent } from '../src/modules/notifications/dto/notifications.js';
import { defaultVisibilityPolicy } from '../src/modules/users/service/visibility.js';

const UUID_A = '00000000-0000-4000-8000-000000000001';
const UUID_B = '00000000-0000-4000-8000-000000000002';

test('configuración social Fase 3: valores por defecto aprobados y sobreescritura configurable', () => {
  const defaults = loadSocialLimitsConfig({});
  assert.deepEqual(defaults, {
    friendRequests: {
      maxPerHour: 10,
      maxPerDay: 40,
      maxPendingSent: 100,
      rejectCooldownMinutes: 1440,
      cancelCooldownMinutes: 10,
    },
    tournamentInvitations: {
      maxPerHour: 20,
      maxPerDay: 80,
      cooldownMinutes: 1440,
    },
    safetyReports: {
      maxPerHour: 10,
      maxPerDay: 30,
    },
  });

  const custom = loadSocialLimitsConfig({
    FRIEND_REQUEST_MAX_PER_HOUR: '5',
    FRIEND_REQUEST_MAX_PER_DAY: '15',
    FRIEND_REQUEST_MAX_PENDING_SENT: '25',
    FRIEND_REQUEST_REJECT_COOLDOWN_MINUTES: '720',
    FRIEND_REQUEST_CANCEL_COOLDOWN_MINUTES: '5',
    TOURNAMENT_INVITATION_MAX_PER_HOUR: '12',
    TOURNAMENT_INVITATION_MAX_PER_DAY: '50',
    TOURNAMENT_INVITATION_COOLDOWN_MINUTES: '360',
    SAFETY_REPORT_MAX_PER_HOUR: '8',
    SAFETY_REPORT_MAX_PER_DAY: '24',
  });
  assert.equal(custom.safetyReports.maxPerHour, 8);
  assert.equal(custom.safetyReports.maxPerDay, 24);
  assert.equal(custom.friendRequests.maxPerHour, 5);
  assert.equal(custom.tournamentInvitations.maxPerDay, 50);

  assert.throws(
    () =>
      loadSocialLimitsConfig({
        SAFETY_REPORT_MAX_PER_HOUR: 'valor-secreto-invalido',
      }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /SAFETY_REPORT_MAX_PER_HOUR/);
      assert.ok(!error.message.includes('valor-secreto-invalido'));
      return true;
    },
  );
  assert.throws(() =>
    loadSocialLimitsConfig({ FRIEND_REQUEST_MAX_PER_DAY: '0' }),
  );
});

test('DTO notificaciones Fase 3: acepta friend_request_accepted y tournament_invitation_accepted con destinos exactos', () => {
  const friendAccepted = notificationEvent.parse({
    eventKey: `friend_request:${UUID_B}:accepted`,
    type: 'friend_request_accepted',
    target: { kind: 'friend_request', id: UUID_B },
    recipientIds: [UUID_A],
  });
  assert.equal(friendAccepted.type, 'friend_request_accepted');
  assert.equal(friendAccepted.target.kind, 'friend_request');

  const invitationAccepted = notificationEvent.parse({
    eventKey: `tournament_invitation:${UUID_B}:accepted`,
    type: 'tournament_invitation_accepted',
    target: { kind: 'tournament_invitation', id: UUID_B },
    recipientIds: [UUID_A],
  });
  assert.equal(invitationAccepted.type, 'tournament_invitation_accepted');
  assert.equal(invitationAccepted.target.kind, 'tournament_invitation');

  assert.throws(() =>
    notificationEvent.parse({
      eventKey: `friend_request:${UUID_B}:bad`,
      type: 'friend_request_accepted',
      target: { kind: 'tournament_invitation', id: UUID_B },
      recipientIds: [UUID_A],
    }),
  );

  assert.throws(() =>
    notificationEvent.parse({
      eventKey: `tournament_invitation:${UUID_B}:bad`,
      type: 'tournament_invitation_accepted',
      target: { kind: 'friend_request', id: UUID_B },
      recipientIds: [UUID_A],
    }),
  );
});

test('VisibilityPolicy por defecto: retrocompatible sin bloqueos ni relaciones', async () => {
  const fakeClient = {} as never;
  assert.equal(
    await defaultVisibilityPolicy.isBlockedBetween(fakeClient, UUID_A, UUID_B),
    false,
  );
  assert.deepEqual(
    await defaultVisibilityPolicy.blockedUserIds(fakeClient, UUID_A),
    [],
  );
  const relations = await defaultVisibilityPolicy.relationships(
    fakeClient,
    UUID_A,
    [UUID_B],
  );
  assert.equal(relations.size, 0);
});
