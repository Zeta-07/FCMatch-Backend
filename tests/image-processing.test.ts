import assert from 'node:assert/strict';
import { test } from 'node:test';
import sharp from 'sharp';
import { ApiError } from '../src/shared/errors/api-error.js';
import {
  optimizeImage,
  preparedImageBody,
} from '../src/shared/storage/image-processing.js';

const image = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: '#234567' } })
    .png()
    .toBuffer();
const status = (code: number) => (e: unknown) =>
  e instanceof ApiError && e.status === code;

test('imágenes: avatar cuadrado <=512 y evidencia completa <=1920, sin ampliar', async () => {
  for (const [width, height] of [
    [2400, 1200],
    [1200, 2400],
    [40, 20],
  ]) {
    const input = await image(width!, height!);
    const avatar = await optimizeImage(input, 'image/png', 'avatar');
    const a = await sharp(avatar.body).metadata();
    assert.equal(a.width, Math.min(width!, height!, 512));
    assert.equal(a.width, a.height);
    const evidence = await optimizeImage(input, 'image/png', 'evidence');
    const e = await sharp(evidence.body).metadata();
    assert.equal(
      e.width,
      width! > 1920 || height! > 1920
        ? (width! * 1920) / Math.max(width!, height!)
        : width,
    );
    assert.equal(
      e.height,
      width! > 1920 || height! > 1920
        ? (height! * 1920) / Math.max(width!, height!)
        : height,
    );
  }
});

test('imágenes: crop cuadrado explícito sobre orientación EXIF, limpia metadatos', async () => {
  const input = await sharp(await image(100, 60))
    .withMetadata({ orientation: 6 })
    .jpeg()
    .toBuffer();
  const result = await optimizeImage(input, 'image/jpeg', 'avatar', {
    left: 10,
    top: 60,
    size: 40,
  });
  const m = await sharp(result.body).metadata();
  assert.equal(m.width, 40);
  assert.equal(m.height, 40);
  assert.equal(m.orientation, undefined);
  assert.equal(m.exif, undefined);
  assert.equal(m.icc, undefined);
  for (const crop of [
    { left: -1, top: 0, size: 10 },
    { left: 0.5, top: 0, size: 10 },
    { left: 0, top: 0, size: 0 },
    { left: 0, top: 0, size: 61 },
    { left: 0, top: 90, size: 20 },
    { left: 0, top: 0, size: 10, width: 20 },
    { left: 0, top: 0, size: Number.NaN },
  ])
    await assert.rejects(
      optimizeImage(input, 'image/jpeg', 'avatar', crop),
      status(422),
    );
});

test('imágenes: crop realmente conserva la región elegida y orientación de evidencias', async () => {
  const input = await sharp({
    create: { width: 80, height: 40, channels: 3, background: '#ff0000' },
  })
    .composite([
      {
        input: await sharp({
          create: { width: 40, height: 40, channels: 3, background: '#0000ff' },
        })
          .png()
          .toBuffer(),
        left: 40,
        top: 0,
      },
    ])
    .png()
    .toBuffer();
  const result = await optimizeImage(input, 'image/png', 'avatar', {
    left: 40,
    top: 0,
    size: 40,
  });
  const pixels = await sharp(result.body).raw().toBuffer();
  assert.ok(pixels[2]! > 240 && pixels[0]! < 10);
  const rotated = await sharp(input)
    .withMetadata({ orientation: 6 })
    .jpeg()
    .toBuffer();
  const e = await optimizeImage(rotated, 'image/jpeg', 'evidence');
  const m = await sharp(e.body).metadata();
  assert.equal(m.width, 40);
  assert.equal(m.height, 80);
});

test('imágenes: APNG, WebP animado y formatos no admitidos se rechazan en ambos usos', async () => {
  const png = await image(20, 20);
  const chunk = Buffer.alloc(20);
  chunk.writeUInt32BE(8);
  chunk.write('acTL', 4);
  chunk.writeUInt32BE(2, 8);
  const apng = Buffer.concat([png.subarray(0, 33), chunk, png.subarray(33)]);
  const frames = Buffer.concat([
    Buffer.alloc(20 * 20 * 3, 40),
    Buffer.alloc(20 * 20 * 3, 200),
  ]);
  const animated = await sharp(frames, {
    raw: { width: 20, height: 40, channels: 3, pageHeight: 20 },
  })
    .webp({ loop: 0, delay: [100, 100] })
    .toBuffer();
  assert.equal((await sharp(animated).metadata()).pages, 2);
  for (const purpose of ['avatar', 'evidence'] as const) {
    for (const [body, mime] of [
      [apng, 'image/png'],
      [animated, 'image/webp'],
      [Buffer.from('<svg/>'), 'image/svg+xml'],
    ] as const)
      await assert.rejects(optimizeImage(body, mime, purpose), status(415));
  }
});

test('imágenes: resultado preparado impide falsificación o mutación y presupuesto compartido', async () => {
  const input = await image(600, 600);
  const first = optimizeImage(input, 'image/png', 'avatar');
  const second = optimizeImage(input, 'image/png', 'evidence');
  await assert.rejects(
    optimizeImage(input, 'image/png', 'avatar'),
    status(503),
  );
  const [a, b] = await Promise.all([first, second]);
  assert.deepEqual(preparedImageBody(a), a.body);
  assert.throws(() => preparedImageBody({ ...b }));
  a.body[0] = 0;
  assert.throws(() => preparedImageBody(a));
  await optimizeImage(input, 'image/png', 'avatar');
});
