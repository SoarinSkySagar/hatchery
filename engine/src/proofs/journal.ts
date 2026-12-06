import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import type { Hex } from 'viem';
import { dbScopeOf } from '../db/install';

export interface JournalEntry {
  agent: string;
  kind: string;
  data: unknown;
  ts: number;
  /** The Hedera transaction that carries this entry (or the action's own transaction). */
  txId?: string;
}

/** An epoch's Merkle root as the notary anchored it. */
export interface Seal {
  epoch: number;
  root: Hex;
  leaves: number;
  hcsTx: string;
  sealedAt: number;
}

/** Where a journal lives: files (default) or the database (DATABASE_URL mode, see db/install.ts). */
export interface JournalBackend {
  /** An epoch's entries, synchronously (the database keeps the current and recent unsealed epochs in memory). */
  epoch(n: number): JournalEntry[];
  append(epoch: number, entry: JournalEntry): string;
  epochs(): number[];
  /** How many entries an epoch has. */
  count(n: number): number;
  /** Any epoch's entries (the database reads older epochs on demand). */
  readEpoch(n: number): Promise<JournalEntry[]>;
  readSeal(epoch: number): Promise<Seal | null>;
  writeSeal(seal: Seal): Promise<void>;
}

function fileJournal(dir: string): JournalBackend {
  mkdirSync(dir, { recursive: true });
  const file = (epoch: number) => `${dir}/epoch-${epoch}.jsonl`;
  const sealFile = (epoch: number) => `${dir}/epoch-${epoch}.seal.json`;
  const epoch = (n: number): JournalEntry[] => {
    const f = file(n);
    if (!existsSync(f)) return [];
    return readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as JournalEntry);
  };
  return {
    epoch,
    append: (n, entry) => {
      const index = epoch(n).length;
      appendFileSync(file(n), JSON.stringify(entry) + '\n');
      return `e${n}-${index}`;
    },
    epochs: () => readdirSync(dir).map((f) => /^epoch-(\d+)\.jsonl$/.exec(f)?.[1]).filter((x): x is string => !!x).map(Number).sort((a, b) => a - b),
    count: (n) => epoch(n).length,
    readEpoch: async (n) => epoch(n),
    readSeal: async (n) => (existsSync(sealFile(n)) ? (JSON.parse(readFileSync(sealFile(n), 'utf8')) as Seal) : null),
    writeSeal: async (seal) => writeFileSync(sealFile(seal.epoch), JSON.stringify(seal, null, 2)),
  };
}

/** Append-only record of everything that happened, per epoch: one JSON line per leaf of that epoch's Merkle tree. */
export class Journal {
  private b: JournalBackend;

  constructor(private dir: string) {
    const db = basename(dir) === 'journal' ? dbScopeOf(dirname(dir)) : null;
    this.b = db ? db.state.journal(db.scope) : fileJournal(dir);
  }

  epoch(n: number): JournalEntry[] {
    return this.b.epoch(n);
  }

  /** Returns the leaf id `e<epoch>-<index>`. */
  append(epoch: number, entry: JournalEntry): string {
    return this.b.append(epoch, entry);
  }

  /** Epoch numbers that have a journal, ascending. */
  epochs(): number[] {
    return this.b.epochs();
  }

  /** How many entries (leaves) an epoch has. */
  count(n: number): number {
    return this.b.count(n);
  }

  entry(leafId: string): JournalEntry | null {
    const m = /^e(\d+)-(\d+)$/.exec(leafId);
    return m ? (this.epoch(Number(m[1]))[Number(m[2])] ?? null) : null;
  }

  /** Any epoch's entries, including old ones the database does not keep in memory. */
  readEpoch(n: number): Promise<JournalEntry[]> {
    return this.b.readEpoch(n);
  }

  readSeal(epoch: number): Promise<Seal | null> {
    return this.b.readSeal(epoch);
  }

  writeSeal(seal: Seal): Promise<void> {
    return this.b.writeSeal(seal);
  }

  /** The seal's file (file mode). */
  sealPath(epoch: number) {
    return `${this.dir}/epoch-${epoch}.seal.json`;
  }
}
