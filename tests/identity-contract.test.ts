import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import process from 'node:process';
import request from 'supertest';
import type { Pool } from 'pg';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/shared/config/env.js';
import type {
  LoginUserData,
  RegisterUserData,
  ResetUserPasswordData,
} from '../src/shared/api/types.gen.js';

interface Schema {
  $ref?: string;
  type?: string | string[];
  properties?: Record<string, Schema>;
  additionalProperties?: boolean;
  items?: Schema;
  anyOf?: Schema[];
  oneOf?: Schema[];
  required?: string[];
  minProperties?: number;
  maximum?: number;
  maxItems?: number;
  writeOnly?: boolean;
  readOnly?: boolean;
  pattern?: string;
  minLength?: number;
  maxLength?: number;
  enum?: string[];
  'x-max-file-size-bytes'?: number;
}

interface Operation {
  operationId: string;
  tags?: string[];
  'x-implementation-status': 'planned' | 'implemented';
  security?: Record<string, string[]>[];
  parameters?: { $ref?: string; name?: string; schema?: Schema }[];
  requestBody?: {
    $ref?: string;
    content?: Record<string, { schema: Schema }>;
  };
  responses: Record<string, { $ref?: string; description?: string }>;
}

interface Contract {
  tags?: { name: string; description?: string }[];
  paths: Record<string, Record<string, Operation>>;
  security: Record<string, string[]>[];
  components: {
    schemas: Record<string, Schema>;
    securitySchemes: Record<
      string,
      { type: string; in?: string; name?: string }
    >;
    responses: Record<string, { headers?: Record<string, { $ref?: string }> }>;
  };
}

const root = fileURLToPath(new URL('../', import.meta.url));
let temporary: string | undefined;
let contract: Contract;

before(async () => {
  temporary = await mkdtemp(join(tmpdir(), 'fcmatch-contract-'));
  const output = join(temporary, 'identity.json');
  // Reutiliza el parser instalado por Redocly, sin añadir otro parser como dependencia.
  const result = spawnSync(
    process.execPath,
    [
      join(root, 'node_modules/@redocly/cli/bin/cli.js'),
      'bundle',
      'docs/openapi.yaml',
      '--output',
      output,
      '--ext',
      'json',
    ],
    { cwd: root, encoding: 'utf8' },
  );
  assert.equal(result.status, 0, result.stderr);
  contract = JSON.parse(await readFile(output, 'utf8')) as Contract;
});

after(async () => {
  if (temporary) await rm(temporary, { recursive: true, force: true });
});

function schema(name: string): Schema {
  const value = contract.components.schemas[name];
  assert.ok(value, `Falta esquema ${name}`);
  return value;
}

function operation(path: string, method: string): Operation {
  const value = contract.paths[path]?.[method];
  assert.ok(value, `Falta ${method} ${path}`);
  return value;
}

function operationEntries(path: Record<string, Operation>) {
  // Path Items may also contain shared parameters; those are not HTTP operations.
  const verbs = [
    'get',
    'put',
    'post',
    'delete',
    'options',
    'head',
    'patch',
    'trace',
  ];
  return Object.entries(path).filter(([method]) => verbs.includes(method));
}

function fields(value: Schema, seen = new Set<string>()): string[] {
  if (value.$ref) {
    if (seen.has(value.$ref)) return [];
    seen.add(value.$ref);
    return fields(schema(value.$ref.split('/').at(-1)!), seen);
  }
  return [
    ...Object.keys(value.properties ?? {}),
    ...Object.values(value.properties ?? {}).flatMap((item) =>
      fields(item, seen),
    ),
    ...(value.items ? fields(value.items, seen) : []),
    ...(value.anyOf ?? []).flatMap((item) => fields(item, seen)),
    ...(value.oneOf ?? []).flatMap((item) => fields(item, seen)),
  ];
}

