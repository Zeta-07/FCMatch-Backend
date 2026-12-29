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
import { FilePurgeJournal } from '../src/modules/admin/service/evidence-purge-journal.js';
import { parseDto } from '../src/shared/utils/parse-dto.js';
import { listAdminCaseEvidencesQuery } from '../src/modules/admin/dto/admin-queries.js';

const baseConfig = {
  NODE_ENV: 'test',
  STORAGE_PROVIDER: 's3-local',
  S3_BUCKET: 'fcmatch-test-bucket',
  R2_BUCKET: '',
} as unknown as Config;

test('retención: configuración apagada por defecto y validación sintética estricta', () => {
  const disabled = loadEvidenceRetentionConfig(baseConfig, {});
  assert.equal(disabled.captureEnabled, false);
  assert.equal(disabled.accessEnabled, false);
  assert.equal(disabled.retentionSeconds, null);
  assert.equal(disabled.purgeJournalPath, null);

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

  const enabled = loadEvidenceRetentionConfig(baseConfig, {
    ADMIN_RETENTION_CAPTURE_ENABLED: 'true',
    ADMIN_RETENTION_ACCESS_ENABLED: 'true',
    ADMIN_RETENTION_TTL_SECONDS: '3600',
    ADMIN_RETENTION_JOURNAL_PATH: 'journal.jsonl',
    ADMIN_RETENTION_CONFIG_VERSION: 'synthetic-v1',
  });
  assert.equal(enabled.captureEnabled, true);
  assert.equal(enabled.accessEnabled, true);
  assert.equal(enabled.retentionSeconds, 3600);
  assert.equal(enabled.purgeJournalPath, 'journal.jsonl');
});

test('retención: TTL de URL acotado por 60 s, sesión, reautenticación y retención con segundos completos', () => {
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
  assert.equal(
    computeEvidenceUrlTtlSeconds({
      ...base,
      nowMs: 10_999,
      accessTokenExpiresAtMs: 12_000,
    }),
    2,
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

test('retención: registro externo de purgas encadenado, idempotente y fail-closed si falta o se altera', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fcmatch-journal-'));
  try {
    const path = join(dir, 'purge.jsonl');
    const journal = new FilePurgeJournal(path);
    const missing = await journal.readAll();
    assert.deepEqual(missing, { ok: false, reason: 'missing' });
    const evidenceId = '11111111-1111-4111-8111-111111111111';
    const attemptId = '22222222-2222-4222-8222-222222222222';
    const caseId = '33333333-3333-4333-8333-333333333333';
    const key = `admin-retained/${'a'.repeat(64)}`;
    await journal.append({
      type: 'attempt_fenced',
      evidenceId,
      attemptId,
      store: 'retention',
      objectKey: key,
      reason: 'retention_expired',
      recordedAt: '2026-12-28T10:00:00.000Z',
    });
    await journal.append({
      type: 'evidence_purged',
      evidenceId,
      caseId,
      reason: 'retention_expired',
      purgedAt: '2026-12-28T10:00:01.000Z',
      recordedAt: '2026-12-28T10:00:01.000Z',
    });
    const read = await journal.readAll();
    assert.equal(read.ok, true);
    if (read.ok) {
      assert.equal(read.entries.length, 2);
      assert.equal(read.entries[1]!.previousHash, read.entries[0]!.hash);
    }
    const raw = await readFile(path, 'utf8');
    await writeFile(path, raw.slice(0, -10));
    assert.deepEqual(await journal.readAll(), {
      ok: false,
      reason: 'truncated',
    });
    await writeFile(path, raw.replace('retention_expired', 'otro_motivo'));
    assert.equal((await journal.readAll()).ok, false);
    await writeFile(path, raw);
    await assert.rejects(() =>
      journal.append({
        type: 'evidence_purged',
        evidenceId: 'no-es-uuid',
        caseId,
        reason: 'retention_expired',
        purgedAt: '2026-12-28T10:00:02.000Z',
        recordedAt: '2026-12-28T10:00:02.000Z',
      }),
    );
    await rm(path);
    assert.deepEqual(await journal.readAll(), {
      ok: false,
      reason: 'missing',
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
