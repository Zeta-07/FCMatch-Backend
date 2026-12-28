import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applyAdminSuspensionBody,
  hideAdminCaseContentBody,
  liftAdminSuspensionBody,
  parseRequiredIdempotencyKey,
  resolveDurationMinutes,
  restoreAdminContentBody,
} from '../src/modules/admin/dto/admin-measures.js';
import {
  computeTournamentFieldVersion,
  computeUserAvatarVersion,
  computeUserLeagueNameVersion,
  contentVersionHash,
  MODERATED_LEAGUE_NAME,
  MODERATED_TOURNAMENT_DESCRIPTION,
  MODERATED_TOURNAMENT_NAME,
} from '../src/modules/safety/service/content-moderation.js';
import { buildBlockingReasons } from '../src/modules/admin/service/admin-measures.js';

test('Etapa 3 política: presets y duración personalizada (60..43200 min)', () => {
  assert.equal(resolveDurationMinutes('24h'), 1440);
  assert.equal(resolveDurationMinutes('3d'), 4320);
  assert.equal(resolveDurationMinutes('7d'), 10080);
  assert.equal(resolveDurationMinutes('14d'), 20160);
  assert.equal(resolveDurationMinutes('30d'), 43200);
  assert.equal(resolveDurationMinutes('custom', 90), 90);
  assert.throws(() => resolveDurationMinutes('custom', 59));
  assert.throws(() => resolveDurationMinutes('custom', 43201));
  assert.throws(() => resolveDurationMinutes('24h', 1440));

  assert.equal(
    applyAdminSuspensionBody.safeParse({
      mode: 'restricted',
      durationPreset: 'custom',
      customDurationMinutes: 60,
      reason: 'Restricción mínima de una hora.',
      confirm: true,
    }).success,
    true,
  );
  assert.equal(
    applyAdminSuspensionBody.safeParse({
      mode: 'restricted',
      durationPreset: 'custom',
      customDurationMinutes: 43200,
      reason: 'Restricción máxima de treinta días.',
      confirm: true,
    }).success,
    true,
  );
  assert.equal(
    applyAdminSuspensionBody.safeParse({
      mode: 'restricted',
      durationPreset: 'custom',
      customDurationMinutes: 59,
      reason: 'Duración menor al mínimo permitido.',
      confirm: true,
    }).success,
    false,
  );
  assert.equal(
    applyAdminSuspensionBody.safeParse({
      mode: 'restricted',
      durationPreset: 'custom',
      customDurationMinutes: 43201,
      reason: 'Duración superior al máximo permitido.',
      confirm: true,
    }).success,
    false,
  );
  assert.equal(
    applyAdminSuspensionBody.safeParse({
      mode: 'restricted',
      durationPreset: 'custom',
      reason: 'Falta duración personalizada explícita.',
      confirm: true,
    }).success,
    false,
  );
  assert.equal(
    applyAdminSuspensionBody.safeParse({
      mode: 'restricted',
      durationPreset: '24h',
      customDurationMinutes: 1440,
      reason: 'No debe enviar minutos cuando usa preset fijo.',
      confirm: true,
    }).success,
    false,
  );
  assert.equal(
    applyAdminSuspensionBody.safeParse({
      mode: 'restricted',
      durationPreset: '24h',
      reason: 'Sin confirmación explícita.',
    }).success,
    false,
  );
});

