import type { Config } from './env.js';

export const ADMIN_EVIDENCE_URL_MAX_TTL_SECONDS = 60;
export const ADMIN_RECENT_AUTH_SECONDS = 900;
export const ADMIN_RETENTION_MAX_TTL_SECONDS = 2_592_000;
export const DEFAULT_RETENTION_CONFIG_VERSION = 'synthetic-v1';

export interface EvidenceRetentionConfig {
  readonly captureEnabled: boolean;
  readonly accessEnabled: boolean;
  readonly retentionSeconds: number | null;
  readonly retentionConfigVersion: string;
  readonly purgeJournalPath: string | null;
  readonly purgeCheckpointPath: string | null;
  readonly retentionBucket: string | null;
  readonly copyMaxAttempts: number;
  readonly copyLeaseSeconds: number;
  readonly workerBatchSize: number;
}

function parseBoolean(
  source: NodeJS.ProcessEnv,
  key: string,
  fallback: boolean,
): boolean {
  const raw = source[key];
  if (raw === undefined || raw.trim() === '') return fallback;
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'true') return true;
  if (normalized === 'false') return false;
  throw new Error(`Configuración inválida: ${key}`);
}

function parseOptionalTtl(
  source: NodeJS.ProcessEnv,
  key: string,
): number | null {
  const raw = source[key];
  if (raw === undefined || raw.trim() === '') return null;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) throw new Error(`Configuración inválida: ${key}`);
  const value = Number.parseInt(trimmed, 10);
  if (
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value > ADMIN_RETENTION_MAX_TTL_SECONDS
  ) {
    throw new Error(`Configuración inválida: ${key}`);
  }
  return value;
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

function parseOptionalPath(
  source: NodeJS.ProcessEnv,
  key: string,
): string | null {
  const raw = source[key];
  if (raw === undefined || raw.trim() === '') return null;
  const trimmed = raw.trim();
  if (
    trimmed.length > 500 ||
    hasControlCharacter(trimmed) ||
    trimmed.includes('..')
  ) {
    throw new Error(`Configuración inválida: ${key}`);
  }
  return trimmed;
}

function parseOptionalBucket(
  source: NodeJS.ProcessEnv,
  key: string,
): string | null {
  const raw = source[key];
  if (raw === undefined || raw.trim() === '') return null;
  const trimmed = raw.trim();
  if (!/^[a-z0-9][a-z0-9-]{2,62}$/.test(trimmed)) {
    throw new Error(`Configuración inválida: ${key}`);
  }
  return trimmed;
}

export function loadEvidenceRetentionConfig(
  config: Config,
  source: NodeJS.ProcessEnv = process.env,
): EvidenceRetentionConfig {
  const captureEnabled = parseBoolean(
    source,
    'ADMIN_RETENTION_CAPTURE_ENABLED',
    false,
  );
  const accessEnabled = parseBoolean(
    source,
    'ADMIN_RETENTION_ACCESS_ENABLED',
    false,
  );
  const retentionSeconds = parseOptionalTtl(
    source,
    'ADMIN_RETENTION_TTL_SECONDS',
  );
  const purgeJournalPath = parseOptionalPath(
    source,
    'ADMIN_RETENTION_JOURNAL_PATH',
  );
  const purgeCheckpointPath = parseOptionalPath(
    source,
    'ADMIN_RETENTION_CHECKPOINT_PATH',
  );
  const retentionBucket = parseOptionalBucket(source, 'ADMIN_RETENTION_BUCKET');
  const rawVersion = source['ADMIN_RETENTION_CONFIG_VERSION'];
  const retentionConfigVersion =
    rawVersion === undefined || rawVersion.trim() === ''
      ? DEFAULT_RETENTION_CONFIG_VERSION
      : rawVersion.trim();
  if (
    retentionConfigVersion.length > 64 ||
    !/^[a-z0-9][a-z0-9._-]*$/.test(retentionConfigVersion)
  ) {
    throw new Error('Configuración inválida: ADMIN_RETENTION_CONFIG_VERSION');
  }

  if (captureEnabled || accessEnabled) {
    if (config.NODE_ENV !== 'test') {
      throw new Error(
        'La retención sintética de evidencias solo puede habilitarse en entornos de prueba aislados.',
      );
    }
    if (config.STORAGE_PROVIDER === 'disabled') {
      throw new Error(
        'La retención sintética requiere almacenamiento privado configurado.',
      );
    }
    if (!purgeJournalPath) {
      throw new Error(
        'La retención sintética requiere ADMIN_RETENTION_JOURNAL_PATH.',
      );
    }
    if (captureEnabled && retentionSeconds === null) {
      throw new Error(
        'La captura sintética requiere ADMIN_RETENTION_TTL_SECONDS explícito.',
      );
    }
    if (
      retentionBucket &&
      config.STORAGE_PROVIDER === 's3-local' &&
      retentionBucket === config.S3_BUCKET
    ) {
      // Mismo bucket es válido; el prefijo dedicado mantiene el aislamiento lógico.
    }
  }

  return {
    captureEnabled,
    accessEnabled,
    retentionSeconds,
    retentionConfigVersion,
    purgeJournalPath,
    purgeCheckpointPath,
    retentionBucket,
    copyMaxAttempts: 4,
    copyLeaseSeconds: 30,
    workerBatchSize: 20,
  };
}

export interface EvidenceUrlTtlInput {
  readonly nowMs: number;
  readonly accessTokenExpiresAtMs: number;
  readonly sessionExpiresAtMs: number;
  readonly idleExpiresAtMs: number;
  readonly recentAuthAtMs: number | null;
  readonly retentionExpiresAtMs: number;
  readonly maxSeconds?: number;
}

export function computeEvidenceUrlTtlSeconds(
  input: EvidenceUrlTtlInput,
): number {
  if (!Number.isFinite(input.nowMs)) return 0;
  const referenceSecond = Math.floor(input.nowMs / 1000);
  const remaining = (expiresAtMs: number): number => {
    if (!Number.isFinite(expiresAtMs)) return 0;
    return Math.floor(expiresAtMs / 1000) - referenceSecond;
  };
  const limits = [
    input.maxSeconds ?? ADMIN_EVIDENCE_URL_MAX_TTL_SECONDS,
    remaining(input.accessTokenExpiresAtMs),
    remaining(input.sessionExpiresAtMs),
    remaining(input.idleExpiresAtMs),
    input.recentAuthAtMs === null
      ? 0
      : floorExpiry(input.recentAuthAtMs + ADMIN_RECENT_AUTH_SECONDS * 1000) /
          1000 -
        referenceSecond,
    remaining(input.retentionExpiresAtMs),
  ];
  const seconds = Math.min(...limits);
  if (!Number.isFinite(seconds) || seconds <= 0) return 0;
  const whole = Math.floor(seconds);
  const urlExpiresAtMs = (referenceSecond + whole) * 1000;
  // Garantiza al menos 1 segundo completo de vigencia útil tras redondear signingDate a segundos.
  if (urlExpiresAtMs - input.nowMs < 1000) return 0;
  return whole;
}

function floorExpiry(expiresAtMs: number): number {
  return Math.floor(expiresAtMs / 1000) * 1000;
}
