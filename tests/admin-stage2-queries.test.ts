import test from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import {
  decodeAdminCursor,
  encodeAdminCursor,
  formatCaseRef,
  listAdminAuditQuery,
  listAdminCasesQuery,
  listAdminNotificationsQuery,
  listAdminTournamentMatchesQuery,
  listAdminUsersQuery,
  opaqueReporterRef,
  parseCaseNumberQuery,
  parseIfMatchVersion,
  validateTournamentMatchPhaseRound,
} from '../src/modules/admin/dto/admin-queries.js';
import { ApiError } from '../src/shared/errors/api-error.js';

const TEST_SECRET = 'a'.repeat(64);

test('admin-queries: rechaza mezcla de page y cursor (D6)', () => {
  const res = listAdminCasesQuery.safeParse({ page: '1', cursor: 'abc.def' });
  assert.equal(res.success, false);
});

test('admin-queries: respeta límites de página, tamaño y rango máximo 366 días', () => {
  assert.equal(listAdminCasesQuery.safeParse({ page: '501' }).success, false);
  assert.equal(listAdminCasesQuery.safeParse({ limit: '51' }).success, false);
  assert.equal(
    listAdminCasesQuery.safeParse({ page: '500', limit: '50' }).success,
    true,
  );

  const okRange = listAdminAuditQuery.safeParse({
    from: '2026-01-01T00:00:00Z',
    to: '2026-12-31T00:00:00Z',
  });
  assert.equal(okRange.success, true);

  const tooWide = listAdminAuditQuery.safeParse({
    from: '2025-01-01T00:00:00Z',
    to: '2026-12-31T00:00:00Z',
  });
  assert.equal(tooWide.success, false);

  const inverted = listAdminAuditQuery.safeParse({
    from: '2026-06-01T00:00:00Z',
    to: '2026-06-01T00:00:00Z',
  });
  assert.equal(inverted.success, false);
});

test('admin-queries: rechaza parámetros desconocidos y búsquedas de usuario menores a 2 caracteres', () => {
  assert.equal(
    listAdminCasesQuery.safeParse({ unknownParam: '1' }).success,
    false,
  );
  assert.equal(listAdminUsersQuery.safeParse({ q: 'a' }).success, false);
  assert.equal(listAdminUsersQuery.safeParse({ q: 'ab' }).success, true);
});

test('admin-queries: referencia de expediente D-XXXX y parseo If-Match', () => {
  assert.equal(formatCaseRef(1042), 'D-1042');
  assert.equal(parseCaseNumberQuery('D-1042'), 1042);
  assert.equal(parseCaseNumberQuery('d-1001'), 1001);
  assert.equal(parseCaseNumberQuery('1042'), 1042);
  assert.equal(parseCaseNumberQuery('texto-invalido'), null);

  assert.equal(parseIfMatchVersion('"3"'), 3);
  assert.equal(parseIfMatchVersion('W/"4"'), 4);
  assert.equal(parseIfMatchVersion('v5'), 5);
  assert.throws(() => parseIfMatchVersion('invalido'), ApiError);
});

test('admin-queries: referencia opaca determinista del denunciante sin revelar UUID (D3)', () => {
  const uid = '11111111-2222-3333-4444-555555555555';
  const ref1 = opaqueReporterRef(TEST_SECRET, uid);
  const ref2 = opaqueReporterRef(TEST_SECRET, uid.toUpperCase());
  const other = opaqueReporterRef(
    TEST_SECRET,
    '99999999-2222-3333-4444-555555555555',
  );
  assert.match(ref1, /^REP-[A-F0-9]{12}$/);
  assert.equal(ref1, ref2);
  assert.notEqual(ref1, other);
  assert.equal(ref1.includes('1111'), false);
});

test('admin-queries: cursor HMAC ligado a dominio y filtros rechaza alteración o cambio de filtro', () => {
  const keySchema = z.strictObject({ seq: z.number().int().min(1) });
  const scopeA = { adminId: 'a1', filter: 'unread' };
  const scopeB = { adminId: 'a1', filter: 'all' };

  const token = encodeAdminCursor(
    TEST_SECRET,
    'admin_notifications:v1',
    scopeA,
    { seq: 42 },
  );
  const decoded = decodeAdminCursor(
    TEST_SECRET,
    'admin_notifications:v1',
    token,
    scopeA,
    keySchema,
  );
  assert.deepEqual(decoded, { seq: 42 });

  // Cambiar de filtro invalida el cursor
  assert.throws(
    () =>
      decodeAdminCursor(
        TEST_SECRET,
        'admin_notifications:v1',
        token,
        scopeB,
        keySchema,
      ),
    ApiError,
  );

  // Manipular firma invalida el cursor
  const tampered = `${token.slice(0, -2)}AA`;
  assert.throws(
    () =>
      decodeAdminCursor(
        TEST_SECRET,
        'admin_notifications:v1',
        tampered,
        scopeA,
        keySchema,
      ),
    ApiError,
  );
});

test('admin-queries: filtros de partidos por fase/jornada, auditoría por acción/recurso y avisos por tipo', () => {
  const mOk = listAdminTournamentMatchesQuery.safeParse({
    status: 'disputed',
    phase: 'knockout',
    round: '2',
  });
  assert.equal(mOk.success, true);
  assert.equal(
    listAdminTournamentMatchesQuery.safeParse({ phase: 'invalid' }).success,
    false,
  );
  assert.equal(
    listAdminTournamentMatchesQuery.safeParse({ round: '20' }).success,
    false,
  );
  assert.equal(
    listAdminTournamentMatchesQuery.safeParse({ round: '19' }).success,
    true,
  );

  // AUD2-04: validación deportiva estricta de fase y jornada/ronda
  assert.throws(
    () => validateTournamentMatchPhaseRound('league', 'all', 1),
    ApiError,
  );
  assert.throws(
    () => validateTournamentMatchPhaseRound('groups', 'all', 1),
    ApiError,
  );
  assert.doesNotThrow(() =>
    validateTournamentMatchPhaseRound('league', 'regular', 19),
  );
  assert.throws(
    () => validateTournamentMatchPhaseRound('league', 'knockout', 4),
    ApiError,
  );
  assert.doesNotThrow(() =>
    validateTournamentMatchPhaseRound('league', 'knockout', 3),
  );
  assert.doesNotThrow(() =>
    validateTournamentMatchPhaseRound('groups', 'regular', 3),
  );
  assert.throws(
    () => validateTournamentMatchPhaseRound('groups', 'regular', 4),
    ApiError,
  );
  assert.doesNotThrow(() =>
    validateTournamentMatchPhaseRound('groups', 'knockout', 4),
  );
  assert.throws(
    () => validateTournamentMatchPhaseRound('groups', 'knockout', 5),
    ApiError,
  );
  assert.doesNotThrow(() =>
    validateTournamentMatchPhaseRound('knockout', 'all', 6),
  );
  assert.throws(
    () => validateTournamentMatchPhaseRound('knockout', 'all', 7),
    ApiError,
  );
  assert.throws(
    () => validateTournamentMatchPhaseRound('knockout', 'regular', 1),
    ApiError,
  );

  assert.equal(
    listAdminAuditQuery.safeParse({
      action: 'safety_case_closed',
      resourceType: 'safety_case',
    }).success,
    true,
  );
  assert.equal(
    listAdminNotificationsQuery.safeParse({
      filter: 'unread',
      type: 'safety_report_received',
    }).success,
    true,
  );
});