test('contrato API: conserva identidad/notificaciones/torneos y declara Fase 3 planificada', () => {
  const ids = Object.values(contract.paths).flatMap((path) =>
    operationEntries(path).map(([, item]) => item.operationId),
  );
  assert.deepEqual(
    ids.sort(),
    [
      'getHealth',
      'getBrowserCsrf',
      'registerUser',
      'verifyUserEmail',
      'resendEmailVerification',
      'loginUser',
      'refreshBrowserSession',
      'logoutBrowserSession',
      'logoutAllUserSessions',
      'requestPasswordReset',
      'resetUserPassword',
      'changeUserPassword',
      'getMyProfile',
      'getMyTournamentRemoval',
      'updateMyProfile',
      'requestMyEmailChange',
      'confirmMyEmailChange',
      'replaceMyAvatar',
      'deleteMyAvatar',
      'searchUsers',
      'getPublicProfile',
      'listMyNotifications',
      'getMyUnreadNotificationCount',
      'markMyNotificationRead',
      'markAllMyNotificationsRead',
      'deleteMyReadNotifications',
      'listMyTournaments',
      'createTournament',
      'previewTournamentJoin',
      'spectateTournament',
      'getTournament',
      'updateTournament',
      'listTournamentMembers',
      'joinTournament',
      'setTournamentCollaborator',
      'removeTournamentMember',
      'transferTournament',
      'cancelTournament',
      'startTournament',
      'getTournamentBracket',
      'listTournamentMatches',
      'setTournamentSeeding',
      'spectateTournamentBracket',
      'spectateTournamentMatches',
      'getTournamentStandings',
      'spectateTournamentStandings',
      'getTournamentSchedule',
      'spectateTournamentSchedule',
      'getTournamentGroups',
      'getTournamentMemberRemoval',
      'getTournamentRemovalNotice',
      'spectateTournamentGroups',
      'drawTournamentGroups',
      'setTournamentGroups',
      'validateTournamentGroupSeeding',
      'getMatch',
      'reportMatch',
      'updateMatchReport',
      'confirmMatch',
      'disputeMatch',
      'resolveMatchDispute',
      'setMatchResult',
      'delegateMatchDispute',
      'getMatchEvidence',
      'getMatchAudit',
      'listMyFriends',
      'removeFriend',
      'listMyFriendRequests',
      'sendFriendRequest',
      'getMyFriendRequest',
      'acceptFriendRequest',
      'rejectFriendRequest',
      'cancelFriendRequest',
      'listMyBlockedUsers',
      'blockUser',
      'unblockUser',
      'listMyTournamentInvitations',
      'getMyTournamentInvitation',
      'acceptTournamentInvitation',
      'rejectTournamentInvitation',
      'listTournamentInvitations',
      'sendTournamentInvitation',
      'listTournamentEligibleFriends',
      'revokeTournamentInvitation',
      'createSafetyReport',
      'getAdminBrowserCsrf',
      'loginAdmin',
      'verifyAdminTotp',
      'verifyAdminRecoveryCode',
      'refreshAdminSession',
      'getAdminSession',
      'reauthenticateAdmin',
      'changeAdminPassword',
      'startAdminTotpSetup',
      'confirmAdminTotpSetup',
      'cancelAdminTotpSetup',
      'regenerateAdminRecoveryCodes',
      'logoutAdminSession',
      'logoutAllAdminSessions',
      'getAdminDashboard',
      'getAdminSystemStatus',
      'listAdminSafetyCases',
      'getAdminSafetyCase',
      'listAdminSafetyCaseHistory',
      'startAdminSafetyCaseReview',
      'closeAdminSafetyCase',
      'reopenAdminSafetyCase',
      'listAdminUsers',
      'getAdminUser',
      'listAdminUserReports',
      'listAdminUserTournaments',
      'listAdminTournaments',
      'getAdminTournament',
      'listAdminTournamentMembers',
      'listAdminTournamentMatches',
      'listAdminTournamentReports',
      'listAdminMatches',
      'getAdminMatch',
      'listAdminAuditEvents',
      'getAdminAuditEvent',
      'listAdminNotifications',
      'getAdminNotificationsUnreadCount',
      'markAdminNotificationRead',
      'markAllAdminNotificationsRead',
      'getAdminUserSuspensionImpact',
      'applyAdminUserSuspension',
      'liftAdminUserSuspension',
      'listAdminUserMeasures',
      'listAdminSafetyCaseMeasures',
      'hideAdminCaseContent',
      'restoreAdminContentAction',
      'listAdminCaseEvidences',
      'grantAdminRetainedEvidenceAccess',
    ].sort(),
  );
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(
    operation('/health', 'get')['x-implementation-status'],
    'implemented',
  );
  for (const [path, methods] of Object.entries(contract.paths)) {
    for (const [method, item] of operationEntries(methods)) {
      const implemented =
        path === '/health' ||
        path === '/auth/csrf' ||
        [
          '/auth/register',
          '/auth/verify-email',
          '/auth/resend-verification',
          '/auth/login',
          '/auth/refresh',
          '/auth/logout',
          '/auth/logout-all',
          '/auth/forgot-password',
          '/auth/reset-password',
          '/auth/change-password',
          '/users/me',
          '/users/me/email-change',
          '/users/me/email-change/confirm',
          '/users/me/avatar',
          '/users',
          '/users/{publicId}',
          '/notifications',
          '/notifications/unread-count',
          '/notifications/{id}/read',
          '/notifications/read-all',
          '/notifications/read',
        ].includes(path) ||
        path.startsWith('/tournaments') ||
        path.startsWith('/matches') ||
        path.startsWith('/friends') ||
        path.startsWith('/blocks') ||
        path.startsWith('/invitations') ||
        path === '/reports' ||
        path.startsWith('/admin/');
      assert.equal(
        item['x-implementation-status'],
        implemented ? 'implemented' : 'planned',
        `${method} ${path}`,
      );
    }
  }
});

