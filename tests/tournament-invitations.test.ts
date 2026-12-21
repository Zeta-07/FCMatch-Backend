import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  eligibleFriendsQuery,
  emptyInvitationInput,
  invitationId,
  invitationsQuery,
  sendInvitationBody,
} from '../src/modules/tournaments/dto/invitations.js';

const UUID = '00000000-0000-4000-8000-000000000001';

test('DTO invitaciones RF-09: defaults, filtros, búsqueda de amigos y rechazo de extras', () => {
  assert.equal(invitationId.parse(UUID), UUID);
  assert.throws(() => invitationId.parse('12345678'));

  assert.deepEqual(invitationsQuery.parse({}), {
    status: 'pending',
    page: 1,
    limit: 4,
  });
  assert.deepEqual(
    invitationsQuery.parse({ status: 'history', page: '2', limit: '10' }),
    { status: 'history', page: 2, limit: 10 },
  );
  assert.throws(() => invitationsQuery.parse({ status: 'accepted' }));
  assert.throws(() => invitationsQuery.parse({ limit: '51' }));
  assert.throws(() => invitationsQuery.parse({ extra: 'x' }));

  assert.deepEqual(eligibleFriendsQuery.parse({}), { page: 1, limit: 4 });
  assert.deepEqual(
    eligibleFriendsQuery.parse({ query: '  jugador  ', page: '1', limit: '4' }),
    { query: 'jugador', page: 1, limit: 4 },
  );
  assert.throws(() => eligibleFriendsQuery.parse({ query: '   ' }));
  assert.throws(() => eligibleFriendsQuery.parse({ query: 'a'.repeat(31) }));
  assert.throws(() => eligibleFriendsQuery.parse({ query: 'abc\u0007' }));

  assert.deepEqual(sendInvitationBody.parse({ targetPublicId: UUID }), {
    targetPublicId: UUID,
  });
  assert.deepEqual(sendInvitationBody.parse({ targetPublicId: '12345678' }), {
    targetPublicId: '12345678',
  });
  assert.throws(() =>
    sendInvitationBody.parse({ targetPublicId: UUID, force: true }),
  );
  assert.throws(() => emptyInvitationInput.parse({ extra: 1 }));
});
