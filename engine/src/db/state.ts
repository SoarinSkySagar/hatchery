import pg from 'pg';
import type { JournalBackend, JournalEntry, Seal } from '../proofs/journal';
import { openSecret, parseKeySecret, sealSecret } from './crypto';
import { lockUrl, pgConfig } from './pg';
import { errText, WriteQueue } from './queue';
import { LOCK_NS, migrate } from './schema';

export const PLATFORM_SCOPE = 'platform';
export const userScope = (username: string) => `user:${username}`;

export interface DbStateOptions {
  /** DATABASE_URL (a Neon pooled URL with sslmode=require works). */
  url: string;
  /** KEY_ENCRYPTION_SECRET: 64 hex characters. */
  secret: string | undefined;
  log?: (line: string) => void;
  /**
   * How long to wait for the platform lock when another platform holds it (default 0: refuse at once). A zero-downtime
   * redeploy starts the new instance while the old one still runs; waiting lets the old one stop and release it.
   */
  waitForLockMs?: number;
  /** Delay between lock attempts while waiting (default 5000). */
  lockRetryMs?: number;
  /** Called on each failed attempt while waiting (attempt number). */
  onLockWait?: (attempt: number) => void;
  /** Unsealed epochs older than `current - window` are not kept in memory (default 8). */
  window?: number;
  /** Write retries (tests). */
  baseMs?: number;
  maxMs?: number;
}

interface ScopeMem {
  /** JSON text per document key (parsed on every read, like a file). */
  docs: Map<string, string>;
  /** Decrypted secrets (agent keys, the rater key). */
  secrets: Map<string, string>;
  /** Epochs held in memory: their entries as JSON text, in leaf order. */
  lines: Map<number, string[]>;
  /** Next leaf index of every epoch that has entries (in memory or not). */
  counts: Map<number, number>;
  sealed: Set<number>;
  /** The most recent seals (the rest are read from the database). */
  seals: Map<number, Seal>;
  current: number;
  locked: boolean;
  /** Set when another process holds the scope's lock at start: the scope is not served. */
  refused?: string;
  queue: WriteQueue;
}

const RECENT_SEALS = 16;

/**
 * The platform's state in Postgres with an in-memory copy (DATABASE_URL mode). Reads are synchronous from memory; every
 * write updates memory and is queued to the database in order (one queue per scope, retried with backoff, flushed on a
 * graceful stop). At open it creates the tables, takes the platform's advisory lock (refusing to start when another
 * platform holds it), then takes each user scope's lock and loads what the engines need: documents, keys, and the
 * journal of the current epoch and of the recent unsealed ones. Older epochs and seals are read on demand.
 */
export class DbState {
  private scopes = new Map<string, ScopeMem>();
  private pool: pg.Pool;
  private lockClient: pg.Client | null = null;
  private connectingLock: Promise<pg.Client> | null = null;
  /** Lock queries run one at a time on the lock connection (several scopes may ask at once). */
  private lockChain: Promise<unknown> = Promise.resolve();
  private closed = false;
  private readonly secret: Buffer;
  private readonly log: (line: string) => void;
  private readonly window: number;

  private constructor(private opts: DbStateOptions) {
    this.secret = parseKeySecret(opts.secret);
    this.log = opts.log ?? ((l) => console.log(l));
    this.window = opts.window ?? 8;
    this.pool = new pg.Pool({ ...pgConfig(opts.url), max: 4, keepAlive: true, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 15_000 });
    this.pool.on('error', (e) => this.log(`[db] idle connection error: ${errText(e)}`));
  }

  static async open(opts: DbStateOptions): Promise<DbState> {
    const s = new DbState(opts);
    try {
      await s.init();
    } catch (e) {
      await s.close();
      throw e;
    }
    return s;
  }

