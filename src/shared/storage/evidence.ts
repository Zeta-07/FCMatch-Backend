import { randomBytes } from 'node:crypto';
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import {
  optimizeImage,
  preparedImageBody,
  type OptimizedImage,
} from './image-processing.js';
import type { Config } from '../config/env.js';
import { ApiError } from '../errors/api-error.js';

export const EVIDENCE_MAX_BYTES = 5_242_880;
export const EVIDENCE_URL_TTL_SECONDS = 60;

export type EvidenceImageInput = { body: Buffer; contentType: string };
export type ValidatedEvidenceImage = OptimizedImage;

export interface EvidenceStorage {
  upload(
    key: string,
    body: Buffer,
    contentType: string,
    prepared?: OptimizedImage,
  ): Promise<{ size: number } | void>;
  signedUrl(key: string): Promise<{ url: string; expiresAt: string }>;
  delete(key: string): Promise<void>;
}

export function createEvidenceKey(): string {
  return `evidence/${randomBytes(32).toString('hex')}.webp`;
}

function validateKey(key: string): void {
  if (!/^evidence\/[a-f0-9]{64}(?:\.webp)?$/.test(key))
    throw new Error('Clave de evidencia no válida.');
}

export async function validateEvidenceImages(
  inputs: EvidenceImageInput[],
): Promise<ValidatedEvidenceImage[]> {
  if (!Array.isArray(inputs) || inputs.length !== 1)
    throw new ApiError(
      422,
      'VALIDATION_ERROR',
      'Adjunta exactamente una imagen de evidencia.',
    );
  const input = inputs[0]!;
  return [await optimizeImage(input?.body, input?.contentType, 'evidence')];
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
    prepared?: OptimizedImage,
  ): Promise<{ size: number }> {
    validateKey(key);
    if (!key.endsWith('.webp'))
      throw new Error('Las nuevas evidencias requieren extensión WebP.');
    // Nunca confiar en que el consumidor ya llamó al validador.
    const image =
      prepared ?? (await validateEvidenceImages([{ body, contentType }]))[0]!;
    const storedBody = preparedImageBody(image);
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: storedBody,
        ContentType: image.contentType,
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
