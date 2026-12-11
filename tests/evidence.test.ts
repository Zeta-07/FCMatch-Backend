import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import {
  S3Client,
  PutObjectCommand,
  DeleteObjectCommand,
} from '@aws-sdk/client-s3';
import sharp from 'sharp';
import { loadConfig } from '../src/shared/config/env.js';
import { ApiError } from '../src/shared/errors/api-error.js';
import {
  createEvidenceKey,
  EVIDENCE_MAX_BYTES,
  S3EvidenceStorage,
  validateEvidenceImages,
} from '../src/shared/storage/evidence.js';

const image = (
  format: 'png' | 'jpeg' | 'webp' = 'png',
  width = 32,
  height = 24,
) =>
  sharp({ create: { width, height, channels: 3, background: '#123456' } })
    .toFormat(format)
    .toBuffer();
const status = (expected: number) => (error: unknown) =>
  error instanceof ApiError && error.status === expected;

test('evidencias: exactamente una PNG/JPEG/WebP se convierte a WebP sin ampliar', async () => {
  for (const format of ['png', 'jpeg', 'webp'] as const) {
    const [value] = await validateEvidenceImages([
      { body: await image(format), contentType: `image/${format}` },
    ]);
    assert.ok(value);
    assert.equal(value.contentType, 'image/webp');
    assert.equal(value.size, value.body.length);
    const metadata = await sharp(value.body).metadata();
    assert.equal(metadata.width, 32);
    assert.equal(metadata.height, 24);
  }
});

test('evidencias: exige exactamente una imagen y limita bytes antes de decodificar', async () => {
  for (const inputs of [
    [],
    Array(2).fill({ body: Buffer.from('x'), contentType: 'image/png' }),
    Array(3).fill({ body: Buffer.from('x'), contentType: 'image/png' }),
  ])
    await assert.rejects(validateEvidenceImages(inputs), status(422));
  for (const body of [Buffer.alloc(0), Buffer.alloc(EVIDENCE_MAX_BYTES + 1)])
    await assert.rejects(
      validateEvidenceImages([{ body, contentType: 'image/png' }]),
      status(413),
    );
});

test('evidencias: rechaza MIME falso, vídeo y datos truncados', async () => {
  for (const input of [
    { body: await image(), contentType: 'image/jpeg' },
    { body: await image('webp'), contentType: 'image/png' },
    { body: Buffer.from('video'), contentType: 'video/mp4' },
    { body: Buffer.from([255, 216, 255]), contentType: 'image/jpeg' },
    { body: (await image()).subarray(0, 40), contentType: 'image/png' },
  ])
    await assert.rejects(validateEvidenceImages([input]), status(415));
});

test('evidencias: limita píxeles y dimensiones', async () => {
  for (const [width, height] of [
    [8193, 1],
    [4097, 4096],
  ]) {
    await assert.rejects(
      validateEvidenceImages([
        { body: await image('png', width, height), contentType: 'image/png' },
      ]),
      status(415),
    );
  }
});

test('evidencias: elimina metadatos y contenido añadido', async () => {
  const original = await image();
  const annotated = await sharp(original)
    .withExifMerge({ IFD0: { Artist: 'private-data' } })
    .png()
    .toBuffer();
  const marker = Buffer.from('<script>private-payload</script>');
  const [result] = await validateEvidenceImages([
    { body: Buffer.concat([annotated, marker]), contentType: 'image/png' },
  ]);
  assert.ok(result);
  assert.equal(result.body.includes(marker), false);
  assert.equal((await sharp(result.body).metadata()).exif, undefined);
  assert.equal((await sharp(result.body).metadata()).format, 'webp');
});

test('evidencias: rechaza PNG animado aunque el decoder ignore cuadros', async () => {
  const png = await image();
  const animation = Buffer.alloc(20);
  animation.writeUInt32BE(8, 0);
  animation.write('acTL', 4);
  animation.writeUInt32BE(2, 8);
  await assert.rejects(
    validateEvidenceImages([
      {
        body: Buffer.concat([png.subarray(0, 33), animation, png.subarray(33)]),
        contentType: 'image/png',
      },
    ]),
    status(415),
  );
});

test('evidencias: también elimina cargas añadidas de JPEG', async () => {
  const marker = Buffer.from('<script>jpeg-payload</script>');
  const [result] = await validateEvidenceImages([
    {
      body: Buffer.concat([await image('jpeg'), marker]),
      contentType: 'image/jpeg',
    },
  ]);
  assert.ok(result);
  assert.equal(result.body.includes(marker), false);
  assert.equal((await sharp(result.body).metadata()).format, 'webp');
});

