import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

interface Schema {
  $ref?: string;
  type?: string | string[];
  enum?: (string | number | null)[];
  const?: string | number | boolean;
  description?: string;
  oneOf?: Schema[];
  format?: string;
  minimum?: number;
  maximum?: number;
  minItems?: number;
  minLength?: number;
  maxLength?: number;
  maxItems?: number;
  additionalProperties?: boolean;
  required?: string[];
  properties?: Record<string, Schema>;
  items?: Schema;
  'x-max-file-size-bytes'?: number;
}
interface Operation {
  deprecated?: boolean;
  operationId: string;
  security?: Record<string, string[]>[];
  'x-implementation-status': string;
  responses: Record<string, unknown>;
  parameters?: { $ref?: string; in?: string; name?: string; schema?: Schema }[];
  requestBody?: {
    required?: boolean;
    content: Record<string, { schema: Schema }>;
  };
}
interface Contract {
  paths: Record<string, Record<string, Operation>>;
  components: {
    schemas: Record<string, Schema>;
    parameters: Record<
      string,
      { in: string; required?: boolean; schema: Schema }
    >;
  };
}
let contract: Contract;
let temporary: string;
test('contrato A4: aprobación legada obsoleta y estados históricos compatibles', () => {
  const op = contract.paths['/tournaments/{id}/groups/validate-seeding']!.post!;
  assert.equal(op.deprecated, true);
  const schema = contract.components.schemas.GroupStageView!;
  assert.ok(schema.properties!.status!.enum!.includes('awaiting_validation'));
  assert.ok(schema.required!.includes('validatedAt'));
  assert.match(schema.description!, /automáticamente/u);
});
test('contrato A3: publicación opcional compatible y conflicto de bloqueo tipado', () => {
  const schemas = contract.components.schemas;
  const input = schemas.TournamentConfigurationRequest!;
  assert.deepEqual(input.properties!.publication!.enum, ['draft', 'open']);
  assert.ok(!input.required?.includes('publication'));
  assert.deepEqual(
    schemas.CompetitionConflictError!.properties!.error!.properties!.code!.enum,
    ['MATCH_BLOCKED', 'MATCH_STATE_CONFLICT'],
  );
  const mutation = contract.paths['/matches/{id}/confirm']!.post!;
  assert.ok(mutation.responses['409']);
});
test('contrato A2: explicación condicional y tipos de baja diferenciados', () => {
  const schemas = contract.components.schemas;
  const removal = schemas.TournamentRemovalRequest!;
  assert.deepEqual(removal.required, ['reason', 'confirm']);
  assert.equal(removal.properties!.explanation!.minLength, 1);
  assert.equal(removal.properties!.explanation!.maxLength, 500);
  assert.equal(removal.oneOf![0]!.properties!.reason!.const, 'expelled');
  assert.deepEqual(removal.oneOf![0]!.required, ['reason', 'explanation']);
  const types = schemas.Notification!.properties!.type!.enum!;
  for (const type of [
    'participation_ended',
    'participation_expelled',
    'participation_withdrawn',
    'participation_disqualified',
  ])
    assert.ok(types.includes(type));
  const detail = schemas.TournamentRemovalDetail!;
  assert.deepEqual(detail.required, [
    'memberId',
    'reason',
    'explanation',
    'createdAt',
  ]);
  assert.deepEqual(detail.properties!.reason!.enum, [
    'withdrawn',
    'expelled',
    'disqualified',
  ]);
});