  private async init() {
    await migrate(this.pool);
    const until = Date.now() + (this.opts.waitForLockMs ?? 0);
    let got = await this.tryLock(PLATFORM_SCOPE);
    for (let attempt = 1; !got && Date.now() < until; attempt++) {
      this.opts.onLockWait?.(attempt);
      await new Promise((r) => setTimeout(r, Math.min(this.opts.lockRetryMs ?? 5000, Math.max(0, until - Date.now()))));
      got = await this.tryLock(PLATFORM_SCOPE);
    }
    if (!got) {
      throw new Error('another Hatchery platform holds this database (advisory lock on scope "platform"); stop it first. Two platforms on one database would overwrite each other.');
    }
    const found = (await this.pool.query<{ scope: string }>(
      'SELECT scope FROM documents UNION SELECT scope FROM agent_keys UNION SELECT scope FROM journal_entries UNION SELECT scope FROM seals',
    )).rows.map((r) => r.scope);
    const all = [PLATFORM_SCOPE, ...found.filter((s) => s !== PLATFORM_SCOPE).sort()];
    for (const scope of all) {
      const m = this.mem(scope, false);
      if (scope !== PLATFORM_SCOPE && !(await this.tryLock(scope))) {
        m.refused = `scope ${scope} is locked by another process on this database; it is not served by this platform`;
        this.log(`[db] ${m.refused}`);
        continue;
      }
      m.locked = true;
      await this.hydrate(scope, m);
    }
  }

  private async hydrate(scope: string, m: ScopeMem) {
    for (const r of (await this.pool.query<{ key: string; value: string }>('SELECT key, value::text AS value FROM documents WHERE scope = $1', [scope])).rows) m.docs.set(r.key, r.value);
    const keys = (await this.pool.query<{ name: string; iv: Buffer; tag: Buffer; ciphertext: Buffer }>('SELECT name, iv, tag, ciphertext FROM agent_keys WHERE scope = $1', [scope])).rows;
    for (const r of keys) {
      try {
        m.secrets.set(r.name, openSecret(this.secret, aadOf(scope, r.name), r));
      } catch {
        throw new Error(`could not decrypt the stored keys of ${scope} with KEY_ENCRYPTION_SECRET (wrong secret?); refusing to start`);
      }
    }
    for (const r of (await this.pool.query<{ epoch: number; next: number }>('SELECT epoch, max(idx) + 1 AS next FROM journal_entries WHERE scope = $1 GROUP BY epoch', [scope])).rows) m.counts.set(r.epoch, Number(r.next));
    for (const r of (await this.pool.query<{ epoch: number }>('SELECT epoch FROM seals WHERE scope = $1', [scope])).rows) m.sealed.add(r.epoch);
    const tree = m.docs.get('tree');
    m.current = tree ? Number((JSON.parse(tree) as { epoch?: number }).epoch ?? 0) : 0;
    const load = [...m.counts.keys()].filter((e) => e === m.current || (!m.sealed.has(e) && e >= m.current - this.window));
    if (load.length) {
      const rows = (await this.pool.query<{ epoch: number; entry: string }>('SELECT epoch, entry::text AS entry FROM journal_entries WHERE scope = $1 AND epoch = ANY($2::int[]) ORDER BY epoch, idx', [scope, load])).rows;
      for (const e of load) m.lines.set(e, []);
      for (const r of rows) m.lines.get(r.epoch)!.push(r.entry);
    }
  }

  // ---- locks ----

  private async lockConn(): Promise<pg.Client> {
    if (this.lockClient) return this.lockClient;
    this.connectingLock ??= (async () => {
      const c = new pg.Client({ ...pgConfig(lockUrl(this.opts.url)), keepAlive: true, connectionTimeoutMillis: 15_000 });
      const lost = (why: string) => {
        if (this.lockClient !== c) return;
        this.lockClient = null;
        for (const m of this.scopes.values()) m.locked = false;
        if (!this.closed) this.log(`[db] the lock connection was lost (${why}); writes wait until the locks are taken again`);
      };
      c.on('error', (e) => lost(errText(e)));
      c.on('end', () => lost('closed'));
      await c.connect();
      this.lockClient = c;
      return c;
    })().finally(() => { this.connectingLock = null; });
    return this.connectingLock;
  }

  private tryLock(scope: string): Promise<boolean> {
    const run = this.lockChain.then(async () => {
      const c = await this.lockConn();
      const r = await c.query<{ ok: boolean }>('SELECT pg_try_advisory_lock(hashtext($1), hashtext($2)) AS ok', [LOCK_NS, scope]);
      return r.rows[0]!.ok;
    });
    this.lockChain = run.catch(() => undefined);
    return run;
  }

