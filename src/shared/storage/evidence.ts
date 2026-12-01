import { randomBytes } from 'node:crypto';
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import sharp from 'sharp';
import type { Config } from '../config/env.js';
import { ApiError } from '../errors/api-error.js';

export const EVIDENCE_MAX_BYTES = 5_242_880;
export const EVIDENCE_URL_TTL_SECONDS = 60;

export type EvidenceImageInput = { body: Buffer; contentType: string };
export type ValidatedEvidenceImage = {
  body: Buffer;
  contentType: 'image/png' | 'image/jpeg';
  size: number;
};

export interface EvidenceStorage {
  upload(
    key: string,
    body: Buffer,
    contentType: string,
  ): Promise<{ size: number } | void>;
  signedUrl(key: string): Promise<{ url: string; expiresAt: string }>;
  delete(key: string): Promise<void>;
}

export function createEvidenceKey(): string {
  return `evidence/${randomBytes(32).toString('hex')}`;
}

function validateKey(key: string): void {
  if (!/^evidence\/[a-f0-9]{64}$/.test(key))
    throw new Error('Clave de evidencia no válida.');
}

function invalidImage(): ApiError {
  return new ApiError(
    415,
    'UNSUPPORTED_MEDIA_TYPE',
    'Usa una imagen JPG, JPEG o PNG válida, estática y sin daños.',
  );
}

// libvips puede leer solo el primer cuadro de APNG: rechazar acTL explícitamente.
function validatePngChunks(body: Buffer): void {
  let offset = 8;
  while (offset + 12 <= body.length) {
    const length = body.readUInt32BE(offset);
    const type = body.toString('ascii', offset + 4, offset + 8);
    if (length > body.length - offset - 12 || type === 'acTL')
      throw invalidImage();
    offset += length + 12;
    if (type === 'IEND') return;
  }
  throw invalidImage();
}

export async function validateEvidenceImages(
  inputs: EvidenceImageInput[],
): Promise<ValidatedEvidenceImage[]> {
  if (!Array.isArray(inputs) || inputs.length < 1 || inputs.length > 2)
    throw new ApiError(
      422,
      'VALIDATION_ERROR',
      'Adjunta una o dos imágenes de evidencia.',
    );
  const result: ValidatedEvidenceImage[] = [];
  for (const input of inputs) {
    if (!input || !Buffer.isBuffer(input.body)) throw invalidImage();
    // Copia defensiva: el llamador no puede alterar los bytes durante los await.
    if (!input.body.length || input.body.length > EVIDENCE_MAX_BYTES)
      throw new ApiError(
        413,
        'PAYLOAD_TOO_LARGE',
        'Cada evidencia debe pesar entre 1 byte y 5 MiB.',
      );
    const body = Buffer.from(input.body);
    const format = body
      .subarray(0, 8)
      .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      ? 'png'
      : body.subarray(0, 3).equals(Buffer.from([255, 216, 255]))
        ? 'jpeg'
        : null;
    if (!format || input.contentType !== `image/${format}`)
      throw invalidImage();
    try {
      if (format === 'png') validatePngChunks(body);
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
        (metadata.pages ?? 1) !== 1
      )
        throw invalidImage();
      // Recodificar elimina EXIF/XMP/GPS y cargas añadidas (polyglots).
      // Conserva formato y dimensiones; no redimensiona, rota ni sobreimprime.
      const normalized = await (
        format === 'png'
          ? image.png()
          : image.jpeg({ quality: 100, chromaSubsampling: '4:4:4' })
      ).toBuffer();
      if (normalized.length > EVIDENCE_MAX_BYTES)
        throw new ApiError(
          413,
          'PAYLOAD_TOO_LARGE',
          'La evidencia procesada supera 5 MiB.',
        );
      result.push({
        body: normalized,
        contentType: format === 'png' ? 'image/png' : 'image/jpeg',
        size: normalized.length,
      });
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw invalidImage();
    }
  }
  return result;
}

export class S3EvidenceStorage implements EvidenceStorage {
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(config: Config) {
    if (config.STORAGE_PROVIDER === 'disabled')
      throw new Error('Almacenamiento de evidencias deshabilitado.');
    const local = config.STORAGE_PROVIDER === 's3-local';
    this.bucket = local ? config.S3_BUCKET : config.R2_BUCKET;
    this.client = new S3Client({
      endpoint: local
        ? config.S3_ENDPOINT
        : `https://${config.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
      region: local ? config.S3_REGION : 'auto',
      forcePathStyle: local,
      credentials: {
        accessKeyId: local ? config.S3_ACCESS_KEY_ID : config.R2_ACCESS_KEY_ID,
        secretAccessKey: local
          ? config.S3_SECRET_ACCESS_KEY
          : config.R2_SECRET_ACCESS_KEY,
      },
      maxAttempts: 1,
      requestHandler: {
        connectionTimeout: 2000,
        requestTimeout: 5000,
        throwOnRequestTimeout: true,
      },
    });
  }

  async upload(
    key: string,
    body: Buffer,
    contentType: string,
  ): Promise<{ size: number }> {
    validateKey(key);
    // Nunca confiar en que el consumidor ya llamó al validador.
    const [image] = await validateEvidenceImages([{ body, contentType }]);
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: image!.body,
        ContentType: image!.contentType,
        CacheControl: 'no-store',
        IfNoneMatch: '*',
      }),
    );
    return { size: image!.size };
  }

  // El servicio de dominio debe autorizar al solicitante ANTES de llamar aquí.
  async signedUrl(key: string): Promise<{ url: string; expiresAt: string }> {
    validateKey(key);
    const now = new Date();
    return {
      url: await getSignedUrl(
        this.client,
        new GetObjectCommand({
          Bucket: this.bucket,
          Key: key,
          ResponseCacheControl: 'no-store',
        }),
        { expiresIn: EVIDENCE_URL_TTL_SECONDS, signingDate: now },
      ),
      expiresAt: new Date(
        now.getTime() + EVIDENCE_URL_TTL_SECONDS * 1000,
      ).toISOString(),
    };
  }

  async delete(key: string): Promise<void> {
    validateKey(key);
    await this.client.send(
      new DeleteObjectCommand({ Bucket: this.bucket, Key: key }),
    );
  }

  close(): void {
    this.client.destroy();
  }
}
