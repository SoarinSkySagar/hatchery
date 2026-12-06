import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Hex } from 'viem';
import { dbDocOf } from '../db/install';
import { AGENT_TEXT_KEYS } from './records';
import type { EnsPort } from './ports';

/** Every text key the engine writes on a research or debate name, so removal can clear them all. */
export const TASK_TEXT_KEYS = [...AGENT_TEXT_KEYS, 'hatchery.kind', 'hatchery.rep', 'hatchery.task', 'hatchery.desk', 'hatchery.instrument', 'topic', 'side', 'depth'];

type Addr = Record<number, Hex>;
interface JobBase {
  attempts?: number;
  /** Unix seconds before which a failed durable job is not retried (backoff). */
  notBefore?: number;
  /** A durable agent's name (signup, desk start): never dropped, retried with backoff until it lands. */
  durable?: boolean;
}
export type EnsJob =
  | (JobBase & { op: 'create'; name: string; parent: string; label: string; records: Record<string, string>; addr?: Addr })
  | (JobBase & { op: 'records'; name: string; records: Record<string, string>; addr?: Addr })
  | (JobBase & { op: 'remove'; name: string });

const MAX_ATTEMPTS = 5;
/** Seconds a failed durable job waits: 30 s, 60 s, ... up to 30 min. */
const backoff = (attempts: number) => Math.min(30 * 2 ** Math.max(0, attempts - 1), 1800);

export interface EnsQueueOptions {
  /** Unix seconds (tests). */
  now?: () => number;
}

/**
 * ENS names written in the background. Sepolia is slow (about 12 s per transaction), so names that nothing needs at
 * once wait here: short-lived research and debate agents, and (v3) the durable agents of a signup or desk start. A
 * sweep runs a few jobs, several at a time when the ENS wallet can pipeline its sends. A create job registers the name
 * and then writes all its records in one transaction; a records job only writes records. A child's create waits for
 * its parent's, and a records job for its name's. Failures go to the back: a task agent's job is dropped after 5
 * attempts, a durable agent's never (it backs off and retries). The queue and the set of names it created are saved
 * (a file, or a document in database mode) so a restart loses nothing.
 */
export class EnsQueue {
  private list: EnsJob[] = [];
  private created = new Set<string>();
  /** Jobs being run by a drain right now (not merged into, not run twice). */
  private running = new Set<EnsJob>();
  private now: () => number;

  constructor(private file: string, opts: EnsQueueOptions = {}) {
    this.now = opts.now ?? (() => Math.floor(Date.now() / 1000));
    const db = dbDocOf(file); // database mode: a document of the tree's scope
    const text = db ? db.state.getDoc(db.scope, db.key) : existsSync(file) ? readFileSync(file, 'utf8') : null;
    if (text) {
      const s = JSON.parse(text) as { jobs: EnsJob[]; created: string[] };
      this.list = s.jobs;
      this.created = new Set(s.created);
    }
  }

