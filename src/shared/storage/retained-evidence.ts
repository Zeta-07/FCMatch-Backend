import { createHash } from 'node:crypto';
import {
  S3Client,
  HeadObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  DeleteObjectCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { Config } from '../config/env.js';
import { ADMIN_EVIDENCE_URL_MAX_TTL_SECONDS } from '../config/evidence-retention.js';

export const RETAINED_EVIDENCE_MAX_BYTES = 6 * 1024 * 1024;

export type RetentionStorageErrorKind =
  | 'not_found'
  | 'precondition_failed'
  | 'forbidden'
  | 'transient'
  | 'invalid'
  | 'uncontrolled';

export class RetentionStorageError extends Error {
  constructor(
    public readonly kind: RetentionStorageErrorKind,
    message = 'Operación de almacenamiento retenido no completada.',
  ) {
    super(message);
  }
}

export interface RetentionSourceMetadata {
  readonly contentType: string;
  readonly size: number;
  readonly etag: string;
}

export interface RetentionSourceRead extends RetentionSourceMetadata {
  readonly body: Buffer;
  readonly sha256: string;
}

export interface RetentionObjectHead {
  readonly size: number;
  readonly contentType: string | null;
  readonly metadata: Record<string, string>;
  readonly etag: string | null;
  readonly tombstone: boolean;
}

export interface RetentionObjectRead extends RetentionObjectHead {
  readonly body: Buffer;
  readonly sha256: string;
}

export interface RetentionSourceExpectation {
  readonly kind: 'avatar' | 'match_evidence';
  readonly contentType?: string | null;
  readonly size?: number | null;
}

export interface RetainedEvidenceStorage {
  readonly origin: string;
  readSource(
    objectKey: string,
    expectation: RetentionSourceExpectation,
  ): Promise<RetentionSourceRead>;
  putFencedCopy(
    objectKey: string,
    body: Buffer,
    contentType: string,
    sha256: string,
  ): Promise<void>;
  readObject(objectKey: string): Promise<RetentionObjectRead | null>;
  headObject(objectKey: string): Promise<RetentionObjectHead | null>;
  fenceObject(objectKey: string): Promise<{ fenced: true }>;
  signGet(
    objectKey: string,
    ttlSeconds: number,
    signingDate: Date,
  ): Promise<{ url: string; expiresAt: string }>;
  close(): void;
}

const AVATAR_KEY = /^avatars\/(?:[a-f0-9]{32}|[a-f0-9-]{36})\.(jpg|png|webp)$/;
const EVIDENCE_KEY = /^evidence\/[a-f0-9]{64}(?:\.webp)?$/;
const RETAINED_KEY = /^admin-retained\/[a-f0-9]{64}$/;
const ALLOWED_IMAGE_TYPES = new Set(['image/webp', 'image/jpeg', 'image/png']);

function classifyS3Error(error: unknown): RetentionStorageError {
  if (error instanceof RetentionStorageError) return error;
  const value = error as {
    name?: string;
    Code?: string;
    code?: string;
    $metadata?: { httpStatusCode?: number };
  };
  const status = value?.$metadata?.httpStatusCode;
  const code = value?.Code ?? value?.code ?? value?.name ?? '';
  if (status === 404 || code === 'NoSuchKey' || code === 'NotFound')
    return new RetentionStorageError('not_found');
  if (
    status === 412 ||
    status === 409 ||
    code === 'PreconditionFailed' ||
    code === 'ConditionalRequestConflict'
  )
    return new RetentionStorageError('precondition_failed');
  if (
    status === 401 ||
    status === 403 ||
    code === 'AccessDenied' ||
    code === 'Forbidden'
  )
    return new RetentionStorageError('forbidden');
  return new RetentionStorageError('transient');
}

function validateSourceKey(kind: 'avatar' | 'match_evidence', key: string) {
  const pattern = kind === 'avatar' ? AVATAR_KEY : EVIDENCE_KEY;
  if (!pattern.test(key))
    throw new RetentionStorageError('invalid', 'Clave de origen no válida.');
}

function validateRetainedKey(key: string) {
  if (!RETAINED_KEY.test(key))
    throw new RetentionStorageError(
      'invalid',
      'Clave de evidencia retenida no válida.',
    );
}

function magicMatches(contentType: string, body: Buffer): boolean {
  if (contentType === 'image/webp') {
    return (
      body.length >= 12 &&
      body.subarray(0, 4).toString('ascii') === 'RIFF' &&
      body.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  if (contentType === 'image/jpeg') {
    return (
      body.length >= 3 &&
      body[0] === 0xff &&
      body[1] === 0xd8 &&
      body[2] === 0xff
    );
  }
  if (contentType === 'image/png') {
    return (
      body.length >= 8 &&
      body[0] === 0x89 &&
      body[1] === 0x50 &&
      body[2] === 0x4e &&
      body[3] === 0x47 &&
      body[4] === 0x0d &&
      body[5] === 0x0a &&
      body[6] === 0x1a &&
      body[7] === 0x0a
    );
  }
  return false;
}

function normalizeMetadata(
  raw: Record<string, string> | undefined,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw ?? {})) {
    result[key.toLowerCase()] = String(value);
  }
  return result;
}

function parseContentLength(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && /^\d+$/.test(value))
    return Number.parseInt(value, 10);
  return 0;
}

