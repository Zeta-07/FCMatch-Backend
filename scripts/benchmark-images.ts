// Fixtures sintéticas reproducibles; no lee datos de usuarios ni escribe en S3/BD.
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { optimizeImage } from '../src/shared/storage/image-processing.js';

const directory = '.local/image-comparison';
await mkdir(directory, { recursive: true });
const width = 1200,
  height = 1600;
const pixels = Buffer.alloc(width * height * 3);
for (let y = 0; y < height; y++)
  for (let x = 0; x < width; x++) {
    const offset = (y * width + x) * 3;
    const noise = ((x * 73 + y * 37 + x * y) % 31) - 15;
    pixels[offset] = Math.max(
      0,
      Math.min(255, 160 + 50 * Math.sin(x / 170) + noise),
    );
    pixels[offset + 1] = Math.max(
      0,
      Math.min(255, 120 + 50 * Math.cos(y / 190) + noise),
    );
    pixels[offset + 2] = Math.max(
      0,
      Math.min(255, 90 + 30 * Math.sin((x + y) / 100) + noise),
    );
  }
const portrait = await sharp(pixels, { raw: { width, height, channels: 3 } })
  .jpeg({ quality: 95 })
  .toBuffer();
const svg =
  Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="2560" height="1440">
<rect width="2560" height="1440" fill="#112233"/>
<g font-family="Arial" fill="white" text-anchor="middle">
<text x="1280" y="200" font-size="88">RESULTADO FINAL · PRUEBA SINTÉTICA</text>
<text x="1280" y="520" font-size="180">EQUIPO A     3 — 2     EQUIPO B</text>
${['Posesión       54% — 46%', 'Tiros a puerta       7 — 5', 'Precisión de pases       89% — 86%', 'Marcador legible · 90:00 · Ida / Vuelta'].map((text, i) => `<text x="1280" y="${760 + i * 125}" font-size="44">${text}</text>`).join('')}
</g><rect x="16" y="16" width="2528" height="1408" fill="none" stroke="#00ff87" stroke-width="10"/></svg>`);
const scoreboard = await sharp(svg).png().toBuffer();
const samples: {
  name: string;
  body: Buffer;
  mime: string;
  purpose: 'avatar' | 'evidence';
}[] = [
  {
    name: 'avatar-textura-jpeg',
    body: portrait,
    mime: 'image/jpeg',
    purpose: 'avatar',
  },
  {
    name: 'marcador-png',
    body: scoreboard,
    mime: 'image/png',
    purpose: 'evidence',
  },
  {
    name: 'marcador-jpeg',
    body: await sharp(scoreboard).jpeg({ quality: 95 }).toBuffer(),
    mime: 'image/jpeg',
    purpose: 'evidence',
  },
  {
    name: 'marcador-webp',
    body: await sharp(scoreboard).webp({ quality: 90 }).toBuffer(),
    mime: 'image/webp',
    purpose: 'evidence',
  },
];
for (const file of process.argv.slice(2)) {
  const body = await readFile(file);
  const metadata = await sharp(body).metadata();
  samples.push({
    name: path.basename(file, path.extname(file)),
    body,
    mime: `image/${metadata.format}`,
    purpose: 'evidence',
  });
}
const results = [];
for (const sample of samples) {
  const source = await sharp(sample.body).metadata();
  const result = await optimizeImage(sample.body, sample.mime, sample.purpose);
  const target = await sharp(result.body).metadata();
  const extension = source.format === 'jpeg' ? 'jpg' : source.format!;
  await writeFile(
    `${directory}/${sample.name}-before.${extension}`,
    sample.body,
  );
  await writeFile(`${directory}/${sample.name}-after.webp`, result.body);
  const reference = sharp(sample.body).autoOrient();
  if (sample.purpose === 'avatar')
    reference.extract({ left: 0, top: 200, width: 1200, height: 1200 });
  const originalPixels = await reference
    .resize({
      width: target.width!,
      height: target.height!,
      fit: 'inside',
      withoutEnlargement: true,
    })
    .removeAlpha()
    .raw()
    .toBuffer();
  const optimizedPixels = await sharp(result.body)
    .removeAlpha()
    .raw()
    .toBuffer();
  let squared = 0;
  for (let i = 0; i < originalPixels.length; i++)
    squared += (originalPixels[i]! - optimizedPixels[i]!) ** 2;
  const mse = squared / originalPixels.length;
  results.push({
    sample: sample.name,
    input: `${source.width}x${source.height}`,
    output: `${target.width}x${target.height}`,
    before: sample.body.length,
    after: result.size,
    reductionPercent: +(100 * (1 - result.size / sample.body.length)).toFixed(
      2,
    ),
    psnrDb:
      mse === 0 ? 'infinite' : +(10 * Math.log10(255 ** 2 / mse)).toFixed(2),
  });
}
await writeFile(`${directory}/results.json`, JSON.stringify(results, null, 2));
console.table(results);