test('contrato identidad: separa perfiles públicos, datos propios y secretos', () => {
  const forbidden = [
    'email',
    'password',
    'passwordHash',
    'refreshToken',
    'avatarKey',
    'role',
    'sessionId',
  ];
  for (const name of ['PublicProfile', 'UsersPage']) {
    const actual = fields(schema(name));
    for (const field of forbidden)
      assert.ok(!actual.includes(field), `${name} expone ${field}`);
  }
  assert.ok(fields(schema('OwnProfile')).includes('email'));
  assert.equal(schema('PublicProfile').additionalProperties, false);
  assert.equal(schema('OwnProfile').additionalProperties, false);
  assert.equal(
    schema('PublicProfile').properties?.['statistics']?.type,
    'null',
  );
  assert.equal(schema('PublicProfile').properties?.['history']?.maxItems, 0);
  assert.equal(schema('BrowserSession').additionalProperties, false);
  assert.ok(!fields(schema('BrowserSession')).includes('refreshToken'));
  assert.deepEqual(schema('AcceptedRequest').required, ['message']);
  assert.deepEqual(Object.keys(schema('AcceptedRequest').properties ?? {}), [
    'message',
  ]);
});

test('contrato identidad: tipos de petición generados conservan campos writeOnly', () => {
  const registration: RegisterUserData['body'] = {
    email: 'pruebas@fcmatch.test',
    username: 'jugador_prueba',
    password: 'Frase sintética de prueba',
  };
  const login: LoginUserData['body'] = {
    email: registration.email,
    password: registration.password,
  };
  const reset: ResetUserPasswordData['body'] = {
    token: 'a'.repeat(43),
    newPassword: registration.password,
  };
  assert.equal(login.password, registration.password);
  assert.equal(reset.token.length, 43);
});

test('contrato Fase 7: grupos y siembra públicos no filtran identidad privada ni membresías', () => {
  for (const name of ['GroupStageView', 'GroupSeeding']) {
    const actual = fields(schema(name));
    for (const forbidden of [
      'email',
      'password',
      'passwordHash',
      'refreshToken',
      'sessionId',
      'memberIds',
      'evidence',
      'report',
      'dispute',
      'reason',
    ]) {
      assert.ok(!actual.includes(forbidden), `${name} expone ${forbidden}`);
    }
  }
});

