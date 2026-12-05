import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';

export interface JournalEntry {
  agent: string;
  kind: string;
  data: unknown;
  ts: number;
  /** The Hedera transaction that carries this entry (or the action's own transaction). */
  txId?: string;
}

/** Append-only record of everything that happened, per epoch: one JSON line per leaf of that epoch's Merkle tree. */
export class Journal {
  constructor(private dir: string) {
    mkdirSync(dir, { recursive: true });
  }

  private file(epoch: number) {
    return `${this.dir}/epoch-${epoch}.jsonl`;
  }

  epoch(n: number): JournalEntry[] {
    const f = this.file(n);
    if (!existsSync(f)) return [];
    return readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as JournalEntry);
  }

  /** Returns the leaf id `e<epoch>-<index>`. */
  append(epoch: number, entry: JournalEntry): string {
    const index = this.epoch(epoch).length;
    appendFileSync(this.file(epoch), JSON.stringify(entry) + '\n');
    return `e${epoch}-${index}`;
  }

  /** Epoch numbers that have a journal, ascending. */
  epochs(): number[] {
    return readdirSync(this.dir).map((f) => /^epoch-(\d+)\.jsonl$/.exec(f)?.[1]).filter((x): x is string => !!x).map(Number).sort((a, b) => a - b);
  }

  entry(leafId: string): JournalEntry | null {
    const m = /^e(\d+)-(\d+)$/.exec(leafId);
    return m ? (this.epoch(Number(m[1]))[Number(m[2])] ?? null) : null;
  }

  sealPath(epoch: number) {
    return `${this.dir}/epoch-${epoch}.seal.json`;
  }
}
