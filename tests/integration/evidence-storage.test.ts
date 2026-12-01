import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import sharp from 'sharp';
import { loadConfig } from '../../src/shared/config/env.js';
import {
  S3EvidenceStorage,
  createEvidenceKey,
} from '../../src/shared/storage/evidence.js';

test('evidencias S3 real: privadas, firmadas 60s, contenido validado y borrado idempotente', async () => {
  const credentials = JSON.parse(
    await readFile(
      process.env.TEST_STORAGE_CREDENTIALS_FILE ??
        '.local/storage/credentials.json',
      'utf8',
    ),
  );
  const config = loadConfig({
    ...process.env,
    STORAGE_PROVIDER: 's3-local',
    S3_BUCKET: 'fcmatch-test-avatars',
    S3_ACCESS_KEY_ID: credentials.test.accessKey,
    S3_SECRET_ACCESS_KEY: credentials.test.secretKey,
  });
  assert.match(config.S3_BUCKET, /-test-/);
  assert.notEqual(new URL(config.S3_ENDPOINT).port, '31333');
  const storage = new S3EvidenceStorage(config),
    key = createEvidenceKey();
  try {
    const body = await sharp({
      create: {
        width: 3,
        height: 3,
        channels: 3,
        background: { r: 10, g: 20, b: 30 },
      },
    })
      .png()
      .toBuffer();
    await storage.upload(key, body, 'image/png');
    const signed = await storage.signedUrl(key),
      url = new URL(signed.url);
    assert.equal(url.searchParams.get('X-Amz-Expires'), '60');
    assert.equal(url.searchParams.get('response-cache-control'), 'no-store');
    const response = await fetch(url);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/png');
    const image = await sharp(
      Buffer.from(await response.arrayBuffer()),
    ).metadata();
    assert.equal(image.width, 3);
    const unsigned = new URL(url);
    unsigned.search = '';
    const denied = await fetch(unsigned);
    assert.equal(denied.status, 403);
    await denied.body?.cancel();
    await storage.delete(key);
    await storage.delete(key);
    const absent = await fetch((await storage.signedUrl(key)).url);
    assert.equal(absent.status, 404);
    await absent.body?.cancel();
  } finally {
    await storage.delete(key);
    storage.close();
  }
});
