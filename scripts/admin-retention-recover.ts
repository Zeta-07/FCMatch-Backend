/* global process, console */
// Recuperación sintética tras restaurar un respaldo anterior a purgas.
// Solo admite bases _test/_e2e en loopback, almacenamiento local de pruebas y
// captura/concesión suspendidas. No imprime secretos, claves ni URLs firmadas.
import assert from 'node:assert/strict';
import { loadConfig } from '../src/shared/config/env.js';
import { loadIdentityConfig } from '../src/shared/config/identity.js';
import { loadSessionSecret } from '../src/shared/config/sessions.js';
import { loadAdminAuthConfig } from '../src/shared/config/admin-auth.js';
import { loadEvidenceRetentionConfig } from '../src/shared/config/evidence-retention.js';
import { createPool } from '../src/shared/db/pool.js';
import { S3RetainedEvidenceStorage } from '../src/shared/storage/retained-evidence.js';
import { AdminAuditRepository } from '../src/modules/admin/repository/admin-audit.js';
import { AdminAuditService } from '../src/modules/admin/service/admin-audit.js';
import { AdminAuthRepository } from '../src/modules/admin/repository/admin-auth.js';
import { AdminAuthService } from '../src/modules/admin/service/admin-auth.js';
import { AdminAccessTokens } from '../src/modules/admin/service/admin-access-token.js';
import { AdminEvidenceRepository } from '../src/modules/admin/repository/admin-evidence.js';
import { AdminEvidenceService } from '../src/modules/admin/service/admin-evidence.js';
import {
  FilePurgeJournal,
  derivePurgeJournalSecret,
} from '../src/modules/admin/service/evidence-purge-journal.js';
import { createPasswordCrypto } from '../src/modules/users/service/password.js';

const config = loadConfig();
const database = new URL(config.DATABASE_URL);
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(database.hostname));
assert.ok(
  database.pathname.endsWith('_test') || database.pathname.endsWith('_e2e'),
  'Solo bases sintéticas _test o _e2e.',
);
assert.ok(!['5550', '5433', '5560'].includes(database.port));
assert.equal(config.NODE_ENV, 'test');
assert.equal(config.STORAGE_PROVIDER, 's3-local');
const endpoint = new URL(config.S3_ENDPOINT);
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname));
assert.match(config.S3_BUCKET, /-test-/);

const identity = loadIdentityConfig(config);
const jwtSecret = loadSessionSecret(identity);
const adminConfig = loadAdminAuthConfig(config, identity, jwtSecret);
assert.ok(adminConfig, 'Falta configuración administrativa aislada.');
const retention = loadEvidenceRetentionConfig(config);
assert.equal(retention.captureEnabled, false);
assert.equal(retention.accessEnabled, false);
assert.ok(retention.purgeJournalPath, 'Falta registro de purgas externo.');

const expectedMinSeqRaw =
  process.env['ADMIN_RETENTION_EXPECTED_MIN_SEQ']?.trim();
const expectedHeadHashRaw =
  process.env['ADMIN_RETENTION_EXPECTED_HEAD_HASH']?.trim();
const expectedAnchor =
  expectedMinSeqRaw &&
  /^\d+$/.test(expectedMinSeqRaw) &&
  expectedHeadHashRaw &&
  /^[a-f0-9]{64}$/.test(expectedHeadHashRaw)
    ? {
        minSeq: Number.parseInt(expectedMinSeqRaw, 10),
        headHash: expectedHeadHashRaw,
      }
    : undefined;

const pool = createPool(database.href);
const storage = new S3RetainedEvidenceStorage(
  config,
  retention.retentionBucket,
);
try {
  const passwords = await createPasswordCrypto();
  const audit = new AdminAuditService(new AdminAuditRepository(pool));
  const auth = new AdminAuthService(
    new AdminAuthRepository(pool),
    audit,
    passwords,
    new AdminAccessTokens(adminConfig.jwtSecret, adminConfig.apiOrigin),
    adminConfig,
  );
  const service = new AdminEvidenceService(
    new AdminEvidenceRepository(pool),
    auth,
    audit,
    adminConfig,
    retention,
    storage,
    new FilePurgeJournal(retention.purgeJournalPath, {
      checkpointSecret: derivePurgeJournalSecret(adminConfig.recoverySecret),
      checkpointPath: retention.purgeCheckpointPath,
    }),
  );
  const result = await service.reconcileAfterRestore(expectedAnchor);
  console.info(
    JSON.stringify({
      ok: result.ok,
      reason: result.reason ?? null,
      accessClosed: result.accessClosed,
      failedClosed: result.failedClosed,
      appliedEvidence: result.appliedEvidence,
      fencedKeys: result.fencedKeys,
    }),
  );
  process.exitCode = result.ok ? 0 : 2;
} finally {
  storage.close();
  await pool.end();
}
