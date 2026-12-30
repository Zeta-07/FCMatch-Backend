/* global process */
import {
  createHash,
  createHmac,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import { mkdir, open, readFile, rename, rm, stat } from 'node:fs/promises';
import { dirname } from 'node:path';

export type PurgeJournalPayload =
  | {
      readonly type: 'attempt_fenced';
      readonly evidenceId: string;
      readonly attemptId: string;
      readonly store: string;
      readonly objectKey: string;
      readonly reason: string;
      readonly recordedAt: string;
    }
  | {
      readonly type: 'evidence_purged';
      readonly evidenceId: string;
      readonly caseId: string;
      readonly reason: string;
      readonly purgedAt: string;
      readonly recordedAt: string;
    };

export interface PurgeJournalEntry {
  readonly seq: number;
  readonly previousHash: string;
  readonly payload: PurgeJournalPayload;
  readonly hash: string;
}

export interface PurgeJournalCheckpoint {
  readonly version: 1;
  readonly seq: number;
  readonly headHash: string;
  readonly updatedAt: string;
  readonly mac: string;
}

export interface PurgeJournalExpectedAnchor {
  readonly minSeq: number;
  readonly headHash: string;
}

export type PurgeJournalReadResult =
  | {
      readonly ok: true;
      readonly entries: PurgeJournalEntry[];
      readonly headSeq: number;
      readonly headHash: string;
      readonly checkpoint: PurgeJournalCheckpoint;
    }
  | { readonly ok: false; readonly reason: string };

export type PurgeJournalCheckpointResult =
  | { readonly ok: true; readonly checkpoint: PurgeJournalCheckpoint }
  | { readonly ok: false; readonly reason: string };

export interface FilePurgeJournalOptions {
  readonly checkpointSecret: string;
  readonly checkpointPath?: string | null;
  readonly lockTimeoutMs?: number;
  readonly staleLockMs?: number;
}

const GENESIS = 'GENESIS';
const CHECKPOINT_DOMAIN = 'fcmatch-purge-checkpoint:v1';
const DEFAULT_LOCK_TIMEOUT_MS = 5_000;
const DEFAULT_STALE_LOCK_MS = 30_000;

export function derivePurgeJournalSecret(recoverySecret: string): string {
  if (!recoverySecret || recoverySecret.length < 32) {
    throw new Error(
      'Secreto insuficiente para autenticar el registro de purgas.',
    );
  }
  return createHmac('sha256', recoverySecret)
    .update('fcmatch:admin-purge-journal-mac:v1')
    .digest('hex');
}

function entryHash(previousHash: string, payload: PurgeJournalPayload): string {
  return createHash('sha256')
    .update(previousHash)
    .update('\n')
    .update(JSON.stringify(payload))
    .digest('hex');
}

function checkpointMac(secret: string, seq: number, headHash: string): string {
  return createHmac('sha256', secret)
    .update(`${CHECKPOINT_DOMAIN}\n${seq}\n${headHash}`)
    .digest('hex');
}

function safeHexEqual(a: string, b: string): boolean {
  if (!/^[a-f0-9]{64}$/.test(a) || !/^[a-f0-9]{64}$/.test(b)) return false;
  return timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

function logicalEventKey(payload: PurgeJournalPayload): string {
  if (payload.type === 'attempt_fenced') {
    return `attempt_fenced:${payload.evidenceId}:${payload.attemptId}:${payload.objectKey}`;
  }
  return `evidence_purged:${payload.evidenceId}:${payload.caseId}`;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class FilePurgeJournal {
  private queue: Promise<void> = Promise.resolve();
  readonly checkpointPath: string;
  private readonly lockPath: string;
  private readonly checkpointSecret: string;
  private readonly lockTimeoutMs: number;
  private readonly staleLockMs: number;

  constructor(
    readonly path: string,
    options: FilePurgeJournalOptions,
  ) {
    if (!options?.checkpointSecret || options.checkpointSecret.length < 32) {
      throw new Error(
        'FilePurgeJournal requiere un secreto criptográfico para autenticar el checkpoint.',
      );
    }
    this.checkpointSecret = options.checkpointSecret;
    this.checkpointPath = options.checkpointPath || `${path}.checkpoint.json`;
    this.lockPath = `${path}.lock`;
    this.lockTimeoutMs = options.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS;
    this.staleLockMs = options.staleLockMs ?? DEFAULT_STALE_LOCK_MS;
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(() => this.withCrossProcessLock(work));
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async withCrossProcessLock<T>(work: () => Promise<T>): Promise<T> {
    await mkdir(dirname(this.lockPath), { recursive: true });
    const deadline = Date.now() + this.lockTimeoutMs;
    const owner = JSON.stringify({
      pid: process.pid,
      token: randomUUID(),
      createdAt: Date.now(),
    });
    let acquired = false;
    while (!acquired) {
      try {
        const handle = await open(this.lockPath, 'wx');
        try {
          await handle.writeFile(owner, 'utf8');
          await handle.sync();
        } finally {
          await handle.close();
        }
        acquired = true;
      } catch (error) {
        const code = (error as { code?: string }).code;
        const transientLockContention =
          code === 'EEXIST' ||
          (process.platform === 'win32' &&
            (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES'));
        if (!transientLockContention) throw error;
        if (code === 'EEXIST') {
          try {
            const info = await stat(this.lockPath);
            if (Date.now() - info.mtimeMs > this.staleLockMs) {
              await rm(this.lockPath, { force: true });
              continue;
            }
          } catch {
            // Lock file disappeared between EEXIST and stat; retry immediately.
            continue;
          }
        }
        if (Date.now() >= deadline) {
          throw new Error(
            'Tiempo agotado esperando el bloqueo del registro de purgas.',
            { cause: error },
          );
        }
        await delay(25);
      }
    }
    try {
      return await work();
    } finally {
      await rm(this.lockPath, { force: true }).catch(() => undefined);
    }
  }

  private async writeCheckpointAtomic(
    seq: number,
    headHash: string,
  ): Promise<PurgeJournalCheckpoint> {
    const checkpoint: PurgeJournalCheckpoint = {
      version: 1,
      seq,
      headHash,
      updatedAt: new Date().toISOString(),
      mac: checkpointMac(this.checkpointSecret, seq, headHash),
    };
    await mkdir(dirname(this.checkpointPath), { recursive: true });
    const tempPath = `${this.checkpointPath}.${randomUUID()}.tmp`;
    const handle = await open(tempPath, 'wx');
    try {
      await handle.writeFile(`${JSON.stringify(checkpoint)}\n`, 'utf8');
      await handle.sync();
    } catch (error) {
      await handle.close().catch(() => undefined);
      await rm(tempPath, { force: true }).catch(() => undefined);
      throw error;
    }
    await handle.close();
    try {
      await rename(tempPath, this.checkpointPath);
    } catch (error) {
      await rm(tempPath, { force: true }).catch(() => undefined);
      throw error;
    }
    return checkpoint;
  }

  private async readCheckpointRaw(): Promise<PurgeJournalCheckpointResult> {
    let raw: string;
    try {
      raw = await readFile(this.checkpointPath, 'utf8');
    } catch (error) {
      const code = (error as { code?: string }).code;
      return {
        ok: false,
        reason:
          code === 'ENOENT' ? 'checkpoint_missing' : 'checkpoint_unreadable',
      };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { ok: false, reason: 'checkpoint_malformed' };
    }
    if (!parsed || typeof parsed !== 'object') {
      return { ok: false, reason: 'checkpoint_malformed' };
    }
    const candidate = parsed as Partial<PurgeJournalCheckpoint>;
    if (
      candidate.version !== 1 ||
      typeof candidate.seq !== 'number' ||
      !Number.isInteger(candidate.seq) ||
      candidate.seq < 1 ||
      typeof candidate.headHash !== 'string' ||
      !/^[a-f0-9]{64}$/.test(candidate.headHash) ||
      typeof candidate.updatedAt !== 'string' ||
      typeof candidate.mac !== 'string'
    ) {
      return { ok: false, reason: 'checkpoint_malformed' };
    }
    const expectedMac = checkpointMac(
      this.checkpointSecret,
      candidate.seq,
      candidate.headHash,
    );
    if (!safeHexEqual(candidate.mac, expectedMac)) {
      return { ok: false, reason: 'checkpoint_invalid_mac' };
    }
    return {
      ok: true,
      checkpoint: {
        version: 1,
        seq: candidate.seq,
        headHash: candidate.headHash,
        updatedAt: candidate.updatedAt,
        mac: candidate.mac,
      },
    };
  }

  private async readEntriesRaw(): Promise<
    | { readonly ok: true; readonly entries: PurgeJournalEntry[] }
    | { readonly ok: false; readonly reason: string }
  > {
    let raw: string;
    try {
      raw = await readFile(this.path, 'utf8');
    } catch (error) {
      const code = (error as { code?: string }).code;
      return {
        ok: false,
        reason: code === 'ENOENT' ? 'missing' : 'unreadable',
      };
    }
    if (raw.length === 0) return { ok: false, reason: 'empty' };
    const lines = raw.split('\n');
    if (lines[lines.length - 1] !== '') {
      return { ok: false, reason: 'truncated' };
    }
    lines.pop();
    if (lines.length === 0) return { ok: false, reason: 'empty' };
    const entries: PurgeJournalEntry[] = [];
    let previousHash = GENESIS;
    let expectedSeq = 1;
    for (const line of lines) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        return { ok: false, reason: 'malformed' };
      }
      if (!parsed || typeof parsed !== 'object') {
        return { ok: false, reason: 'malformed' };
      }
      const entry = parsed as Partial<PurgeJournalEntry>;
      if (
        entry.seq !== expectedSeq ||
        entry.previousHash !== previousHash ||
        !entry.payload ||
        typeof entry.payload !== 'object'
      ) {
        return { ok: false, reason: 'broken_chain' };
      }
      if (
        typeof entry.hash !== 'string' ||
        !safeHexEqual(
          entry.hash,
          entryHash(previousHash, entry.payload as PurgeJournalPayload),
        )
      ) {
        return { ok: false, reason: 'invalid_hash' };
      }
      if (!validPayload(entry.payload)) {
        return { ok: false, reason: 'invalid_entry' };
      }
      entries.push({
        seq: entry.seq,
        previousHash: entry.previousHash,
        payload: entry.payload,
        hash: entry.hash,
      });
      previousHash = entry.hash;
      expectedSeq += 1;
    }
    return { ok: true, entries };
  }

  private async verifyStateLocked(options?: {
    readonly allowRecoverSingleInterruptedAppend?: boolean;
    readonly expectedAnchor?: PurgeJournalExpectedAnchor;
  }): Promise<PurgeJournalReadResult> {
    const rawEntries = await this.readEntriesRaw();
    const rawCheckpoint = await this.readCheckpointRaw();

    if (!rawEntries.ok) {
      if (rawEntries.reason === 'missing' && rawCheckpoint.ok) {
        return { ok: false, reason: 'truncated_against_checkpoint' };
      }
      return rawEntries;
    }

    const entries = rawEntries.entries;
    const last = entries[entries.length - 1]!;
    let checkpoint: PurgeJournalCheckpoint;

    if (!rawCheckpoint.ok) {
      if (
        rawCheckpoint.reason === 'checkpoint_missing' &&
        options?.allowRecoverSingleInterruptedAppend &&
        entries.length === 1
      ) {
        // Recuperación acotada: caída exactamente entre el primer fsync del journal
        // y el rename atómico del primer checkpoint.
        checkpoint = await this.writeCheckpointAtomic(last.seq, last.hash);
      } else {
        return rawCheckpoint;
      }
    } else {
      checkpoint = rawCheckpoint.checkpoint;
      if (last.seq < checkpoint.seq) {
        return { ok: false, reason: 'truncated_against_checkpoint' };
      }
      if (last.seq === checkpoint.seq) {
        if (!safeHexEqual(last.hash, checkpoint.headHash)) {
          return { ok: false, reason: 'checkpoint_mismatch' };
        }
      } else if (last.seq === checkpoint.seq + 1) {
        const previous = entries[checkpoint.seq - 1];
        if (!previous || !safeHexEqual(previous.hash, checkpoint.headHash)) {
          return { ok: false, reason: 'checkpoint_mismatch' };
        }
        if (options?.allowRecoverSingleInterruptedAppend) {
          // Caída exactamente entre fsync del último registro del journal y rename del checkpoint.
          checkpoint = await this.writeCheckpointAtomic(last.seq, last.hash);
        } else {
          // En verificación de restauración, cualquier divergencia entre journal y checkpoint
          // se trata como ambigua y falla cerrado.
          return { ok: false, reason: 'checkpoint_ambiguous' };
        }
      } else {
        return { ok: false, reason: 'checkpoint_mismatch' };
      }
    }

    if (options?.expectedAnchor) {
      const { minSeq, headHash } = options.expectedAnchor;
      if (
        !Number.isInteger(minSeq) ||
        minSeq < 1 ||
        !/^[a-f0-9]{64}$/.test(headHash)
      ) {
        return { ok: false, reason: 'invalid_expected_anchor' };
      }
      if (last.seq < minSeq) {
        return { ok: false, reason: 'checkpoint_obsolete' };
      }
      if (!safeHexEqual(last.hash, headHash)) {
        return { ok: false, reason: 'checkpoint_head_mismatch' };
      }
    }

    return {
      ok: true,
      entries,
      headSeq: last.seq,
      headHash: last.hash,
      checkpoint,
    };
  }

  async append(payload: PurgeJournalPayload): Promise<PurgeJournalEntry> {
    if (!validPayload(payload)) {
      throw new Error('Entrada de registro de purgas inválida.');
    }
    return this.enqueue(async () => {
      const rawEntries = await this.readEntriesRaw();
      const rawCheckpoint = await this.readCheckpointRaw();
      let entries: PurgeJournalEntry[];

      if (!rawEntries.ok) {
        if (
          rawEntries.reason === 'missing' &&
          !rawCheckpoint.ok &&
          rawCheckpoint.reason === 'checkpoint_missing'
        ) {
          entries = [];
        } else {
          const reason =
            rawEntries.reason === 'missing' && rawCheckpoint.ok
              ? 'truncated_against_checkpoint'
              : rawEntries.reason;
          throw new Error(`Registro de purgas no utilizable: ${reason}`);
        }
      } else {
        const verified = await this.verifyStateLocked({
          allowRecoverSingleInterruptedAppend: true,
        });
        if (!verified.ok) {
          throw new Error(
            `Registro de purgas no utilizable: ${verified.reason}`,
          );
        }
        entries = verified.entries;
      }

      // Idempotencia por evento lógico: evita duplicados tras reintentos o caídas.
      const targetKey = logicalEventKey(payload);
      const existing = entries.find(
        (item) => logicalEventKey(item.payload) === targetKey,
      );
      if (existing) {
        return existing;
      }

      const last = entries[entries.length - 1];
      const seq = (last?.seq ?? 0) + 1;
      const previousHash = last?.hash ?? GENESIS;
      const entry: PurgeJournalEntry = {
        seq,
        previousHash,
        payload,
        hash: entryHash(previousHash, payload),
      };
      await mkdir(dirname(this.path), { recursive: true });
      const handle = await open(this.path, 'a');
      try {
        await handle.appendFile(`${JSON.stringify(entry)}\n`, 'utf8');
        await handle.sync();
      } finally {
        await handle.close();
      }
      await this.writeCheckpointAtomic(entry.seq, entry.hash);
      return entry;
    });
  }

  async readCheckpoint(): Promise<PurgeJournalCheckpointResult> {
    return this.enqueue(() => this.readCheckpointRaw());
  }

  async readAll(
    expectedAnchor?: PurgeJournalExpectedAnchor,
  ): Promise<PurgeJournalReadResult> {
    return this.enqueue(() =>
      this.verifyStateLocked({
        allowRecoverSingleInterruptedAppend: false,
        ...(expectedAnchor ? { expectedAnchor } : {}),
      }),
    );
  }
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 300;
}

function isUuid(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      value,
    )
  );
}

function validPayload(value: unknown): value is PurgeJournalPayload {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  if (record['type'] === 'attempt_fenced') {
    return (
      isUuid(record['evidenceId']) &&
      isUuid(record['attemptId']) &&
      record['store'] === 'retention' &&
      typeof record['objectKey'] === 'string' &&
      /^admin-retained\/[a-f0-9]{64}$/.test(record['objectKey']) &&
      nonEmptyString(record['reason']) &&
      nonEmptyString(record['recordedAt'])
    );
  }
  if (record['type'] === 'evidence_purged') {
    return (
      isUuid(record['evidenceId']) &&
      isUuid(record['caseId']) &&
      nonEmptyString(record['reason']) &&
      nonEmptyString(record['purgedAt']) &&
      nonEmptyString(record['recordedAt'])
    );
  }
  return false;
}