  /** Before any write of a scope: its lock must be held (a new user's scope takes it on its first write). */
  private async ensureLocked(scope: string, m: ScopeMem) {
    if (m.locked) return;
    if (!(await this.tryLock(scope))) throw Object.assign(new Error(`scope ${scope} is locked by another process; its writes wait`), { code: 'LOCKED' });
    m.locked = true;
  }

  // ---- scopes ----

  private mem(scope: string, serve = true): ScopeMem {
    if (this.closed) throw new Error('the database store is closed');
    let m = this.scopes.get(scope);
    if (!m) {
      const created: ScopeMem = {
        docs: new Map(), secrets: new Map(), lines: new Map(), counts: new Map(), sealed: new Set(), seals: new Map(), current: 0, locked: false,
        queue: new WriteQueue({ name: scope, log: this.log, baseMs: this.opts.baseMs, maxMs: this.opts.maxMs, before: () => this.ensureLocked(scope, created) }),
      };
      m = created;
      this.scopes.set(scope, m);
    }
    if (serve && m.refused) throw new Error(m.refused);
    return m;
  }

  /** Throws when the scope is held by another process (so a caller never writes it). */
  assertServed(scope: string): void {
    this.mem(scope);
  }

  // ---- documents ----

  getDoc(scope: string, key: string): string | null {
    return this.mem(scope).docs.get(key) ?? null;
  }

  /** `text` is JSON. */
  setDoc(scope: string, key: string, text: string): void {
    const m = this.mem(scope);
    m.docs.set(key, text);
    void m.queue.push({
      desc: `save ${key}`, key: `doc:${key}`,
      run: async () => { await this.pool.query('INSERT INTO documents (scope, key, value, updated_at) VALUES ($1, $2, $3::jsonb, now()) ON CONFLICT (scope, key) DO UPDATE SET value = excluded.value, updated_at = now()', [scope, key, text]); },
    });
  }

  // ---- secrets (agent keys) ----

  getSecret(scope: string, name: string): string | null {
    return this.mem(scope).secrets.get(name) ?? null;
  }

  hasSecret(scope: string, name: string): boolean {
    return this.mem(scope).secrets.has(name);
  }

  setSecret(scope: string, name: string, value: string): void {
    const m = this.mem(scope);
    m.secrets.set(name, value);
    const box = sealSecret(this.secret, aadOf(scope, name), value); // only ciphertext waits in the queue
    void m.queue.push({
      desc: `save key ${name}`, key: `key:${name}`,
      run: async () => { await this.pool.query('INSERT INTO agent_keys (scope, name, iv, tag, ciphertext, updated_at) VALUES ($1, $2, $3, $4, $5, now()) ON CONFLICT (scope, name) DO UPDATE SET iv = excluded.iv, tag = excluded.tag, ciphertext = excluded.ciphertext, updated_at = now()', [scope, name, box.iv, box.tag, box.ciphertext]); },
    });
  }

  // ---- journal ----

