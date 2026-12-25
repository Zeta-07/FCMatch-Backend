import { readFile, writeFile } from 'node:fs/promises';
import pg from 'pg';
import process from 'node:process';
import { URL } from 'node:url';
import { randomBytes } from 'node:crypto';

if (!process.env['CI'])
  throw new Error('Este script está reservado al entorno efímero de CI.');
const databaseUrl = process.env['DATABASE_URL'];
if (!databaseUrl) throw new Error('Falta DATABASE_URL.');
const storage = JSON.parse(
  await readFile('.local/storage/credentials.json', 'utf8'),
);
const pool = new pg.Pool({ connectionString: databaseUrl });
try {
  await pool.query('CREATE DATABASE fcmatch_test');
} finally {
  await pool.end();
}
const testUrl = new URL(databaseUrl);
testUrl.pathname = '/fcmatch_test';
await writeFile(
  '.env',
  [
    'NODE_ENV=test',
    `DATABASE_URL=${databaseUrl}`,
    `TEST_DATABASE_URL=${testUrl.href}`,
    'CORS_ORIGINS=http://localhost:4200,http://localhost:4201,http://localhost:4300,http://localhost:8100',
    `IDENTITY_CSRF_SECRET=${randomBytes(32).toString('hex')}`,
    `IDENTITY_ABUSE_SECRET=${randomBytes(32).toString('hex')}`,
    `IDENTITY_JWT_SECRET=${randomBytes(32).toString('hex')}`,
    'IDENTITY_WEB_ORIGIN=http://localhost:4200',
    'IDENTITY_MOBILE_ORIGIN=http://localhost:8100',
    'IDENTITY_API_ORIGIN=http://localhost:3000',
    'ADMIN_ORIGIN=http://localhost:4201',
    `ADMIN_JWT_SECRET=${randomBytes(32).toString('hex')}`,
    `ADMIN_CSRF_SECRET=${randomBytes(32).toString('hex')}`,
    `ADMIN_ABUSE_SECRET=${randomBytes(32).toString('hex')}`,
    `ADMIN_RECOVERY_SECRET=${randomBytes(32).toString('hex')}`,
    `ADMIN_TOTP_ENCRYPTION_KEYS=v1:${randomBytes(32).toString('hex')}`,
    'ADMIN_TOTP_ACTIVE_KEY_VERSION=1',
    'STORAGE_PROVIDER=disabled',
    'S3_ENDPOINT=http://127.0.0.1:8333',
    'S3_REGION=us-east-1',
    'S3_BUCKET=fcmatch-test-avatars',
    `S3_ACCESS_KEY_ID=${storage.test.accessKey}`,
    `S3_SECRET_ACCESS_KEY=${storage.test.secretKey}`,
    'SMTP_HOST=127.0.0.1',
    'SMTP_PORT=1025',
    'SMTP_FROM=FCMatch <infra@fcmatch.test>',
    '',
  ].join('\n'),
);
