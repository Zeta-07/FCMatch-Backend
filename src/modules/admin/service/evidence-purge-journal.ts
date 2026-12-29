import { createHash } from 'node:crypto';
import { mkdir, open, readFile } from 'node:fs/promises';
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

export type PurgeJournalReadResult =
  | { readonly ok: true; readonly entries: PurgeJournalEntry[] }
  | { readonly ok: false; readonly reason: string };

const GENESIS = 'GENESIS';

function entryHash(previousHash: string, payload: PurgeJournalPayload): string {
  return createHash('sha256')
    .update(previousHash)
    .update('\n')
    .update(JSON.stringify(payload))
    .digest('hex');
}

export class FilePurgeJournal {
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly path: string) {}

  async append(payload: PurgeJournalPayload): Promise<PurgeJournalEntry> {
    if (!validPayload(payload)) {
      throw new Error('Entrada de registro de purgas inválida.');
    }
    let created: PurgeJournalEntry | undefined;
    const work = this.queue.then(async () => {
      const current = await this.readResult();
      if (!current.ok && current.reason !== 'missing') {
        throw new Error(`Registro de purgas no utilizable: ${current.reason}`);
      }
      const entries = current.ok ? current.entries : [];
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
      created = entry;
    });
    this.queue = work.then(
      () => undefined,
      () => undefined,
    );
    await work;
    return created!;
  }

  async readAll(): Promise<PurgeJournalReadResult> {
    await this.queue;
    return this.readResult();
  }

  private async readResult(): Promise<PurgeJournalReadResult> {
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
    if (raw.length === 0) return { ok: true, entries: [] };
    const lines = raw.split('\n');
    if (lines[lines.length - 1] !== '') {
      return { ok: false, reason: 'truncated' };
    }
    lines.pop();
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
        entry.hash !==
          entryHash(previousHash, entry.payload as PurgeJournalPayload)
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
