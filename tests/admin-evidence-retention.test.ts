import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  computeEvidenceUrlTtlSeconds,
  loadEvidenceRetentionConfig,
} from '../src/shared/config/evidence-retention.js';
import type { Config } from '../src/shared/config/env.js';
import {
  FilePurgeJournal,
  derivePurgeJournalSecret,
} from '../src/modules/admin/service/evidence-purge-journal.js';
import { S3RetainedEvidenceStorage } from '../src/shared/storage/retained-evidence.js';
import { parseDto } from '../src/shared/utils/parse-dto.js';
import { listAdminCaseEvidencesQuery } from '../src/modules/admin/dto/admin-queries.js';

const baseConfig = {
  NODE_ENV: 'test',
  STORAGE_PROVIDER: 's3-local',
  S3_ENDPOINT: 'http://127.0.0.1:38333',
  S3_REGION: 'us-east-1',
  S3_BUCKET: 'fcmatch-test-bucket',
  S3_ACCESS_KEY_ID: 'synthetic-key',
  S3_SECRET_ACCESS_KEY: 'synthetic-secret',
  R2_BUCKET: '',
} as unknown as Config;

const testJournalSecret = derivePurgeJournalSecret('a'.repeat(64));

test('retención: configuración apagada por defecto y validación sintética estricta', () => {
  const disabled = loadEvidenceRetentionConfig(baseConfig, {});
  assert.equal(disabled.captureEnabled, false);
  assert.equal(disabled.accessEnabled, false);
  assert.equal(disabled.retentionSeconds, null);
  assert.equal(disabled.purgeJournalPath, null);
  assert.equal(disabled.purgeCheckpointPath, null);

  assert.throws(() =>
    loadEvidenceRetentionConfig(baseConfig, {
      ADMIN_RETENTION_CAPTURE_ENABLED: 'si',
    }),
  );
  assert.throws(() =>
    loadEvidenceRetentionConfig(
      { ...baseConfig, NODE_ENV: 'development' },
      {
        ADMIN_RETENTION_CAPTURE_ENABLED: 'true',
        ADMIN_RETENTION_TTL_SECONDS: '3600',
        ADMIN_RETENTION_JOURNAL_PATH: 'journal.jsonl',
      },
    ),
  );
  assert.throws(() =>
    loadEvidenceRetentionConfig(
      { ...baseConfig, NODE_ENV: 'production' },
      {
        ADMIN_RETENTION_ACCESS_ENABLED: 'true',
        ADMIN_RETENTION_JOURNAL_PATH: 'journal.jsonl',
      },
    ),
  );
  assert.throws(() =>
    loadEvidenceRetentionConfig(
      { ...baseConfig, STORAGE_PROVIDER: 'disabled' },
      {
        ADMIN_RETENTION_CAPTURE_ENABLED: 'true',
        ADMIN_RETENTION_TTL_SECONDS: '60',
        ADMIN_RETENTION_JOURNAL_PATH: 'journal.jsonl',
      },
    ),
  );
  assert.throws(() =>
    loadEvidenceRetentionConfig(baseConfig, {
      ADMIN_RETENTION_CAPTURE_ENABLED: 'true',
      ADMIN_RETENTION_JOURNAL_PATH: 'journal.jsonl',
    }),
  );
  assert.throws(() =>
    loadEvidenceRetentionConfig(baseConfig, {
      ADMIN_RETENTION_CAPTURE_ENABLED: 'true',
      ADMIN_RETENTION_TTL_SECONDS: '1',
    }),
  );
  assert.throws(() =>
    loadEvidenceRetentionConfig(baseConfig, {
      ADMIN_RETENTION_TTL_SECONDS: '0',
    }),
  );
  assert.throws(() =>
    loadEvidenceRetentionConfig(baseConfig, {
      ADMIN_RETENTION_TTL_SECONDS: '2592001',
    }),
  );
  assert.throws(() =>
    loadEvidenceRetentionConfig(baseConfig, {
      ADMIN_RETENTION_JOURNAL_PATH: '../escape.jsonl',
    }),
  );
  assert.throws(() =>
    loadEvidenceRetentionConfig(baseConfig, {
      ADMIN_RETENTION_CHECKPOINT_PATH: '../escape.checkpoint.json',
    }),
  );

  const enabled = loadEvidenceRetentionConfig(baseConfig, {
    ADMIN_RETENTION_CAPTURE_ENABLED: 'true',
    ADMIN_RETENTION_ACCESS_ENABLED: 'true',
    ADMIN_RETENTION_TTL_SECONDS: '3600',
    ADMIN_RETENTION_JOURNAL_PATH: 'journal.jsonl',
    ADMIN_RETENTION_CHECKPOINT_PATH: 'checkpoint.json',
    ADMIN_RETENTION_CONFIG_VERSION: 'synthetic-v1',
  });
  assert.equal(enabled.captureEnabled, true);
  assert.equal(enabled.accessEnabled, true);
  assert.equal(enabled.retentionSeconds, 3600);
  assert.equal(enabled.purgeJournalPath, 'journal.jsonl');
  assert.equal(enabled.purgeCheckpointPath, 'checkpoint.json');
});