export class S3RetainedEvidenceStorage implements RetainedEvidenceStorage {
  private readonly client: S3Client;
  private readonly primaryBucket: string;
  private readonly retentionBucket: string;
  readonly origin: string;

  constructor(config: Config, retentionBucketOverride?: string | null) {
    if (config.STORAGE_PROVIDER === 'disabled')
      throw new Error('Almacenamiento de evidencias deshabilitado.');
    const local = config.STORAGE_PROVIDER === 's3-local';
    this.primaryBucket = local ? config.S3_BUCKET : config.R2_BUCKET;
    this.retentionBucket = retentionBucketOverride ?? this.primaryBucket;
    const endpoint = local
      ? config.S3_ENDPOINT
      : `https://${config.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`;
    this.origin = new URL(endpoint).origin;
    this.client = new S3Client({
      endpoint,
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

  async readSource(
    objectKey: string,
    expectation: RetentionSourceExpectation,
  ): Promise<RetentionSourceRead> {
    validateSourceKey(expectation.kind, objectKey);
    const head = await this.send(() =>
      this.client.send(
        new HeadObjectCommand({
          Bucket: this.primaryBucket,
          Key: objectKey,
        }),
      ),
    );
    const contentType = head.ContentType ?? '';
    const size = parseContentLength(head.ContentLength);
    const etag = head.ETag ?? '';
    if (
      !ALLOWED_IMAGE_TYPES.has(contentType) ||
      size <= 0 ||
      size > RETAINED_EVIDENCE_MAX_BYTES ||
      !etag
    ) {
      throw new RetentionStorageError('invalid');
    }
    if (expectation.contentType && expectation.contentType !== contentType)
      throw new RetentionStorageError('invalid');
    if (expectation.size && expectation.size !== size)
      throw new RetentionStorageError('invalid');
    const object = await this.send(() =>
      this.client.send(
        new GetObjectCommand({
          Bucket: this.primaryBucket,
          Key: objectKey,
          IfMatch: etag,
        }),
      ),
    );
    const bytes = await object.Body?.transformToByteArray();
    if (!bytes) throw new RetentionStorageError('transient');
    const body = Buffer.from(bytes);
    if (body.length !== size || body.length > RETAINED_EVIDENCE_MAX_BYTES)
      throw new RetentionStorageError('invalid');
    if (object.ContentType && object.ContentType !== contentType)
      throw new RetentionStorageError('invalid');
    if (object.ETag && etag && object.ETag !== etag)
      throw new RetentionStorageError('invalid');
    if (!magicMatches(contentType, body))
      throw new RetentionStorageError('invalid');
    return {
      body,
      contentType,
      size,
      etag,
      sha256: createHash('sha256').update(body).digest('hex'),
    };
  }

  async putFencedCopy(
    objectKey: string,
    body: Buffer,
    contentType: string,
    sha256: string,
  ): Promise<void> {
    validateRetainedKey(objectKey);
    if (
      !ALLOWED_IMAGE_TYPES.has(contentType) ||
      body.length <= 0 ||
      body.length > RETAINED_EVIDENCE_MAX_BYTES
    )
      throw new RetentionStorageError('invalid');
    await this.send(() =>
      this.client.send(
        new PutObjectCommand({
          Bucket: this.retentionBucket,
          Key: objectKey,
          Body: body,
          ContentType: contentType,
          CacheControl: 'no-store',
          IfNoneMatch: '*',
          Metadata: {
            'fcmatch-sha256': sha256,
            'fcmatch-retention': 'copy',
          },
        }),
      ),
    );
  }

  async readObject(objectKey: string): Promise<RetentionObjectRead | null> {
    validateRetainedKey(objectKey);
    let object;
    try {
      object = await this.client.send(
        new GetObjectCommand({
          Bucket: this.retentionBucket,
          Key: objectKey,
        }),
      );
    } catch (error) {
      const classified = classifyS3Error(error);
      if (classified.kind === 'not_found') return null;
      throw classified;
    }
    const bytes = await object.Body?.transformToByteArray().catch(() => null);
    if (!bytes) throw new RetentionStorageError('transient');
    if (bytes.length > RETAINED_EVIDENCE_MAX_BYTES)
      throw new RetentionStorageError('invalid');
    const body = Buffer.from(bytes);
    const metadata = normalizeMetadata(object.Metadata);
    return {
      body,
      contentType: object.ContentType ?? null,
      size: body.length,
      metadata,
      etag: object.ETag ?? null,
      tombstone: metadata['fcmatch-retention-tombstone'] === '1',
      sha256: createHash('sha256').update(body).digest('hex'),
    };
  }

  async headObject(objectKey: string): Promise<RetentionObjectHead | null> {
    validateRetainedKey(objectKey);
    let head;
    try {
      head = await this.client.send(
        new HeadObjectCommand({
          Bucket: this.retentionBucket,
          Key: objectKey,
        }),
      );
    } catch (error) {
      const classified = classifyS3Error(error);
      if (classified.kind === 'not_found') return null;
      throw classified;
    }
    const metadata = normalizeMetadata(head.Metadata);
    return {
      size: parseContentLength(head.ContentLength),
      contentType: head.ContentType ?? null,
      metadata,
      etag: head.ETag ?? null,
      tombstone: metadata['fcmatch-retention-tombstone'] === '1',
    };
  }

  async fenceObject(objectKey: string): Promise<{ fenced: true }> {
    validateRetainedKey(objectKey);
    const isValidTombstone = (head: RetentionObjectHead | null): boolean =>
      Boolean(
        head &&
        head.tombstone &&
        head.size === 0 &&
        head.metadata['fcmatch-retention-tombstone'] === '1',
      );
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const existing = await this.headObject(objectKey);
      // Preserva cualquier tombstone válido existente sin borrarlo ni abrir ventanas de carrera.
      if (isValidTombstone(existing)) {
        return { fenced: true };
      }
      if (existing !== null) {
        try {
          await this.client.send(
            new DeleteObjectCommand({
              Bucket: this.retentionBucket,
              Key: objectKey,
            }),
          );
        } catch (error) {
          const classified = classifyS3Error(error);
          if (classified.kind !== 'not_found') throw classified;
        }
      }
      try {
        await this.client.send(
          new PutObjectCommand({
            Bucket: this.retentionBucket,
            Key: objectKey,
            Body: Buffer.alloc(0),
            ContentType: 'application/octet-stream',
            CacheControl: 'no-store',
            IfNoneMatch: '*',
            Metadata: { 'fcmatch-retention-tombstone': '1' },
          }),
        );
      } catch (error) {
        const classified = classifyS3Error(error);
        if (classified.kind === 'precondition_failed') continue;
        throw classified;
      }
      const head = await this.headObject(objectKey);
      if (isValidTombstone(head)) {
        return { fenced: true };
      }
      if (!head) continue;
    }
    throw new RetentionStorageError('uncontrolled');
  }

  async signGet(
    objectKey: string,
    ttlSeconds: number,
    signingDate: Date,
  ): Promise<{ url: string; expiresAt: string }> {
    validateRetainedKey(objectKey);
    if (
      !Number.isInteger(ttlSeconds) ||
      ttlSeconds < 1 ||
      ttlSeconds > ADMIN_EVIDENCE_URL_MAX_TTL_SECONDS
    )
      throw new RetentionStorageError('invalid');
    const referenceMs = Math.floor(signingDate.getTime() / 1000) * 1000;
    const signedAt = new Date(referenceMs);
    const url = await this.send(() =>
      getSignedUrl(
        this.client,
        new GetObjectCommand({
          Bucket: this.retentionBucket,
          Key: objectKey,
          ResponseCacheControl: 'no-store',
          ResponseContentDisposition: 'inline',
        }),
        { expiresIn: ttlSeconds, signingDate: signedAt },
      ),
    );
    return {
      url,
      expiresAt: new Date(referenceMs + ttlSeconds * 1000).toISOString(),
    };
  }

  private async send<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      throw classifyS3Error(error);
    }
  }

  close(): void {
    this.client.destroy();
  }
}

export function createRetainedEvidenceStorage(
  config: Config,
  retentionBucket?: string | null,
): RetainedEvidenceStorage | null {
  if (config.STORAGE_PROVIDER === 'disabled') return null;
  return new S3RetainedEvidenceStorage(config, retentionBucket);
}