  journal(scope: string): JournalBackend {
    this.mem(scope);
    const parse = (lines: string[]) => lines.map((l) => JSON.parse(l) as JournalEntry);
    return {
      epoch: (n) => {
        const m = this.mem(scope);
        const lines = m.lines.get(n);
        if (lines) return parse(lines);
        if (!m.counts.has(n)) return [];
        throw new Error(`epoch ${n} of ${scope} is not held in memory; read it with readEpoch()`);
      },
      append: (n, entry) => {
        const m = this.mem(scope);
        const text = JSON.stringify(entry); // exactly the file journal's line
        const idx = m.counts.get(n) ?? 0;
        m.counts.set(n, idx + 1);
        const lines = m.lines.get(n);
        if (lines) lines.push(text);
        else if (idx === 0) m.lines.set(n, [text]); // a new epoch; an evicted one's entries stay in the database only
        void m.queue.push({
          desc: `journal e${n}-${idx}`,
          run: async () => { await this.pool.query('INSERT INTO journal_entries (scope, epoch, idx, entry) VALUES ($1, $2, $3, $4::jsonb) ON CONFLICT (scope, epoch, idx) DO NOTHING', [scope, n, idx, text]); },
        });
        return `e${n}-${idx}`;
      },
      epochs: () => [...this.mem(scope).counts.keys()].sort((a, b) => a - b),
      count: (n) => this.mem(scope).counts.get(n) ?? 0,
      readEpoch: async (n) => {
        const lines = this.mem(scope).lines.get(n);
        if (lines) return parse(lines);
        const rows = (await this.pool.query<{ entry: string }>('SELECT entry::text AS entry FROM journal_entries WHERE scope = $1 AND epoch = $2 ORDER BY idx', [scope, n])).rows;
        return parse(rows.map((r) => r.entry));
      },
      readSeal: async (n) => {
        const m = this.mem(scope);
        const recent = m.seals.get(n);
        if (recent) return recent;
        if (!m.sealed.has(n)) return null;
        const r = (await this.pool.query<{ seal: Seal }>('SELECT seal FROM seals WHERE scope = $1 AND epoch = $2', [scope, n])).rows[0];
        return r?.seal ?? null;
      },
      writeSeal: async (seal) => {
        const m = this.mem(scope);
        m.sealed.add(seal.epoch);
        m.seals.set(seal.epoch, seal);
        while (m.seals.size > RECENT_SEALS) m.seals.delete(m.seals.keys().next().value!);
        const text = JSON.stringify(seal);
        void m.queue.push({
          desc: `seal of epoch ${seal.epoch}`,
          run: async () => { await this.pool.query('INSERT INTO seals (scope, epoch, seal) VALUES ($1, $2, $3::jsonb) ON CONFLICT (scope, epoch) DO NOTHING', [scope, seal.epoch, text]); },
        });
        this.evict(scope, m);
      },
    };
  }

  /** The tree's current epoch (on every tree save): past epochs can leave memory once sealed and written. */
  noteEpoch(scope: string, epoch: number) {
    const m = this.mem(scope);
    if (epoch === m.current) return;
    m.current = epoch;
    this.evict(scope, m);
  }

  /** Sealed past epochs, and unsealed ones out of the window, leave memory once everything queued before is written. */
  private evict(scope: string, m: ScopeMem) {
    const out = () => [...m.lines.keys()].filter((e) => e !== m.current && (m.sealed.has(e) || e < m.current - this.window));
    if (!out().length) return;
    void m.queue.push({ desc: 'release written epochs from memory', run: async () => undefined }).then((ok) => {
      if (ok) for (const e of out()) m.lines.delete(e);
    });
  }

  /** Epochs whose entries are held in memory (tests, diagnostics). */
  memoryEpochs(scope: string): number[] {
    return [...this.mem(scope).lines.keys()].sort((a, b) => a - b);
  }

  // ---- lifecycle ----

  /** Writes waiting, and writes that failed for good (logged), over every scope. */
  status(): { pending: number; failed: number; failures: string[] } {
    let pending = 0;
    const failures: string[] = [];
    for (const m of this.scopes.values()) {
      pending += m.queue.pending();
      failures.push(...m.queue.failures);
    }
    return { pending, failed: failures.length, failures };
  }

  /** Wait until every queued write is in the database (or `timeoutMs` passed). Returns what is still pending. */
  async flush(timeoutMs = 60_000): Promise<{ pending: number; failed: number }> {
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      Promise.all([...this.scopes.values()].map((m) => m.queue.idle())),
      new Promise((r) => { timer = setTimeout(r, timeoutMs); }),
    ]);
    clearTimeout(timer);
    const s = this.status();
    return { pending: s.pending, failed: s.failed };
  }

  /** Stop the queues (anything still pending is reported), release every lock, close the connections. */
  async close(): Promise<void> {
    if (this.closed) return;
    for (const m of this.scopes.values()) m.queue.close();
    this.closed = true;
    const c = this.lockClient;
    this.lockClient = null;
    await c?.end().catch(() => undefined);
    await this.pool.end().catch(() => undefined);
  }
}

/** Binds each ciphertext to its row. */
export const aadOf = (scope: string, name: string) => `${scope}/${name}`;