test('Etapa 3 política: validación estricta de Idempotency-Key y motivos obligatorios (10..500)', () => {
  assert.equal(
    parseRequiredIdempotencyKey('adm-susp-12345678'),
    'adm-susp-12345678',
  );
  assert.throws(() => parseRequiredIdempotencyKey(undefined));
  assert.throws(() => parseRequiredIdempotencyKey('short7'));
  assert.throws(() => parseRequiredIdempotencyKey('clave con espacios'));
  assert.throws(() => parseRequiredIdempotencyKey('a'.repeat(129)));

  assert.equal(
    liftAdminSuspensionBody.safeParse({ reason: 'Muy corto', confirm: true })
      .success,
    false,
  );
  assert.equal(
    liftAdminSuspensionBody.safeParse({
      reason: 'Se levanta tras revisión documental del caso.',
      confirm: true,
    }).success,
    true,
  );
  assert.equal(
    hideAdminCaseContentBody.safeParse({
      action: 'hide',
      contentScope: 'user_avatar',
      expectedContentVersion: 'a'.repeat(64),
      reason: 'Imagen inapropiada reportada en perfil.',
      confirm: true,
    }).success,
    true,
  );
  // username y match_evidence nunca son ámbitos aceptados
  assert.equal(
    hideAdminCaseContentBody.safeParse({
      action: 'hide',
      contentScope: 'username',
      expectedContentVersion: 'a'.repeat(64),
      reason: 'Intento fuera de alcance de username.',
      confirm: true,
    }).success,
    false,
  );
  assert.equal(
    hideAdminCaseContentBody.safeParse({
      action: 'hide',
      contentScope: 'match_evidence',
      expectedContentVersion: 'a'.repeat(64),
      reason: 'Intento fuera de alcance de evidencia.',
      confirm: true,
    }).success,
    false,
  );
  assert.equal(
    restoreAdminContentBody.safeParse({
      reason: 'Restauración aprobada por el propietario.',
      confirm: true,
    }).success,
    true,
  );
});

test('Etapa 3 política: huellas canónicas de contenido y etiquetas neutras', () => {
  const userId = '00000000-0000-4000-8000-000000000001';
  const tournamentId = '00000000-0000-4000-8000-000000000002';
  const h1 = contentVersionHash({
    v: 1,
    targetType: 'avatar',
    targetId: userId,
  });
  assert.match(h1, /^[a-f0-9]{64}$/);

  const av1 = computeUserAvatarVersion(userId, 'avatars/abc.webp');
  const av2 = computeUserAvatarVersion(userId, 'avatars/def.webp');
  assert.notEqual(av1, av2);
  assert.notEqual(av1, computeUserAvatarVersion(userId, null));

  const lg1 = computeUserLeagueNameVersion(userId, 'Liga Sur');
  const lg2 = computeUserLeagueNameVersion(userId, 'Liga Norte');
  assert.notEqual(lg1, lg2);

  const tn = computeTournamentFieldVersion(
    'tournament_name',
    tournamentId,
    'Copa Arena',
  );
  const td = computeTournamentFieldVersion(
    'tournament_description',
    tournamentId,
    'Copa Arena',
  );
  assert.notEqual(tn, td);

  assert.equal(MODERATED_LEAGUE_NAME, 'Liga oculta por moderación');
  assert.equal(MODERATED_TOURNAMENT_NAME, 'Nombre oculto por moderación');
  assert.equal(
    MODERATED_TOURNAMENT_DESCRIPTION,
    'Descripción oculta por moderación',
  );
});

test('Etapa 3 política: buildBlockingReasons exige ausencia total en los 6 ejes deportivos', () => {
  const clean = {
    activeParticipatingTournamentsCount: 0,
    activeOrganizedTournamentsCount: 0,
    activeCollaboratorTournamentsCount: 0,
    activeDelegatedDisputesCount: 0,
    openMatchesCount: 0,
    reportedMatchesCount: 0,
    openDisputesCount: 0,
    sampleCommitments: [],
  };
  assert.deepEqual(buildBlockingReasons(clean), []);

  const axes: Array<keyof typeof clean> = [
    'activeParticipatingTournamentsCount',
    'activeOrganizedTournamentsCount',
    'activeCollaboratorTournamentsCount',
    'activeDelegatedDisputesCount',
    'openMatchesCount',
    'openDisputesCount',
  ];
  for (const axis of axes) {
    const reasons = buildBlockingReasons({ ...clean, [axis]: 1 });
    assert.equal(reasons.length, 1, `El eje ${axis} debe bloquear full_block`);
  }
});
