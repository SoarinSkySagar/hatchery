/**
 * One database write. `key` names the row a whole-row write replaces (a document, a key): a newer write of the same row
 * supersedes a waiting one, so an outage queues at most one copy of each document. Writes without a key (journal
 * entries, seals) all run.
 */
export interface QueuedWrite {
  desc: string;
  key?: string;
  run(): Promise<void>;
}

export interface WriteQueueOptions {
  /** Shown in logs and failures (the scope). */
  name: string;
  /** Runs before every write (e.g. make sure the scope's lock is held); its errors count like the write's. */
  before?: () => Promise<void>;
  log?: (line: string) => void;
  /** First retry delay, doubled per attempt up to maxMs. */
  baseMs?: number;
  maxMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

const SQLSTATE = /^[0-9A-Z]{5}$/;
/** Connection trouble, server restarts, resource limits, conflicts: worth retrying. */
const TRANSIENT_CLASSES = ['08', '53', '57', '40', '55', '58'];

/**
 * Worth retrying: network errors and Postgres errors of the connection, resource, operator, conflict and lock classes.
 * Not worth it: data and constraint errors (the same write fails again) and programming errors.
 */
export function isTransient(e: unknown): boolean {
  if (e instanceof TypeError || e instanceof RangeError || e instanceof SyntaxError) return false;
  const code = (e as { code?: unknown })?.code;
  if (typeof code === 'string' && SQLSTATE.test(code)) return TRANSIENT_CLASSES.includes(code.slice(0, 2));
  return true;
}

/** An error's message without its stack or any row detail (pg puts row values in `detail`, which is never shown). */
export const errText = (e: unknown): string => String((e as Error)?.message ?? e).slice(0, 200);

interface Item extends QueuedWrite {
  started: boolean;
  done: Array<(ok: boolean) => void>;
}

/**
 * One scope's database writes, run one at a time in the order they were queued. A transient failure is retried with
 * backoff (forever, until close); a permanent one is logged, kept in `failures` and skipped. Nothing is dropped
 * silently: every write's promise resolves true (written) or false (logged and kept in `failures`).
 */
export class WriteQueue {
  readonly failures: string[] = [];
  private items: Item[] = [];
  private running = false;
  private closed = false;
  private idlers: Array<() => void> = [];
  private readonly log: (line: string) => void;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private opts: WriteQueueOptions) {
    this.log = opts.log ?? ((l) => console.error(l));
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  pending(): number {
    return this.items.length;
  }

  push(w: QueuedWrite): Promise<boolean> {
    if (this.closed) return Promise.resolve(this.fail(`${this.opts.name}: ${w.desc} not written: the store is closed`));
    return new Promise<boolean>((resolve) => {
      const done: Array<(ok: boolean) => void> = [resolve];
      // The newer value of a row supersedes a waiting older one and takes its place at the tail: a row's write only
      // ever moves later, so whatever was queued before it (e.g. a key the tree refers to) still lands first.
      const older = w.key === undefined ? -1 : this.items.findIndex((it) => !it.started && it.key === w.key);
      if (older >= 0) done.unshift(...this.items.splice(older, 1)[0]!.done);
      this.items.push({ ...w, started: false, done });
      void this.drain();
    });
  }

  /** Resolves when nothing is queued or running. */
  idle(): Promise<void> {
    if (!this.items.length && !this.running) return Promise.resolve();
    return new Promise((r) => this.idlers.push(r));
  }

  /** Stop retrying. Writes still queued are reported (log and `failures`) and resolve false. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (!this.running) this.abandon();
  }

  private fail(msg: string): false {
    this.failures.push(msg);
    if (this.failures.length > 100) this.failures.shift();
    this.log(`[db] ${msg}`);
    return false;
  }

  private abandon() {
    for (const it of this.items.splice(0)) {
      this.fail(`${this.opts.name}: ${it.desc} not written: the store closed before the database took it`);
      it.done.forEach((d) => d(false));
    }
    this.wake();
  }

  private wake() {
    for (const r of this.idlers.splice(0)) r();
  }

  private async drain() {
    if (this.running) return;
    this.running = true;
    const base = this.opts.baseMs ?? 250;
    const max = this.opts.maxMs ?? 30_000;
    while (this.items.length && !this.closed) {
      const it = this.items[0]!;
      it.started = true;
      let ok = false;
      for (let attempt = 1; !this.closed; attempt++) {
        try {
          await this.opts.before?.();
          await it.run();
          ok = true;
          break;
        } catch (e) {
          if (!isTransient(e)) {
            this.fail(`${this.opts.name}: ${it.desc} failed: ${errText(e)}`);
            break;
          }
          const wait = Math.min(max, base * 2 ** (attempt - 1));
          if ((attempt & (attempt - 1)) === 0) this.log(`[db] ${this.opts.name}: ${it.desc} failed (attempt ${attempt}), retrying in ${wait} ms: ${errText(e)}`);
          await this.sleep(wait);
        }
      }
      if (!ok && this.closed) {
        this.running = false;
        this.abandon();
        return;
      }
      this.items.shift();
      it.done.forEach((d) => d(ok));
    }
    this.running = false;
    if (this.closed) this.abandon();
    else this.wake();
  }
}
