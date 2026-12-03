import { randomUUID } from 'node:crypto';

export type JobState = 'queued' | 'running' | 'done' | 'failed';
export interface Job {
  id: string;
  type: string;
  label: string;
  state: JobState;
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
  result?: unknown;
  error?: string;
}

/**
 * Actions touch real chains and share one signing key, so they run one at a time, in order.
 * Callers get a job id at once and poll for the result (spawning or pruning takes minutes on testnet).
 */
export class JobQueue {
  private jobs: Job[] = [];
  private tail: Promise<unknown> = Promise.resolve();
  constructor(private keep = 30, private onFinish: (job: Job) => void = () => undefined) {}

  enqueue(type: string, label: string, run: () => Promise<unknown>): Job {
    const job: Job = { id: randomUUID().slice(0, 8), type, label, state: 'queued', createdAt: Date.now() };
    this.jobs.unshift(job);
    this.jobs.length = Math.min(this.jobs.length, this.keep);
    this.tail = this.tail.then(async () => {
      job.state = 'running';
      job.startedAt = Date.now();
      try {
        job.result = await run();
        job.state = 'done';
      } catch (e) {
        job.state = 'failed';
        job.error = String(e instanceof Error ? e.message : e).slice(0, 300);
      }
      job.finishedAt = Date.now();
      this.onFinish(job);
    });
    return job;
  }

  get(id: string) {
    return this.jobs.find((j) => j.id === id);
  }
  list() {
    return this.jobs;
  }
  /** True while anything is queued or running. */
  busy() {
    return this.jobs.some((j) => j.state === 'queued' || j.state === 'running');
  }
}