test('contrato identidad: CSRF en mutaciones y refresh solo mediante cookies separadas', () => {
  for (const [pathName, path] of Object.entries(contract.paths)) {
    const isAdmin = pathName.startsWith('/admin/');
    for (const [method, item] of operationEntries(path)) {
      if (method === 'get') continue;
      assert.ok(
        item.security?.length,
        `${item.operationId} sin seguridad explícita`,
      );
      for (const alternative of item.security!) {
        assert.ok(
          (isAdmin ? 'AdminCsrf' : 'BrowserCsrf') in alternative,
          `${item.operationId} sin CSRF del contexto correspondiente`,
        );
        assert.ok(
          !((isAdmin ? 'BrowserCsrf' : 'AdminCsrf') in alternative),
          `${item.operationId} mezcla contextos CSRF`,
        );
      }
      assert.ok(
        item.parameters?.some((p) =>
          p.$ref?.endsWith(isAdmin ? '/AdminOrigin' : '/BrowserOrigin'),
        ),
        `${item.operationId} sin origen del contexto correspondiente`,
      );
    }
  }
  const adminRefresh = operation('/admin/auth/refresh', 'post');
  assert.equal(adminRefresh.requestBody, undefined);
  assert.deepEqual(adminRefresh.security, [
    { AdminRefreshCookie: [], AdminCsrf: [] },
  ]);
  const adminSchemes = contract.components.securitySchemes;
  assert.equal(adminSchemes['AdminRefreshCookie']?.in, 'cookie');
  assert.equal(adminSchemes['AdminChallengeCookie']?.in, 'cookie');
  assert.notEqual(
    adminSchemes['AdminRefreshCookie']?.name,
    adminSchemes['WebRefreshCookie']?.name,
  );
  assert.equal(schema('AdminBrowserSession').additionalProperties, false);
  assert.ok(!fields(schema('AdminBrowserSession')).includes('refreshToken'));
  const refresh = operation('/auth/refresh', 'post');
  assert.equal(refresh.requestBody, undefined);
  assert.deepEqual(refresh.security, [
    { WebRefreshCookie: [], BrowserCsrf: [] },
    { MobileBrowserRefreshCookie: [], BrowserCsrf: [] },
  ]);
  const schemes = contract.components.securitySchemes;
  assert.equal(schemes['WebRefreshCookie']?.in, 'cookie');
  assert.equal(schemes['MobileBrowserRefreshCookie']?.in, 'cookie');
  assert.notEqual(
    schemes['WebRefreshCookie']?.name,
    schemes['MobileBrowserRefreshCookie']?.name,
  );
  assert.deepEqual(operation('/users/{publicId}', 'get').security, []);
  assert.deepEqual(contract.security, [{ AccessToken: [] }]);
});

test('contrato identidad: rechaza asignación masiva y documenta límites de carga y paginación', () => {
  const update = schema('UpdateProfileRequest');
  assert.equal(update.additionalProperties, false);
  assert.equal(update.minProperties, 1);
  assert.deepEqual(Object.keys(update.properties ?? {}).sort(), [
    'leagueName',
    'username',
  ]);
  for (const name of ['NewPassword', 'CurrentPassword', 'ActionToken']) {
    assert.equal(schema(name).writeOnly, true);
  }
  const avatar = operation('/users/me/avatar', 'put');
  const upload = avatar.requestBody?.content?.['multipart/form-data']?.schema;
  assert.ok(upload);
  assert.equal(upload?.additionalProperties, false);
  assert.deepEqual(upload?.required, ['file']);
  assert.equal(
    upload.properties?.['file']?.['x-max-file-size-bytes'],
    5_242_880,
  );
  for (const code of ['401', '403', '413', '415', '422', '429', '503']) {
    assert.ok(avatar.responses[code]);
  }
  const search = operation('/users', 'get');
  for (const name of ['query', 'search', 'publicNumber', 'cursor'])
    assert.ok(search.parameters?.some((p) => p.name === name));
  const unified = search.parameters?.find((p) => p.name === 'query')?.schema;
  assert.equal(unified?.minLength, 2);
  assert.equal(unified?.maxLength, 30);
  assert.equal(
    search.parameters?.find((p) => p.name === 'limit')?.schema?.maximum,
    50,
  );
  for (const response of Object.values(contract.components.responses)) {
    assert.ok(
      response.headers?.['Cache-Control'],
      'Respuesta de identidad sin no-store',
    );
  }
});