test('retención: TTL de URL acotado por 60 s, sesión, reautenticación y retención con vigencia útil >= 1 s (AUD4-06)', () => {
  const base = {
    nowMs: 10_000,
    accessTokenExpiresAtMs: 1_000_000,
    sessionExpiresAtMs: 2_000_000,
    idleExpiresAtMs: 3_000_000,
    recentAuthAtMs: 1_000,
    retentionExpiresAtMs: 4_000_000,
  };
  assert.equal(computeEvidenceUrlTtlSeconds(base), 60);
  assert.equal(
    computeEvidenceUrlTtlSeconds({
      ...base,
      accessTokenExpiresAtMs: 25_000,
    }),
    15,
  );
  assert.equal(
    computeEvidenceUrlTtlSeconds({
      ...base,
      sessionExpiresAtMs: 17_000,
    }),
    7,
  );
  assert.equal(
    computeEvidenceUrlTtlSeconds({
      ...base,
      idleExpiresAtMs: 18_000,
    }),
    8,
  );
  assert.equal(
    computeEvidenceUrlTtlSeconds({
      ...base,
      recentAuthAtMs: 10_000 - 890_000,
    }),
    10,
  );
  assert.equal(
    computeEvidenceUrlTtlSeconds({
      ...base,
      retentionExpiresAtMs: 13_000,
    }),
    3,
  );
  assert.equal(
    computeEvidenceUrlTtlSeconds({
      ...base,
      retentionExpiresAtMs: 10_000,
    }),
    0,
  );
  assert.equal(
    computeEvidenceUrlTtlSeconds({ ...base, recentAuthAtMs: null }),
    0,
  );
  // Con nowMs=10_999 y accessToken=12_000, signedAt=10_000 + 2s = 12_000 -> 1001 ms útiles (>= 1s).
  assert.equal(
    computeEvidenceUrlTtlSeconds({
      ...base,
      nowMs: 10_999,
      accessTokenExpiresAtMs: 12_000,
    }),
    2,
  );
  // Frontera sub-segundo AUD4-06: nowMs=10_999 y limite=11_100 -> signedAt=10_000 + 1s = 11_000 (solo 1 ms útil) -> 0.
  assert.equal(
    computeEvidenceUrlTtlSeconds({
      ...base,
      nowMs: 10_999,
      accessTokenExpiresAtMs: 11_100,
    }),
    0,
  );
});

test('retención: consulta de evidencias valida filtros, orden y exclusión page/cursor', () => {
  const valid = parseDto(listAdminCaseEvidencesQuery, {
    state: 'available',
    kind: 'avatar',
    sortDir: 'asc',
    limit: '25',
  });
  assert.equal(valid.state, 'available');
  assert.equal(valid.limit, 25);
  assert.equal(valid.sortDir, 'asc');
  assert.throws(() =>
    parseDto(listAdminCaseEvidencesQuery, { page: '1', cursor: 'x' }),
  );
  assert.throws(() => parseDto(listAdminCaseEvidencesQuery, { q: 'texto' }));
  assert.throws(() =>
    parseDto(listAdminCaseEvidencesQuery, { state: 'inventado' }),
  );
  assert.throws(() => parseDto(listAdminCaseEvidencesQuery, { limit: '51' }));
  assert.throws(() => parseDto(listAdminCaseEvidencesQuery, { page: '501' }));
});