test('contrato membresías: participación persistida independiente de permisos y partidos', () => {
  const member = contract.components.schemas.TournamentMember!;
  assert.ok(member.required!.includes('participationStatus'));
  assert.deepEqual(member.properties!.participationStatus!.enum, [
    'none',
    'unknown',
    'active',
    'withdrawn',
    'expelled',
    'disqualified',
  ]);
  assert.deepEqual(member.properties!.status!.enum, [
    'active',
    'withdrawn',
    'expelled',
    'disqualified',
  ]);
  assert.ok(member.required!.includes('isCollaborator'));
  const mutation =
    contract.paths['/tournaments/{id}/members/{memberId}/collaborator']!.put!;
  assert.ok(mutation.responses['409']);
  assert.ok(mutation.security!.some((security) => 'BrowserCsrf' in security));
});
before(async () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  temporary = await mkdtemp(join(tmpdir(), 'fcmatch-phase5-contract-'));
  const output = join(temporary, 'contract.json');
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

test('contrato Fase 5: catálogo competitivo acotado y protecciones CSRF', () => {
  const expected = [
    ['get', '/tournaments/{id}/bracket'],
    ['get', '/tournaments/{id}/matches'],
    ['put', '/tournaments/{id}/seeding'],
    ['get', '/tournaments/spectate/{code}/bracket'],
    ['get', '/tournaments/spectate/{code}/matches'],
    ['get', '/matches/{id}'],
    ['post', '/matches/{id}/report'],
    ['patch', '/matches/{id}/report'],
    ['post', '/matches/{id}/confirm'],
    ['post', '/matches/{id}/dispute'],
    ['post', '/matches/{id}/resolve'],
    ['put', '/matches/{id}/result'],
    ['post', '/matches/{id}/delegation'],
    ['get', '/matches/{id}/evidence'],
    ['get', '/matches/{id}/audit'],
  ];
  for (const [method, path] of expected) {
    const operation = contract.paths[path!]![method!]!;
    assert.ok(operation, `${method} ${path}`);
    assert.equal(operation['x-implementation-status'], 'implemented');
    assert.ok(operation.responses['422']);
    assert.ok(operation.responses['404']);
    if (path!.includes('/spectate/')) assert.deepEqual(operation.security, []);
    else if (method !== 'get') {
      assert.deepEqual(operation.security, [
        { AccessToken: [], BrowserCsrf: [] },
      ]);
      assert.ok(operation.responses['409']);
      assert.ok(operation.responses['403']);
    }
  }
  const start = contract.paths['/tournaments/{id}/start']!.post!;
  assert.equal(start['x-implementation-status'], 'implemented');
  assert.ok(start.responses['200']);
  assert.ok(start.responses['409']);
});

test('contrato Fase 5: reportes versionados y límites de evidencias y marcador', () => {
  const schemas = contract.components.schemas;
  assert.deepEqual(schemas.MatchReportRequest!.required, [
    'homeScore',
    'awayScore',
    'evidence',
  ]);
  assert.equal(schemas.MatchReportRequest!.additionalProperties, false);
  assert.ok(!schemas.MatchReportRequest!.properties!.version);
  assert.ok(schemas.MatchReportUpdateRequest!.required!.includes('version'));
  assert.deepEqual(schemas.MatchVersionRequest!.required, ['version']);
  assert.deepEqual(schemas.MatchDisputeRequest!.required, [
    'version',
    'reason',
  ]);
  assert.equal(schemas.ReportVersion!.minimum, 1);
  assert.equal(schemas.Score!.minimum, 0);
  assert.equal(schemas.Score!.maximum, 999);
  assert.equal(schemas.EvidenceUpload!.minItems, 1);
  assert.equal(schemas.EvidenceUpload!.maxItems, 1);
  assert.equal(
    schemas.EvidenceUpload!.items!['x-max-file-size-bytes'],
    5242880,
  );
  assert.equal(schemas.EvidenceUpload!.items!.format, 'binary');
  assert.equal(
    schemas.MatchDelegationRequest!.properties!.publicId!.format,
    'uuid',
  );
});

test('contrato Fase 5: proyección de lista excluye reporte y disputa privados', () => {
  const schemas = contract.components.schemas;
  assert.ok(!schemas.MatchView!.properties!.report);
  assert.ok(!schemas.MatchView!.properties!.dispute);
  assert.ok(!schemas.MatchView!.properties!.evidence);
  assert.equal(schemas.MatchesPage!.properties!.limit!.maximum, 50);
  assert.deepEqual(schemas.MatchesPage!.required, [
    'page',
    'limit',
    'total',
    'items',
  ]);
  assert.deepEqual(schemas.MatchAuditPage!.required, [
    'page',
    'limit',
    'items',
  ]);
});

test('contrato Fase 6: tabla y calendario sin query, acceso privado o capability', () => {
  for (const resource of ['standings', 'schedule']) {
    for (const spectator of [false, true]) {
      const path = spectator
        ? `/tournaments/spectate/{code}/${resource}`
        : `/tournaments/{id}/${resource}`;
      const operation = contract.paths[path]!.get!;
      assert.equal(operation['x-implementation-status'], 'implemented');
      if (spectator) assert.deepEqual(operation.security, []);
      else {
        assert.notDeepEqual(operation.security, []);
        assert.ok(operation.responses['401']);
        assert.ok(operation.responses['403']);
      }
      for (const parameter of operation.parameters ?? []) {
        const location = parameter.$ref
          ? contract.components.parameters[parameter.$ref.split('/').at(-1)!]!
              .in
          : parameter.in;
        assert.notEqual(location, 'query');
      }
      for (const code of ['200', '404', '422', '429']) {
        assert.ok(operation.responses[code]);
      }
    }
  }
});

test('contrato Fase 6: fase opcional y jornadas hasta 20 conservan filtros previos', () => {
  const parameters = contract.components.parameters;
  assert.equal(parameters.MatchRound!.schema.maximum, 20);
  assert.equal(parameters.MatchPhase!.required, false);
  assert.deepEqual(parameters.MatchPhase!.schema.enum, ['regular', 'knockout']);
  for (const path of [
    '/tournaments/{id}/matches',
    '/tournaments/spectate/{code}/matches',
  ]) {
    const references = contract.paths[path]!.get!.parameters!.map(
      (p) => p.$ref,
    );
    for (const name of [
      'MatchParticipant',
      'MatchRound',
      'MatchStatus',
      'MatchPhase',
    ]) {
      assert.ok(references.includes(`#/components/parameters/${name}`));
    }
  }
  const match = contract.components.schemas.MatchView!;
  assert.deepEqual(match.properties!.tieId!.type, ['string', 'null']);
  assert.deepEqual(match.properties!.stage!.enum, ['regular', 'knockout']);
  assert.equal(match.properties!.round!.maximum, 20);
  for (const name of ['tieId', 'stage', 'round', 'leg']) {
    assert.ok(match.required!.includes(name));
  }
});

test('contrato Fase 6: formas públicas de tabla, sorteo, calendario y finalización', () => {
  const schemas = contract.components.schemas;
  const standings = schemas.StandingsView!;
  assert.equal(standings.additionalProperties, false);
  assert.deepEqual(standings.required, [
    'stageId',
    'qualificationSlots',
    'qualifiedPublicIds',
    'rows',
    'lottery',
    'completionReason',
  ]);
  assert.deepEqual(standings.properties!.qualificationSlots!.enum, [
    4,
    8,
    null,
  ]);
  assert.deepEqual(standings.properties!.qualifiedPublicIds!.type, [
    'array',
    'null',
  ]);
  assert.deepEqual(standings.properties!.lottery!.oneOf, [
    { $ref: '#/components/schemas/StandingsLottery' },
    { type: 'null' },
  ]);
  assert.deepEqual(schemas.StandingRow!.required, [
    'publicId',
    'username',
    'position',
    'played',
    'won',
    'drawn',
    'lost',
    'goalsFor',
    'goalsAgainst',
    'goalDifference',
    'points',
  ]);
  assert.deepEqual(schemas.StandingsLottery!.required, [
    'algorithm',
    'seed',
    'orderPublicIds',
  ]);
  assert.deepEqual(schemas.StandingsLottery!.properties!.algorithm!.enum, [
    'sha256-v1',
  ]);
  assert.deepEqual(schemas.ScheduleView!.required, ['rounds']);
  assert.deepEqual(schemas.ScheduleView!.properties!.rounds!.items!.required, [
    'number',
    'restingPublicIds',
    'matches',
  ]);
  assert.ok(schemas.Bracket!.required!.includes('completionReason'));
  assert.deepEqual(schemas.Bracket!.properties!.completionReason!.type, [
    'string',
    'null',
  ]);
  for (const name of ['StandingRow', 'StandingsLottery']) {
    const properties = schemas[name]!.properties!;
    for (const forbidden of ['email', 'evidence', 'report', 'dispute']) {
      assert.equal(properties[forbidden], undefined);
    }
  }
});

test('contrato Fase 7: grupos sin query y mutaciones de organizador versionadas con CSRF', () => {
  for (const [method, path, requestSchema] of [
    ['get', '/tournaments/{id}/groups'],
    ['get', '/tournaments/spectate/{code}/groups'],
    ['post', '/tournaments/{id}/groups/draw', 'GroupVersionRequest'],
    ['put', '/tournaments/{id}/groups', 'SetTournamentGroupsRequest'],
    [
      'post',
      '/tournaments/{id}/groups/validate-seeding',
      'ValidateGroupSeedingRequest',
    ],
  ]) {
    const operation = contract.paths[path!]![method!]!;
    assert.equal(operation['x-implementation-status'], 'implemented');
    assert.deepEqual(operation.responses['200'], {
      $ref: '#/components/responses/GroupStage',
    });
    for (const parameter of operation.parameters ?? []) {
      const location = parameter.$ref
        ? contract.components.parameters[parameter.$ref.split('/').at(-1)!]!.in
        : parameter.in;
      assert.notEqual(location, 'query');
    }
    for (const status of ['404', '422', '429'])
      assert.ok(operation.responses[status]);
    if (path!.includes('/spectate/')) assert.deepEqual(operation.security, []);
    else {
      assert.ok(operation.responses['401']);
      assert.ok(operation.responses['403']);
      if (method !== 'get') {
        assert.deepEqual(operation.security, [
          { AccessToken: [], BrowserCsrf: [] },
        ]);
        assert.ok(operation.responses['409']);
        assert.equal(operation.requestBody!.required, true);
        assert.deepEqual(Object.keys(operation.requestBody!.content), [
          'application/json',
        ]);
        assert.deepEqual(
          operation.requestBody!.content['application/json']!.schema,
          { $ref: `#/components/schemas/${requestSchema}` },
        );
      }
    }
  }
  const schemas = contract.components.schemas;
  for (const name of [
    'GroupVersionRequest',
    'SetTournamentGroupsRequest',
    'ValidateGroupSeedingRequest',
  ]) {
    assert.equal(schemas[name]!.additionalProperties, false);
    assert.equal(schemas[name]!.properties!.version!.type, 'integer');
    assert.equal(
      schemas[name]!.properties!.version!.minimum,
      name === 'ValidateGroupSeedingRequest' ? 1 : 0,
    );
  }
  assert.deepEqual(schemas.GroupVersionRequest!.required, ['version']);
  assert.deepEqual(schemas.SetTournamentGroupsRequest!.required, [
    'version',
    'groups',
  ]);
  assert.deepEqual(schemas.ValidateGroupSeedingRequest!.required, [
    'version',
    'confirm',
  ]);
  assert.equal(
    schemas.ValidateGroupSeedingRequest!.properties!.confirm!.const,
    true,
  );
  const groups = schemas.SetTournamentGroupsRequest!.properties!.groups!;
  assert.equal(groups.minItems, 2);
  assert.equal(groups.maxItems, 8);
  assert.equal(groups.items!.additionalProperties, false);
  assert.deepEqual(groups.items!.required, ['memberIds']);
  const members = groups.items!.properties!.memberIds!;
  assert.equal(members.minItems, 3);
  assert.equal(members.maxItems, 4);
  assert.equal(members.items!.format, 'uuid');
});

test('contrato Fase 7: vista pública de grupos, clasificación congelada y cruces', () => {
  const schemas = contract.components.schemas;
  const view = schemas.GroupStageView!;
  assert.equal(view.additionalProperties, false);
  assert.deepEqual(view.required, [
    'version',
    'status',
    'needsRedistribution',
    'qualificationSlots',
    'bracketSlots',
    'groups',
    'lottery',
    'closedAt',
    'validatedAt',
    'seeding',
    'completionReason',
  ]);
  assert.equal(view.properties!.version!.minimum, 0);
  assert.deepEqual(view.properties!.status!.enum, [
    'unprepared',
    'prepared',
    'regular',
    'awaiting_validation',
    'knockout',
    'finished',
    'cancelled',
  ]);
  assert.deepEqual(view.properties!.bracketSlots!.enum, [4, 8, 16, null]);
  const group = view.properties!.groups!.items!;
  assert.equal(group.additionalProperties, false);
  assert.deepEqual(group.required, [
    'id',
    'number',
    'participantPublicIds',
    'rows',
  ]);
  assert.equal(group.properties!.id!.format, 'uuid');
  assert.deepEqual(group.properties!.rows!.items, {
    $ref: '#/components/schemas/StandingRow',
  });
  assert.deepEqual(view.properties!.lottery!.oneOf, [
    { $ref: '#/components/schemas/StandingsLottery' },
    { type: 'null' },
  ]);
  assert.deepEqual(view.properties!.seeding!.oneOf, [
    { $ref: '#/components/schemas/GroupSeeding' },
    { type: 'null' },
  ]);
  for (const name of ['closedAt', 'validatedAt']) {
    assert.deepEqual(view.properties![name]!.type, ['string', 'null']);
    assert.equal(view.properties![name]!.format, 'date-time');
  }
  const seeding = schemas.GroupSeeding!;
  assert.equal(seeding.additionalProperties, false);
  assert.deepEqual(seeding.required, [
    'qualifiers',
    'firstRound',
    'sameGroupPairs',
    'samePositionPairs',
  ]);
  const qualifier = seeding.properties!.qualifiers!.items!;
  assert.deepEqual(qualifier.required, [
    'publicId',
    'groupId',
    'position',
    'played',
    'points',
    'goalDifference',
    'goalsFor',
    'eligible',
  ]);
  assert.equal(qualifier.properties!.position!.minimum, 1);
  assert.equal(qualifier.properties!.position!.maximum, 2);
  const pair = seeding.properties!.firstRound!.items!;
  assert.deepEqual(pair.required, ['homePublicId', 'awayPublicId']);
  for (const name of pair.required!)
    assert.deepEqual(pair.properties![name]!.type, ['string', 'null']);
  for (const text of [
    'ceil(N/4)',
    'SIN',
    'redondeo',
    'sin promover terceros',
    'sin normalizar',
    'Dos elegibles',
    'cero termina',
    'automáticamente',
  ]) {
    assert.ok(view.description!.includes(text), text);
  }
});

test('contrato Fase 7: filtro group aditivo conserva Liga y groupId nullable', () => {
  const filter = contract.components.parameters.MatchGroup!;
  assert.equal(filter.in, 'query');
  assert.equal(filter.required, false);
  assert.equal(filter.schema.format, 'uuid');
  for (const path of [
    '/tournaments/{id}/matches',
    '/tournaments/spectate/{code}/matches',
  ]) {
    const refs = contract.paths[path]!.get!.parameters!.map((p) => p.$ref);
    for (const name of [
      'MatchParticipant',
      'MatchRound',
      'MatchStatus',
      'MatchPhase',
      'MatchGroup',
    ])
      assert.ok(refs.includes(`#/components/parameters/${name}`));
  }
  const match = contract.components.schemas.MatchView!;
  assert.ok(match.required!.includes('groupId'));
  assert.deepEqual(match.properties!.groupId!.type, ['string', 'null']);
  assert.equal(match.properties!.groupId!.format, 'uuid');
  assert.match(
    contract.components.schemas.ScheduleView!.description!,
    /global 1–3/,
  );
});
