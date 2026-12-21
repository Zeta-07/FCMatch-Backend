import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  emptySocialInput,
  friendRequestId,
  friendRequestsQuery,
  publicUserRef,
  socialPaginationQuery,
  targetUserBody,
} from '../src/modules/friends/dto/friends.js';
import { createSafetyReportBody } from '../src/modules/safety/dto/safety.js';

const UUID = '00000000-0000-4000-8000-000000000001';

test('DTO friends: valida referencias UUID/PublicNumber, paginación y rechaza extras', () => {
  assert.equal(publicUserRef.parse(UUID), UUID);
  assert.equal(publicUserRef.parse('12345678'), '12345678');
  assert.throws(() => publicUserRef.parse('01234567'));
  assert.throws(() => publicUserRef.parse('no-valido'));

  assert.equal(friendRequestId.parse(UUID), UUID);
  assert.throws(() => friendRequestId.parse('12345678'));

  assert.deepEqual(socialPaginationQuery.parse({}), { page: 1, limit: 4 });
  assert.deepEqual(socialPaginationQuery.parse({ page: '2', limit: '20' }), {
    page: 2,
    limit: 20,
  });
  assert.throws(() => socialPaginationQuery.parse({ page: '0' }));
  assert.throws(() => socialPaginationQuery.parse({ limit: '51' }));
  assert.throws(() => socialPaginationQuery.parse({ extra: '1' }));

  assert.deepEqual(friendRequestsQuery.parse({}), {
    direction: 'received',
    status: 'pending',
    page: 1,
    limit: 4,
  });
  assert.deepEqual(
    friendRequestsQuery.parse({
      direction: 'sent',
      status: 'resolved',
      page: '3',
      limit: '10',
    }),
    { direction: 'sent', status: 'resolved', page: 3, limit: 10 },
  );
  assert.throws(() => friendRequestsQuery.parse({ direction: 'all' }));
  assert.throws(() => friendRequestsQuery.parse({ status: 'accepted' }));

  assert.deepEqual(targetUserBody.parse({ targetPublicId: '12345678' }), {
    targetPublicId: '12345678',
  });
  assert.throws(() =>
    targetUserBody.parse({ targetPublicId: UUID, role: 'admin' }),
  );
  assert.throws(() => emptySocialInput.parse({ foo: 'bar' }));
});

test('DTO safety: 5 categorías definitivas, recorte de detail y validación estricta de targetId', () => {
  const categories = [
    'harassment_discrimination_threats',
    'sexual_or_child_safety',
    'impersonation_or_privacy',
    'violence_or_offensive',
    'spam_or_other',
  ] as const;

  for (const category of categories) {
    const parsed = createSafetyReportBody.parse({
      targetType: 'user',
      targetId: '12345678',
      category,
      detail: '  Motivo descriptivo válido  ',
    });
    assert.equal(parsed.category, category);
    assert.equal(parsed.detail, 'Motivo descriptivo válido');
  }

  // Detalle solo espacios se normaliza a null.
  const blankDetail = createSafetyReportBody.parse({
    targetType: 'profile',
    targetId: UUID,
    category: 'spam_or_other',
    detail: '   ',
  });
  assert.equal(blankDetail.detail, null);

  // Categoría heredada/no aprobada rechazada.
  assert.throws(() =>
    createSafetyReportBody.parse({
      targetType: 'user',
      targetId: UUID,
      category: 'cheating',
    }),
  );

  // Caracteres de control y exceso de 500 caracteres rechazados.
  assert.throws(() =>
    createSafetyReportBody.parse({
      targetType: 'user',
      targetId: UUID,
      category: 'spam_or_other',
      detail: 'linea1\nlinea2',
    }),
  );
  assert.throws(() =>
    createSafetyReportBody.parse({
      targetType: 'user',
      targetId: UUID,
      category: 'spam_or_other',
      detail: 'a'.repeat(501),
    }),
  );

  // Torneos y evidencias exigen UUID (no aceptan PublicNumber).
  for (const targetType of [
    'tournament_name',
    'tournament_description',
    'match_evidence',
  ] as const) {
    assert.equal(
      createSafetyReportBody.parse({
        targetType,
        targetId: UUID,
        category: 'violence_or_offensive',
      }).targetId,
      UUID,
    );
    assert.throws(() =>
      createSafetyReportBody.parse({
        targetType,
        targetId: '12345678',
        category: 'violence_or_offensive',
      }),
    );
  }
});
