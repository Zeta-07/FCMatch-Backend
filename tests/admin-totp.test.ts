import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import { test } from 'node:test';
import {
  buildTotpProvisioning,
  decryptTotpSecret,
  encryptTotpSecret,
  generateRecoveryCodes,
  generateTotpCodeForTimestamp,
  generateTotpSecretBytes,
  normalizeRecoveryCode,
  recoveryCodeDigest,
  verifyTotpCode,
} from '../src/modules/admin/service/totp-crypto.js';
import { AdminAccessTokens } from '../src/modules/admin/service/admin-access-token.js';
import { AccessTokens } from '../src/modules/users/service/access-token.js';
import {
  loadAdminAuthConfig,
  sameSiteCompatible,
} from '../src/shared/config/admin-auth.js';
import { sanitizeAuditMetadata } from '../src/modules/admin/service/admin-audit.js';
import type { Config } from '../src/shared/config/env.js';
import type { IdentityConfig } from '../src/shared/config/identity.js';

test('TOTP crypto: cifrado AES-256-GCM versionado, AAD estricto y rotación de claves', () => {
  const adminId = randomUUID();
  const factorId = randomUUID();
  const keys = new Map<number, Buffer>([
    [1, randomBytes(32)],
    [2, randomBytes(32)],
  ]);
  const secret = generateTotpSecretBytes();
  const encV1 = encryptTotpSecret(secret, adminId, factorId, 1, keys);
  assert.equal(encV1.iv.length, 12);
  assert.equal(encV1.tag.length, 16);
  assert.deepEqual(decryptTotpSecret(encV1, adminId, factorId, keys), secret);

  // AAD binds adminId, factorId and keyVersion: tampering or swapping fails auth tag.
  assert.throws(() => decryptTotpSecret(encV1, randomUUID(), factorId, keys));
  assert.throws(() => decryptTotpSecret(encV1, adminId, randomUUID(), keys));
  const tampered = {
    ...encV1,
    ciphertext: Buffer.from(encV1.ciphertext),
  };
  tampered.ciphertext[0] = tampered.ciphertext[0]! ^ 0xff;
  assert.throws(() => decryptTotpSecret(tampered, adminId, factorId, keys));

  // Key version 2 works simultaneously for rotation.
  const encV2 = encryptTotpSecret(secret, adminId, factorId, 2, keys);
  assert.deepEqual(decryptTotpSecret(encV2, adminId, factorId, keys), secret);
});

test('TOTP RFC 6238: ventana ±1 paso, preservación de ceros y rechazo estricto de reuso', () => {
  const secret = generateTotpSecretBytes();
  const baseTs = 1_766_600_010_000; // deterministic step
  const step0 = Math.floor(baseTs / 30_000);

  const codeCurrent = generateTotpCodeForTimestamp(secret, baseTs);
  const codePrev = generateTotpCodeForTimestamp(secret, baseTs - 30_000);
  const codeNext = generateTotpCodeForTimestamp(secret, baseTs + 30_000);
  const codeTooOld = generateTotpCodeForTimestamp(secret, baseTs - 60_000);

  assert.match(codeCurrent, /^[0-9]{6}$/);
  assert.equal(verifyTotpCode(secret, codePrev, baseTs, null), step0 - 1);
  assert.equal(verifyTotpCode(secret, codeCurrent, baseTs, null), step0);
  assert.equal(verifyTotpCode(secret, codeNext, baseTs, null), step0 + 1);
  assert.equal(verifyTotpCode(secret, codeTooOld, baseTs, null), null);

  // Replay at same or earlier step MUST be rejected.
  assert.equal(verifyTotpCode(secret, codeCurrent, baseTs, step0), null);
  assert.equal(verifyTotpCode(secret, codePrev, baseTs, step0), null);
  // Strictly newer step succeeds.
  assert.equal(verifyTotpCode(secret, codeNext, baseTs, step0), step0 + 1);

  const provisioning = buildTotpProvisioning(secret, 'owner@fcmatch.test');
  assert.match(
    provisioning.otpauthUri,
    /^otpauth:\/\/totp\/FCMatch%20Admin:owner%40fcmatch\.test\?/,
  );
  assert.ok(provisioning.manualSecret.length >= 16);
});

