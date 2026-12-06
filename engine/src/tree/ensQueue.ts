import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Hex } from 'viem';
import { dbDocOf } from '../db/install';
import { AGENT_TEXT_KEYS } from './records';
import type { EnsPort } from './ports';

/** Every text key the engine writes on a research or debate name, so removal can clear them all. */
export const TASK_TEXT_KEYS = [...AGENT_TEXT_KEYS, 'hatchery.kind', 'hatchery.rep', 'hatchery.task', 'hatchery.desk', 'hatchery.instrument', 'topic', 'side', 'depth'];

export type EnsJob =
  | { op: 'create'; name: string; parent: string; label: string; records: Record<string, string>; attempts?: number }
  | { op: 'remove'; name: string; attempts?: number };

const MAX_ATTEMPTS = 5;

/**
 * Short-lived research and debate agents get real ENS names, but Sepolia is slow (about 12 s per transaction), so naming
 * happens in the background: jobs wait here, a few run per sweep, failures retry and are dropped after 5 attempts. The
 * queue and the set of names it created are saved to a file so a restart loses nothing.
 */
export class EnsQueue {
  private jobs: EnsJob[] = [];
  private created = new Set<string>();

  constructor(private file: string) {
    const db = dbDocOf(file); // database mode: a document of the tree's scope
    const text = db ? db.state.getDoc(db.scope, db.key) : existsSync(file) ? readFileSync(file, 'utf8') : null;
    if (text) {
      const s = JSON.parse(text) as { jobs: EnsJob[]; created: string[] };
      this.jobs = s.jobs;
      this.created = new Set(s.created);
    }
  }

  private save() {
    const text = JSON.stringify({ jobs: this.jobs, created: [...this.created] });
    const db = dbDocOf(this.file);
    if (db) return db.state.setDoc(db.scope, db.key, text);
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, text);
  }

  size() {
    return this.jobs.length;
  }

  enqueue(job: EnsJob): void {
    const pendingCreate = this.jobs.findIndex((j) => j.op === 'create' && j.name === job.name);
    if (job.op === 'create') {
      if (pendingCreate >= 0 || this.created.has(job.name)) return; // already queued or done
      this.jobs.push(job);
    } else if (pendingCreate >= 0) {
      this.jobs.splice(pendingCreate, 1); // never created, so nothing to undo on-chain
    } else if (this.created.has(job.name) && !this.jobs.some((j) => j.op === 'remove' && j.name === job.name)) {
      this.jobs.push(job);
    }
    this.save();
  }

  /** Run up to `max` jobs from the front. A failure goes to the back with one more attempt. */
  async drain(ens: EnsPort, owner: Hex, max: number): Promise<{ done: number; failed: number }> {
    let done = 0;
    let failed = 0;
    const ran = new Set<EnsJob>();
    for (let i = 0; i < max && this.jobs.length > 0; i++) {
      const job = this.jobs.find((j) => !ran.has(j));
      if (!job) break;
      ran.add(job);
      try {
        if (job.op === 'create') {
          if (!this.created.has(job.name)) {
            await ens.createSubname(job.parent, job.label, owner);
            this.created.add(job.name);
            this.save(); // remembered even if the records write below fails
          }
          await ens.setRecords(job.name, { text: job.records });
        } else {
          await ens.removeSubname(job.name, TASK_TEXT_KEYS);
          this.created.delete(job.name);
        }
        this.jobs.splice(this.jobs.indexOf(job), 1);
        done++;
      } catch {
        failed++;
        this.jobs.splice(this.jobs.indexOf(job), 1);
        job.attempts = (job.attempts ?? 0) + 1;
        if (job.attempts < MAX_ATTEMPTS) this.jobs.push(job);
      }
    }
    this.save();
    return { done, failed };
  }
}