  private save() {
    const text = JSON.stringify({ jobs: this.list, created: [...this.created] });
    const db = dbDocOf(this.file);
    if (db) return db.state.setDoc(db.scope, db.key, text);
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, text);
  }

  size() {
    return this.list.length;
  }

  /** The queued jobs (a copy; for status and tests). */
  jobs(): EnsJob[] {
    return this.list.map((j) => ({ ...j }));
  }

  /** Names still to register and record writes still to send. */
  pending(): { names: number; records: number } {
    return { names: this.list.filter((j) => j.op === 'create').length, records: this.list.filter((j) => j.op === 'records').length };
  }

  /** The queued job (not running) that writes `name`'s records, if any. */
  private writerOf(name: string) {
    return this.list.find((j) => (j.op === 'create' || j.op === 'records') && j.name === name && !this.running.has(j)) as Extract<EnsJob, { op: 'create' | 'records' }> | undefined;
  }

  /**
   * Fold a record write into the queued job of that name (its create, or a records job): no transaction of its own.
   * False when no job of that name waits (the caller writes it itself).
   */
  mergeIntoPending(name: string, rec: { text?: Record<string, string>; addr?: Addr }): boolean {
    const job = this.writerOf(name);
    if (!job) return false;
    job.records = { ...job.records, ...(rec.text ?? {}) };
    if (rec.addr && Object.keys(rec.addr).length) job.addr = { ...(job.addr ?? {}), ...rec.addr };
    this.save();
    return true;
  }

  enqueue(job: EnsJob): void {
    const pendingCreate = this.list.findIndex((j) => j.op === 'create' && j.name === job.name && !this.running.has(j));
    if (job.op === 'create') {
      if (this.list.some((j) => j.op === 'create' && j.name === job.name) || this.created.has(job.name)) return; // already queued or done
      this.list.push(job);
    } else if (job.op === 'records') {
      if (this.mergeIntoPending(job.name, { text: job.records, addr: job.addr })) return;
      this.list.push(job);
    } else if (pendingCreate >= 0) {
      this.list.splice(pendingCreate, 1); // never created, so nothing to undo on-chain
      this.list = this.list.filter((j) => !(j.op === 'records' && j.name === job.name && !this.running.has(j)));
    } else if (this.created.has(job.name) && !this.list.some((j) => j.op === 'remove' && j.name === job.name)) {
      this.list.push(job);
    }
    this.save();
  }

  /** A job may run when nothing it needs is still queued: a create needs its parent, records need their name. */
  private ready(job: EnsJob, now: number): boolean {
    if (this.running.has(job) || (job.notBefore ?? 0) > now) return false;
    if (this.list.some((j) => this.running.has(j) && j.name === job.name)) return false; // one job per name at a time
    const needs = job.op === 'create' ? job.parent : job.op === 'records' ? job.name : null;
    return !needs || !this.list.some((j) => j !== job && j.op === 'create' && j.name === needs);
  }

  private async run(job: EnsJob, ens: EnsPort, owner: Hex): Promise<void> {
    if (job.op === 'create') {
      if (!this.created.has(job.name)) {
        // a retry: the first registration may have landed after its send was given up on
        const exists = (job.attempts ?? 0) > 0 && ens.isRegistered ? await ens.isRegistered(job.name).catch(() => false) : false;
        if (!exists) await ens.createSubname(job.parent, job.label, owner);
        this.created.add(job.name);
        this.save(); // remembered even if the records write below fails
      }
      await ens.setRecords(job.name, { text: job.records, ...(job.addr && Object.keys(job.addr).length ? { addr: job.addr } : {}) });
    } else if (job.op === 'records') {
      await ens.setRecords(job.name, { text: job.records, ...(job.addr && Object.keys(job.addr).length ? { addr: job.addr } : {}) });
    } else {
      await ens.removeSubname(job.name, TASK_TEXT_KEYS);
      this.created.delete(job.name);
    }
  }

  /**
   * Run up to `max` jobs from the front, `concurrency` at a time (more than one only when the ENS wallet pipelines its
   * transactions). A failure goes to the back with one more attempt.
   */
  async drain(ens: EnsPort, owner: Hex, max: number, concurrency = 1): Promise<{ done: number; failed: number }> {
    let done = 0;
    let failed = 0;
    let started = 0;
    const tried = new Set<EnsJob>();
    const next = () => {
      const now = this.now();
      return started < max ? this.list.find((j) => !tried.has(j) && this.ready(j, now)) : undefined;
    };
    let wake: () => void = () => undefined;
    let changed = new Promise<void>((r) => (wake = r));
    const mine = new Set<EnsJob>();
    const worker = async () => {
      for (;;) {
        const job = next();
        if (!job) {
          // nothing ready now, but a job of this drain still runs and may unblock a child: wait for it, then look again
          if (started >= max || ![...mine].some((j) => this.running.has(j))) return;
          await changed;
          continue;
        }
        mine.add(job);
        started++;
        tried.add(job);
        this.running.add(job);
        try {
          await this.run(job, ens, owner);
          this.list.splice(this.list.indexOf(job), 1);
          done++;
        } catch {
          failed++;
          this.list.splice(this.list.indexOf(job), 1);
          job.attempts = (job.attempts ?? 0) + 1;
          if (job.durable) {
            job.notBefore = this.now() + backoff(job.attempts);
            this.list.push(job);
          } else if (job.attempts < MAX_ATTEMPTS) this.list.push(job);
        } finally {
          this.running.delete(job);
          this.save();
          const w = wake;
          changed = new Promise<void>((r) => (wake = r));
          w();
        }
      }
    };
    // a job finishing can make another ready (a parent's create done): workers look again after each job
    await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker));
    this.save();
    return { done, failed };
  }
}

/**
 * The ENS port of a tree whose durable names are written in the background: a record write on a name still waiting in
 * the queue joins that job (no transaction, and no write before the name exists); every other call goes to ENS.
 */
export function queuedEns(ens: EnsPort, queue: EnsQueue): EnsPort {
  return {
    ...ens,
    createSubname: (p, l, o) => ens.createSubname(p, l, o),
    setRecords: async (name, rec) => (queue.mergeIntoPending(name, rec) ? undefined : ens.setRecords(name, rec)),
    removeSubname: (name, keys) => ens.removeSubname(name, keys),
  };
}