test('Recovery codes: 10 códigos de 80 bits Crockford Base32 y normalización segura', () => {
  const codes = generateRecoveryCodes();
  assert.equal(codes.length, 10);
  assert.equal(new Set(codes).size, 10);
  for (const code of codes) {
    assert.match(
      code,
      /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/,
    );
    const normalized = normalizeRecoveryCode(`  ${code.toLowerCase()}  `);
    assert.equal(normalized, code.replaceAll('-', ''));
  }
  assert.equal(normalizeRecoveryCode('short'), null);
  assert.equal(normalizeRecoveryCode('IIII-OOOO-LLLL-UUUU'), null);

  const secretA = randomBytes(32).toString('hex');
  const secretB = randomBytes(32).toString('hex');
  const d1 = recoveryCodeDigest(secretA, normalizeRecoveryCode(codes[0]!)!);
  const d2 = recoveryCodeDigest(secretB, normalizeRecoveryCode(codes[0]!)!);
  assert.equal(d1.length, 32);
  assert.notDeepEqual(d1, d2);
});

test('AdminAccessTokens: TTL máx 10m y aislamiento criptográfico frente a JWT de usuarios', async () => {
  let currentMs = 1_766_600_000_000;
  const adminSecret = randomBytes(32).toString('hex');
  const userSecret = randomBytes(32).toString('hex');
  const issuer = 'http://localhost:3000';
  const adminTokens = new AdminAccessTokens(
    adminSecret,
    issuer,
    () => currentMs,
  );
  const userTokens = new AccessTokens(userSecret, issuer, () => currentMs);

  const adminId = randomUUID();
  const familyId = randomUUID();
  const ctx = {
    origin: 'http://localhost:4201',
    client: 'admin_web' as const,
    csrfFamily: familyId,
  };

  const issued = await adminTokens.issue(
    adminId,
    familyId,
    new Date(currentMs + 3_600_000),
    'totp',
    ctx,
  );
  assert.equal(issued.expiresIn, 600);
  const verified = await adminTokens.verify(issued.accessToken, ctx);
  assert.equal(verified.adminId, adminId);
  assert.equal(verified.familyId, familyId);
  assert.equal(verified.role, 'platform_owner');

  // Wrong origin rejected.
  await assert.rejects(() =>
    adminTokens.verify(issued.accessToken, {
      ...ctx,
      origin: 'http://localhost:4200',
    }),
  );

  // User token cannot verify as admin token (even if same secret were somehow used).
  const userJwt = await userTokens.issue(
    adminId,
    familyId,
    new Date(currentMs + 3_600_000),
    { origin: 'http://localhost:4200', client: 'web', csrfFamily: familyId },
  );
  await assert.rejects(() => adminTokens.verify(userJwt.accessToken, ctx));

  // Admin token cannot verify as user token.
  await assert.rejects(() =>
    userTokens.verify(issued.accessToken, {
      origin: 'http://localhost:4200',
      client: 'web',
      csrfFamily: familyId,
    }),
  );

  // Capped to remaining idle/session expiry.
  const capped = await adminTokens.issue(
    adminId,
    familyId,
    new Date(currentMs + 120_000),
    'totp',
    ctx,
  );
  assert.equal(capped.expiresIn, 120);

  // Expired token rejected.
  currentMs += 601_000;
  await assert.rejects(() => adminTokens.verify(issued.accessToken, ctx));
});