test('contrato ID numérico: representación opt-in sin alterar el perfil UUID anterior', () => {
  const legacy = schema('PublicProfile');
  const numeric = schema('NumericPublicProfile');
  assert.equal(legacy.properties?.['publicNumber'], undefined);
  assert.equal(legacy.additionalProperties, false);
  assert.equal(numeric.additionalProperties, false);
  assert.equal(numeric.properties?.['email'], undefined);
  assert.equal(numeric.properties?.['id'], undefined);
  assert.equal(numeric.properties?.['publicNumber']?.readOnly, true);
  assert.equal(numeric.properties?.['publicId']?.readOnly, true);
  const number = schema('PublicNumber');
  assert.equal(number.type, 'string');
  assert.equal(number.minLength, 8);
  assert.equal(number.maxLength, 8);
  assert.equal(number.pattern, '^[1-9][0-9]{7}$');
  for (const name of ['UpdateProfileRequest', 'RegisterRequest']) {
    assert.equal(schema(name).properties?.['publicNumber'], undefined);
    assert.equal(schema(name).additionalProperties, false);
  }
});

test('contrato Fase 3: categorías exactas de denuncia, privacidad de bloqueos y avisos de aceptación', () => {
  assert.deepEqual(schema('SafetyReportCategory').enum, [
    'harassment_discrimination_threats',
    'sexual_or_child_safety',
    'impersonation_or_privacy',
    'violence_or_offensive',
    'spam_or_other',
  ]);
  const blocked = schema('BlockedUserItem');
  assert.equal(blocked.additionalProperties, false);
  assert.ok(!fields(blocked).includes('avatar'));
  assert.ok(!fields(blocked).includes('email'));
  const notificationTypes = schema('Notification').properties?.['type']?.enum;
  assert.ok(notificationTypes?.includes('friend_request_accepted'));
  assert.ok(notificationTypes?.includes('tournament_invitation_accepted'));
  assert.ok(schema('PublicProfile').properties?.['relationship']);
  assert.ok(schema('NumericPublicProfile').properties?.['relationship']);
  assert.ok(schema('TournamentMember').properties?.['avatarSuppressed']);
  assert.ok(operation('/users/{publicId}', 'get').responses['403']);
});

test('contrato Etapa 2 AdminWeb: privacidad sin correos ni identidad del denunciante', () => {
  const adminPrivacySchemas = [
    'AdminUserListItem',
    'AdminUserDetail',
    'AdminSafetyCaseSummary',
    'AdminSafetyCaseDetail',
    'AdminAuditEventItem',
  ];
  for (const name of adminPrivacySchemas) {
    const actual = fields(schema(name));
    for (const forbidden of [
      'email',
      'password',
      'passwordHash',
      'reporterUserId',
      'reporterUsername',
      'reporterEmail',
    ]) {
      assert.ok(!actual.includes(forbidden), `${name} expone ${forbidden}`);
    }
  }
  assert.ok(fields(schema('AdminSafetyCaseDetail')).includes('reporterRef'));
});

test('contrato Etapa 3 AdminWeb: Idempotency-Key obligatoria en mutaciones sensibles y avisos neutros', () => {
  const sensitiveMutations = [
    ['/admin/users/{id}/suspensions', 'post'],
    ['/admin/users/{id}/suspensions/{measureId}/lift', 'post'],
    ['/admin/reports/{id}/content-actions', 'post'],
    ['/admin/content-actions/{measureId}/restore', 'post'],
  ] as const;
  for (const [pathName, method] of sensitiveMutations) {
    const op = operation(pathName, method);
    assert.ok(
      op.parameters?.some((p) => p.$ref?.endsWith('/AdminIdempotencyKey')),
      `${op.operationId} debe exigir cabecera Idempotency-Key`,
    );
  }
  const restrictionFields = fields(schema('AccountRestrictionNotice'));
  for (const forbidden of [
    'caseRef',
    'reason',
    'reporterRef',
    'measureRef',
    'email',
  ]) {
    assert.ok(
      !restrictionFields.includes(forbidden),
      `AccountRestrictionNotice no debe exponer ${forbidden}`,
    );
  }
  const notificationTypes = schema('Notification').properties?.['type']?.enum;
  for (const type of [
    'account_restricted',
    'account_restriction_lifted',
    'content_moderated',
  ]) {
    assert.ok(notificationTypes?.includes(type), `Falta tipo ${type}`);
  }
});