test('retención AUD4-01: journal con checkpoint HMAC, bloqueo, idempotencia y rechazo de truncamiento limpio u obsoleto', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fcmatch-journal-'));
  try {
    const path = join(dir, 'purge.jsonl');
    const checkpointPath = join(dir, 'purge.checkpoint.json');
    const journal = new FilePurgeJournal(path, {
      checkpointSecret: testJournalSecret,
      checkpointPath,
    });
    const missing = await journal.readAll();
    assert.deepEqual(missing, { ok: false, reason: 'missing' });

    const evidenceId = '11111111-1111-4111-8111-111111111111';
    const attemptId = '22222222-2222-4222-8222-222222222222';
    const caseId = '33333333-3333-4333-8333-333333333333';
    const key = `admin-retained/${'a'.repeat(64)}`;

    const first = await journal.append({
      type: 'attempt_fenced',
      evidenceId,
      attemptId,
      store: 'retention',
      objectKey: key,
      reason: 'retention_expired',
      recordedAt: '2026-12-28T10:00:00.000Z',
    });
    // Idempotencia lógica: reintentar el mismo evento no duplica líneas.
    const dup = await journal.append({
      type: 'attempt_fenced',
      evidenceId,
      attemptId,
      store: 'retention',
      objectKey: key,
      reason: 'retention_expired',
      recordedAt: '2026-12-28T10:00:00.500Z',
    });
    assert.equal(dup.seq, first.seq);
    assert.equal(dup.hash, first.hash);

    const cpAfterFirst = await readFile(checkpointPath, 'utf8');
    const second = await journal.append({
      type: 'evidence_purged',
      evidenceId,
      caseId,
      reason: 'retention_expired',
      purgedAt: '2026-12-28T10:00:01.000Z',
      recordedAt: '2026-12-28T10:00:01.000Z',
    });

    const read = await journal.readAll({
      minSeq: second.seq,
      headHash: second.hash,
    });
    assert.equal(read.ok, true);
    if (read.ok) {
      assert.equal(read.entries.length, 2);
      assert.equal(read.entries[1]!.previousHash, read.entries[0]!.hash);
      assert.equal(read.checkpoint.seq, 2);
      assert.equal(read.checkpoint.headHash, second.hash);
    }

    const fullRaw = await readFile(path, 'utf8');
    const fullCp = await readFile(checkpointPath, 'utf8');

    // 1. Truncamiento limpio de última línea completa (cadena SHA-256 válida pero menor al checkpoint).
    const firstLineOnly = `${fullRaw.trimEnd().split('\n')[0]}\n`;
    await writeFile(path, firstLineOnly, 'utf8');
    assert.deepEqual(await journal.readAll(), {
      ok: false,
      reason: 'truncated_against_checkpoint',
    });

    // 2. Journal truncado JUNTO CON checkpoint obsoleto: rechazado contra el anclaje esperado.
    await writeFile(checkpointPath, cpAfterFirst, 'utf8');
    assert.deepEqual(
      await journal.readAll({ minSeq: second.seq, headHash: second.hash }),
      { ok: false, reason: 'checkpoint_obsolete' },
    );

    // 3. Archivo vacío (0 bytes): siempre rechazado como empty.
    await writeFile(path, '', 'utf8');
    assert.deepEqual(await journal.readAll(), {
      ok: false,
      reason: 'empty',
    });

    // 4. Truncamiento parcial a mitad de línea.
    await writeFile(path, fullRaw.slice(0, -10), 'utf8');
    await writeFile(checkpointPath, fullCp, 'utf8');
    assert.deepEqual(await journal.readAll(), {
      ok: false,
      reason: 'truncated',
    });

    // 5. Alteración de payload o de MAC del checkpoint.
    await writeFile(
      path,
      fullRaw.replace('retention_expired', 'otro_motivo'),
      'utf8',
    );
    assert.equal((await journal.readAll()).ok, false);
    await writeFile(path, fullRaw, 'utf8');
    await writeFile(
      checkpointPath,
      fullCp.replace(/"mac":"[a-f0-9]{64}"/, `"mac":"${'0'.repeat(64)}"`),
      'utf8',
    );
    assert.deepEqual(await journal.readAll(), {
      ok: false,
      reason: 'checkpoint_invalid_mac',
    });

    // 6. Recuperación acotada de escritura interrumpida entre fsync de journal y rename de checkpoint:
    // en readAll (restauración) es ambigua -> fail-closed; en append siguiente se sanea atómicamente.
    await writeFile(checkpointPath, cpAfterFirst, 'utf8');
    assert.deepEqual(await journal.readAll(), {
      ok: false,
      reason: 'checkpoint_ambiguous',
    });
    const third = await journal.append({
      type: 'attempt_fenced',
      evidenceId: '44444444-4444-4444-8444-444444444444',
      attemptId: '55555555-5555-4555-8555-555555555555',
      store: 'retention',
      objectKey: `admin-retained/${'b'.repeat(64)}`,
      reason: 'retention_expired',
      recordedAt: '2026-12-28T10:00:02.000Z',
    });
    assert.equal(third.seq, 3);
    const healed = await journal.readAll({
      minSeq: third.seq,
      headHash: third.hash,
    });
    assert.equal(healed.ok, true);

    // 7. Concurrencia entre instancias independientes sobre el mismo archivo (bloqueo inter-proceso).
    const journalB = new FilePurgeJournal(path, {
      checkpointSecret: testJournalSecret,
      checkpointPath,
    });
    const concurrent = await Promise.all([
      journal.append({
        type: 'attempt_fenced',
        evidenceId: '66666666-6666-4666-8666-666666666666',
        attemptId: '77777777-7777-4777-8777-777777777777',
        store: 'retention',
        objectKey: `admin-retained/${'c'.repeat(64)}`,
        reason: 'retention_expired',
        recordedAt: '2026-12-28T10:00:03.000Z',
      }),
      journalB.append({
        type: 'attempt_fenced',
        evidenceId: '88888888-8888-4888-8888-888888888888',
        attemptId: '99999999-9999-4999-8999-999999999999',
        store: 'retention',
        objectKey: `admin-retained/${'d'.repeat(64)}`,
        reason: 'retention_expired',
        recordedAt: '2026-12-28T10:00:04.000Z',
      }),
    ]);
    assert.equal(new Set(concurrent.map((e) => e.seq)).size, 2);
    const afterConcurrent = await journal.readAll();
    assert.equal(afterConcurrent.ok, true);
    if (afterConcurrent.ok) assert.equal(afterConcurrent.entries.length, 5);

    // 8. Payload inválido rechazado.
    await assert.rejects(() =>
      journal.append({
        type: 'evidence_purged',
        evidenceId: 'no-es-uuid',
        caseId,
        reason: 'retention_expired',
        purgedAt: '2026-12-28T10:00:05.000Z',
        recordedAt: '2026-12-28T10:00:05.000Z',
      }),
    );

    // 9. Journal borrado con checkpoint existente -> truncated_against_checkpoint.
    await rm(path);
    assert.deepEqual(await journal.readAll(), {
      ok: false,
      reason: 'truncated_against_checkpoint',
    });
    await rm(checkpointPath);
    assert.deepEqual(await journal.readAll(), {
      ok: false,
      reason: 'missing',
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('retención AUD4-04: fenceObject preserva tombstones existentes y reintenta ante HTTP 409 ConditionalRequestConflict', async () => {
  const storage = new S3RetainedEvidenceStorage(baseConfig);
  const key = `admin-retained/${'e'.repeat(64)}`;
  const sentCommands: string[] = [];
  let putAttempts = 0;

  // 1) Tombstone ya existente: 0 llamadas a DeleteObjectCommand ni PutObjectCommand.
  (
    storage as unknown as {
      client: { send: (cmd: unknown) => Promise<unknown> };
    }
  ).client = {
    send: async (cmd: unknown) => {
      const name = (cmd as { constructor: { name: string } }).constructor.name;
      sentCommands.push(name);
      if (name === 'HeadObjectCommand') {
        return {
          ContentLength: 0,
          ContentType: 'application/octet-stream',
          Metadata: { 'fcmatch-retention-tombstone': '1' },
          ETag: '"empty"',
        };
      }
      throw new Error(`Comando inesperado ${name}`);
    },
  };
  const preserved = await storage.fenceObject(key);
  assert.deepEqual(preserved, { fenced: true });
  assert.deepEqual(sentCommands, ['HeadObjectCommand']);

  // 2) Colisión 409 ConditionalRequestConflict en PutObject -> reintenta hasta fijar y verificar tombstone.
  sentCommands.length = 0;
  let fencedNow = false;
  (
    storage as unknown as {
      client: { send: (cmd: unknown) => Promise<unknown> };
    }
  ).client = {
    send: async (cmd: unknown) => {
      const name = (cmd as { constructor: { name: string } }).constructor.name;
      sentCommands.push(name);
      if (name === 'HeadObjectCommand') {
        if (!fencedNow) {
          const err = new Error('NotFound') as Error & {
            $metadata: { httpStatusCode: number };
          };
          err.$metadata = { httpStatusCode: 404 };
          throw err;
        }
        return {
          ContentLength: 0,
          ContentType: 'application/octet-stream',
          Metadata: { 'fcmatch-retention-tombstone': '1' },
          ETag: '"tomb"',
        };
      }
      if (name === 'PutObjectCommand') {
        putAttempts += 1;
        if (putAttempts === 1) {
          const err = new Error('Conflict') as Error & {
            Code: string;
            $metadata: { httpStatusCode: number };
          };
          err.Code = 'ConditionalRequestConflict';
          err.$metadata = { httpStatusCode: 409 };
          throw err;
        }
        fencedNow = true;
        return {};
      }
      return {};
    },
  };
  const fenced = await storage.fenceObject(key);
  assert.deepEqual(fenced, { fenced: true });
  assert.equal(putAttempts, 2);
  assert.equal(sentCommands.includes('DeleteObjectCommand'), false);
});

test('arquitectura AUD4-08: AdminEvidenceService no ejecuta SQL directo (client.query)', async () => {
  const source = await readFile(
    new URL('../src/modules/admin/service/admin-evidence.ts', import.meta.url),
    'utf8',
  );
  assert.equal(
    source.includes('client.query('),
    false,
    'AdminEvidenceService no debe ejecutar SQL directo.',
  );
});