test('loadAdminAuthConfig: opcional sin variables, fail-closed parcial, secretos independientes y HTTPS producción', () => {
  const baseConfig = {
    NODE_ENV: 'development',
    CORS_ORIGINS: [
      'http://localhost:4200',
      'http://localhost:4201',
      'http://localhost:8100',
    ],
  } as unknown as Config;
  const userJwt = randomBytes(32).toString('hex');
  const identity: IdentityConfig = {
    csrfSecret: randomBytes(32).toString('hex'),
    abuseSecret: randomBytes(32).toString('hex'),
    webOrigin: 'http://localhost:4200',
    mobileOrigin: 'http://localhost:8100',
    apiOrigin: 'http://localhost:3000',
    secureCookies: false,
  };

  assert.equal(
    loadAdminAuthConfig(baseConfig, identity, userJwt, {}),
    undefined,
  );

  // Partial config fails closed.
  assert.throws(() =>
    loadAdminAuthConfig(baseConfig, identity, userJwt, {
      ADMIN_ORIGIN: 'http://localhost:4201',
    }),
  );

  const validEnv = {
    ADMIN_ORIGIN: 'http://localhost:4201',
    ADMIN_JWT_SECRET: randomBytes(32).toString('hex'),
    ADMIN_CSRF_SECRET: randomBytes(32).toString('hex'),
    ADMIN_ABUSE_SECRET: randomBytes(32).toString('hex'),
    ADMIN_RECOVERY_SECRET: randomBytes(32).toString('hex'),
    ADMIN_TOTP_ENCRYPTION_KEYS: `v1:${randomBytes(32).toString('hex')}`,
    ADMIN_TOTP_ACTIVE_KEY_VERSION: '1',
  };
  const loaded = loadAdminAuthConfig(baseConfig, identity, userJwt, validEnv);
  assert.ok(loaded);
  assert.equal(loaded.adminOrigin, 'http://localhost:4201');

  // Reusing user JWT secret rejected.
  assert.throws(() =>
    loadAdminAuthConfig(baseConfig, identity, userJwt, {
      ...validEnv,
      ADMIN_JWT_SECRET: userJwt,
    }),
  );

  // Reusing webOrigin rejected.
  assert.throws(() =>
    loadAdminAuthConfig(baseConfig, identity, userJwt, {
      ...validEnv,
      ADMIN_ORIGIN: 'http://localhost:4200',
    }),
  );

  // Production enforces HTTPS and same-site compatibility.
  const prodConfig = {
    NODE_ENV: 'production',
    CORS_ORIGINS: [
      'https://app.fcmatch.example',
      'https://admin.fcmatch.example',
      'https://m.fcmatch.example',
    ],
  } as unknown as Config;
  const prodIdentity: IdentityConfig = {
    ...identity,
    webOrigin: 'https://app.fcmatch.example',
    mobileOrigin: 'https://m.fcmatch.example',
    apiOrigin: 'https://api.fcmatch.example',
    secureCookies: true,
  };
  const prodLoaded = loadAdminAuthConfig(prodConfig, prodIdentity, userJwt, {
    ...validEnv,
    ADMIN_ORIGIN: 'https://admin.fcmatch.example',
  });
  assert.ok(prodLoaded?.secureCookies);

  // Cross-site in production rejected.
  assert.throws(() =>
    loadAdminAuthConfig(
      {
        NODE_ENV: 'production',
        CORS_ORIGINS: [
          'https://app.fcmatch.example',
          'https://evil.otherdomain.example',
          'https://m.fcmatch.example',
        ],
      } as unknown as Config,
      prodIdentity,
      userJwt,
      { ...validEnv, ADMIN_ORIGIN: 'https://evil.otherdomain.example' },
    ),
  );
});

test('sanitizeAuditMetadata: elimina claves secretas y caracteres de control', () => {
  const clean = sanitizeAuditMetadata({
    method: 'totp',
    remainingCodes: 9,
    password: 'should-never-appear',
    totpSecret: 'JBSWY3DPEHPK3PXP',
    refreshToken: 'abc',
    otpauthUri: 'otpauth://totp/...',
    note: 'valor\nlimpio\u0007',
  });
  assert.deepEqual(clean, {
    method: 'totp',
    remainingCodes: 9,
    note: 'valorlimpio',
  });
});

test('SEC-10 sameSiteCompatible: respeta sufijos públicos multi-etiqueta y dominios PaaS compartidos', () => {
  assert.equal(
    sameSiteCompatible('admin.fcmatch.example', 'api.fcmatch.example'),
    true,
  );
  assert.equal(
    sameSiteCompatible('admin.fcmatch.com.co', 'api.fcmatch.com.co'),
    true,
  );
  assert.equal(
    sameSiteCompatible('admin.fcmatch.co.uk', 'api.fcmatch.co.uk'),
    true,
  );
  assert.equal(
    sameSiteCompatible(
      'fcmatch-admin.onrender.com',
      'fcmatch-admin.onrender.com',
    ),
    true,
  );

  // Cross-site under multi-label ccTLD or shared PaaS public suffix MUST be rejected.
  assert.equal(
    sameSiteCompatible('admin.other.com.co', 'api.fcmatch.com.co'),
    false,
  );
  assert.equal(
    sameSiteCompatible('admin.other.co.uk', 'api.fcmatch.co.uk'),
    false,
  );
  assert.equal(
    sameSiteCompatible(
      'fcmatch-admin.onrender.com',
      'fcmatch-api.onrender.com',
    ),
    false,
  );
  assert.equal(
    sameSiteCompatible('fcmatch-admin.vercel.app', 'fcmatch-api.vercel.app'),
    false,
  );
  assert.equal(
    sameSiteCompatible('a.up.railway.app', 'b.up.railway.app'),
    false,
  );
});

test('SEC-07 CLI administrativa: rechaza ejecución no-TTY en provision y recover incluso sin --reset-password', () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  for (const args of [
    ['--import', 'tsx', 'scripts/admin-cli.ts', 'provision'],
    ['--import', 'tsx', 'scripts/admin-cli.ts', 'recover', '--reset-totp'],
    ['--import', 'tsx', 'scripts/admin-cli.ts', 'recover', '--enable'],
  ]) {
    const result = spawnSync(process.execPath, args, {
      cwd: root,
      input: 'motivo de prueba\n',
      encoding: 'utf8',
    });
    assert.equal(result.status, 1, args.join(' '));
    assert.match(result.stderr, /TTY/i);
  }
});
