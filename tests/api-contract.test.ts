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
  oneOf?: Schema[];
  format?: string;
  minimum?: number;
  maximum?: number;
  minItems?: number;
  maxItems?: number;
  additionalProperties?: boolean;
  required?: string[];
  properties?: Record<string, Schema>;
  items?: Schema;
  'x-max-file-size-bytes'?: number;
}
interface Operation {
  operationId: string;
  security?: Record<string, string[]>[];
  'x-implementation-status': string;
  responses: Record<string, unknown>;
  parameters?: { $ref?: string; in?: string; name?: string; schema?: Schema }[];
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