test('evidencias: optimiza JPEG de alta entropía bajo el límite sin ampliar', async () => {
  const body = await sharp(randomBytes(2000 * 1500 * 3), {
    raw: { width: 2000, height: 1500, channels: 3 },
  })
    .jpeg({ quality: 70 })
    .toBuffer();
  assert.ok(body.length < EVIDENCE_MAX_BYTES);
  const [result] = await validateEvidenceImages([
    { body, contentType: 'image/jpeg' },
  ]);
  assert.ok(result!.size <= EVIDENCE_MAX_BYTES);
  const metadata = await sharp(result!.body).metadata();
  assert.equal(metadata.width, 1920);
  assert.equal(metadata.height, 1440);
});

test('evidencias: claves aleatorias opacas sin identificadores personales', () => {
  const keys = new Set(Array.from({ length: 100 }, createEvidenceKey));
  assert.equal(keys.size, 100);
  for (const key of keys) assert.match(key, /^evidence\/[a-f0-9]{64}\.webp$/);
});

test('evidencias: almacenamiento privado valida antes de enviar y firma GET por 60s sin red', async (t) => {
  const config = loadConfig({
    NODE_ENV: 'test',
    CORS_ORIGINS: 'http://127.0.0.1',
    DATABASE_URL: 'postgresql://localhost/test',
    SMTP_HOST: 'localhost',
    SMTP_FROM: 'test@example.test',
    STORAGE_PROVIDER: 's3-local',
    S3_ENDPOINT: 'http://127.0.0.1:9000',
    S3_BUCKET: 'evidence-test',
    S3_ACCESS_KEY_ID: 'test',
    S3_SECRET_ACCESS_KEY: 'test-secret',
  });
  const commands: unknown[] = [];
  t.mock.method(S3Client.prototype, 'send', async (command: unknown) => {
    commands.push(command);
    return {};
  });
  const storage = new S3EvidenceStorage(config);
  t.after(() => storage.close());
  const key = createEvidenceKey();
  await assert.rejects(
    storage.upload(key, Buffer.from('bad'), 'image/png'),
    status(415),
  );
  assert.equal(commands.length, 0);
  const [prepared] = await validateEvidenceImages([
    { body: await image(), contentType: 'image/png' },
  ]);
  const bytes = Buffer.from(prepared!.body);
  await storage.upload(key, prepared!.body, prepared!.contentType, prepared);
  const put = commands[0];
  assert.ok(put instanceof PutObjectCommand);
  assert.equal(put.input.CacheControl, 'no-store');
  assert.equal(put.input.IfNoneMatch, '*');
  assert.equal(put.input.ACL, undefined);
  assert.equal(put.input.ContentType, 'image/webp');
  assert.deepEqual(put.input.Body, bytes, 'Sin segunda generación WebP');
  prepared!.body[0] = 0;
  await assert.rejects(
    storage.upload(createEvidenceKey(), prepared!.body, 'image/webp', prepared),
  );
  assert.deepEqual(put.input.Body, bytes, 'Copia defensiva antes del await S3');
  assert.equal(put.input.Bucket, 'evidence-test');
  const before = Date.now();
  const signed = await storage.signedUrl(key);
  const url = new URL(signed.url);
  assert.equal(url.searchParams.get('X-Amz-Expires'), '60');
  assert.equal(url.searchParams.get('response-cache-control'), 'no-store');
  assert.ok(url.searchParams.get('X-Amz-Signature'));
  assert.ok(Date.parse(signed.expiresAt) >= before + 60_000);
  assert.ok(Date.parse(signed.expiresAt) <= Date.now() + 60_000);
  assert.equal(commands.length, 1);
  await storage.delete(key);
  assert.ok(commands[1] instanceof DeleteObjectCommand);
  // Las claves sin extensión siguen siendo válidas para leer y borrar históricos.
  const legacy = key.replace('.webp', '');
  await storage.signedUrl(legacy);
  await assert.rejects(storage.upload(legacy, await image(), 'image/png'));
  for (const invalid of ['avatars/test.png', '../secret', `${key}?x=1`]) {
    await assert.rejects(storage.signedUrl(invalid));
    await assert.rejects(storage.delete(invalid));
    await assert.rejects(storage.upload(invalid, await image(), 'image/png'));
  }
  assert.equal(commands.length, 2);
  assert.throws(
    () => new S3EvidenceStorage({ ...config, STORAGE_PROVIDER: 'disabled' }),
  );
});
