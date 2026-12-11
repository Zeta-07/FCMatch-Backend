import sharp from 'sharp';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { ApiError } from '../errors/api-error.js';

export const IMAGE_MAX_BYTES = 5_242_880;
export const avatarCropSchema = z.strictObject({
  left: z.number().int().min(0).max(8192),
  top: z.number().int().min(0).max(8192),
  size: z.number().int().min(1).max(8192),
});
export type AvatarCrop = z.infer<typeof avatarCropSchema>;
export type OptimizedImage = {
  body: Buffer;
  contentType: 'image/webp';
  extension: 'webp';
  size: number;
};
let active = 0;
const prepared = new WeakMap<OptimizedImage, string>();
// Solo objetos producidos aquí, sin alteraciones posteriores, evitan otra compresión.
export function preparedImageBody(image: OptimizedImage): Buffer {
  if (
    image.contentType !== 'image/webp' ||
    image.extension !== 'webp' ||
    image.size !== image.body.length ||
    prepared.get(image) !==
      createHash('sha256').update(image.body).digest('hex')
  )
    throw new Error('Imagen procesada no válida.');
  return Buffer.from(image.body);
}
const invalid = () =>
  new ApiError(
    415,
    'UNSUPPORTED_MEDIA_TYPE',
    'Usa una imagen PNG, JPEG o WebP válida, estática y sin daños.',
  );

// APNG puede exponerse como una sola página en libvips.
function checkPng(body: Buffer) {
  let offset = 8;
  while (offset + 12 <= body.length) {
    const length = body.readUInt32BE(offset);
    const type = body.toString('ascii', offset + 4, offset + 8);
    if (length > body.length - offset - 12 || type === 'acTL') throw invalid();
    offset += length + 12;
    if (type === 'IEND') return;
  }
  throw invalid();
}

function checkWebp(body: Buffer) {
  const end = body.readUInt32LE(4) + 8;
  if (end > body.length || end < 20) throw invalid();
  let offset = 12;
  while (offset + 8 <= end) {
    const type = body.toString('ascii', offset, offset + 4);
    const size = body.readUInt32LE(offset + 4);
    if (
      size > end - offset - 8 ||
      type === 'ANIM' ||
      type === 'ANMF' ||
      (type === 'VP8X' && size > 0 && (body[offset + 8]! & 2) !== 0)
    )
      throw invalid();
    offset += 8 + size + (size % 2);
  }
  if (offset !== end) throw invalid();
}

export async function optimizeImage(
  bytes: Buffer,
  mime: string,
  purpose: 'avatar' | 'evidence',
  crop?: AvatarCrop,
): Promise<OptimizedImage> {
  if (!Buffer.isBuffer(bytes)) throw invalid();
  if (!bytes.length || bytes.length > IMAGE_MAX_BYTES)
    throw new ApiError(
      413,
      'PAYLOAD_TOO_LARGE',
      'La imagen debe pesar entre 1 byte y 5 MiB.',
    );
  if (active >= 2)
    throw new ApiError(
      503,
      'SERVICE_UNAVAILABLE',
      'Procesamiento de imágenes ocupado.',
    );
  active++;
  try {
    const body = Buffer.from(bytes);
    const format = body.subarray(0, 3).equals(Buffer.from([255, 216, 255]))
      ? 'jpeg'
      : body
            .subarray(0, 8)
            .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
        ? 'png'
        : body.toString('ascii', 0, 4) === 'RIFF' &&
            body.toString('ascii', 8, 12) === 'WEBP'
          ? 'webp'
          : null;
    if (!format || mime !== `image/${format}`) throw invalid();
    if (format === 'png') checkPng(body);
    if (format === 'webp') checkWebp(body);
    const image = sharp(body, {
      limitInputPixels: 16_777_216,
      failOn: 'warning',
      animated: false,
    });
    const metadata = await image.metadata();
    if (
      metadata.format !== format ||
      !metadata.width ||
      !metadata.height ||
      metadata.width > 8192 ||
      metadata.height > 8192 ||
      metadata.width * metadata.height > 16_777_216 ||
      (metadata.pages ?? 1) !== 1 ||
      (metadata.delay?.length ?? 0) > 0
    )
      throw invalid();
    // Coordenadas del recorte sobre la imagen ya orientada, nunca sobre EXIF crudo.
    const swapped = (metadata.orientation ?? 1) >= 5;
    const width = swapped ? metadata.height : metadata.width;
    const height = swapped ? metadata.width : metadata.height;
    image.autoOrient();
    if (purpose === 'avatar') {
      const parsed =
        crop === undefined ? undefined : avatarCropSchema.safeParse(crop);
      if (parsed && !parsed.success)
        throw new ApiError(
          422,
          'VALIDATION_ERROR',
          'La región de recorte no es válida.',
        );
      const region = parsed?.success
        ? parsed.data
        : {
            left: Math.floor((width - Math.min(width, height)) / 2),
            top: Math.floor((height - Math.min(width, height)) / 2),
            size: Math.min(width, height),
          };
      if (
        region.left + region.size > width ||
        region.top + region.size > height
      )
        throw new ApiError(
          422,
          'VALIDATION_ERROR',
          'El recorte debe estar dentro de la imagen orientada.',
        );
      image.extract({
        left: region.left,
        top: region.top,
        width: region.size,
        height: region.size,
      });
    }
    const max = purpose === 'avatar' ? 512 : 1920;
    const output = await image
      .resize({
        width: max,
        height: max,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .webp({ quality: purpose === 'avatar' ? 80 : 90, effort: 4 })
      .toBuffer();
    if (output.length > IMAGE_MAX_BYTES)
      throw new ApiError(
        413,
        'PAYLOAD_TOO_LARGE',
        'La imagen procesada supera 5 MiB.',
      );
    const result: OptimizedImage = {
      body: output,
      contentType: 'image/webp',
      extension: 'webp',
      size: output.length,
    };
    prepared.set(result, createHash('sha256').update(output).digest('hex'));
    return result;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw invalid();
  } finally {
    active--;
  }
}