test('contrato Etapa 4 AdminWeb: evidencia retenida sin referencias privadas y acceso auditado sin cuerpo', () => {
  const itemFields = fields(schema('AdminRetainedEvidenceItem'));
  for (const forbidden of [
    'objectKey',
    'sourceKey',
    'bucket',
    'etag',
    'url',
    'email',
    'reporterRef',
    'reporterUserId',
    'sourceId',
    'storageKey',
  ]) {
    assert.ok(
      !itemFields.includes(forbidden),
      `AdminRetainedEvidenceItem expone ${forbidden}`,
    );
  }
  assert.ok(
    fields(schema('AdminCaseRetainedEvidenceSummary')).includes('canView'),
  );
  const access = operation(
    '/admin/reports/{id}/evidences/{evidenceId}/access',
    'post',
  );
  assert.equal(access.requestBody, undefined);
  assert.ok(access.responses['200']);
  assert.ok(access.responses['403']);
  assert.ok(access.responses['409']);
  assert.ok(access.responses['415']);
  assert.ok(access.responses['503']);
  assert.ok(
    !(access.parameters ?? []).some((p) =>
      p.$ref?.endsWith('/AdminIdempotencyKey'),
    ),
  );
  assert.ok(!fields(schema('AdminEvidenceAccessResponse')).includes('key'));
  assert.ok(
    fields(schema('AdminEvidenceAccessResponse')).includes('ttlSeconds'),
  );
  assert.equal(
    (schema('AdminEvidenceAccessResponse').required ?? []).includes(
      'ttlSeconds',
    ),
    false,
  );
  assert.ok(
    (contract.tags ?? []).some(
      (t) => t.name === 'Administración — Evidencia retenida',
    ),
    'Tag Administración — Evidencia retenida debe estar declarado en raíz',
  );
  assert.deepEqual(access.tags, ['Administración — Evidencia retenida']);
  const conflict409 = access.responses['409'] as {
    description?: string;
    content?: {
      'application/json'?: { examples?: Record<string, unknown> };
    };
  };
  assert.match(conflict409.description ?? '', /FEATURE_NOT_ENABLED/);
  assert.match(conflict409.description ?? '', /EVIDENCE_UNAVAILABLE/);
  const list = operation('/admin/reports/{id}/evidences', 'get');
  assert.deepEqual(list.tags, ['Administración — Evidencia retenida']);
  assert.ok(list.responses['200']);
  assert.ok(
    (list.parameters ?? []).some((p) => p.name === 'state'),
    'Falta filtro de estado efectivo',
  );
});

test('contrato identidad: declarar operaciones planned no las implementa ni modifica health', async () => {
  const database = {
    query: async () => ({ rows: [{ '?column?': 1 }] }),
  } as unknown as Pick<Pool, 'query'>;
  const makeApp = () =>
    createApp(
      loadConfig({
        NODE_ENV: 'test',
        CORS_ORIGINS: 'http://localhost:8100',
        DATABASE_URL: 'postgresql://localhost:1/unused_contract_database',
        SMTP_HOST: 'localhost',
        SMTP_FROM: 'contrato@fcmatch.test',
      }),
      database,
    );
  let app = makeApp();
  await request(app).get('/api/v1/health').expect(200);
  let count = 0;
  for (const [path, methods] of Object.entries(contract.paths)) {
    for (const [method, item] of operationEntries(methods)) {
      if (path === '/health') continue;
      if (++count % 80 === 0) app = makeApp();
      const url = `/api/v1${path.replace('{publicId}', '00000000-0000-4000-8000-000000000001')}`;
      const client = request(app);
      const response =
        method === 'get'
          ? await client.get(url)
          : method === 'post'
            ? await client.post(url)
            : method === 'patch'
              ? await client.patch(url)
              : method === 'put'
                ? await client.put(url)
                : await client.delete(url);
      assert.equal(response.status, 404, item.operationId);
      assert.equal(response.body.error.code, 'NOT_FOUND');
    }
  }
});
