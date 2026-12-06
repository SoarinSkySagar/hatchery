import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dbScopeOf } from '../db/install';

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

export interface LockOptions {
  /**
   * True (default, for scripts): release the lock on exit, and on SIGINT/SIGTERM release it and exit (130/143).
   * False (library callers that own shutdown, such as the platform): no process handlers at all; the caller releases
   * the lock (ctx.close()) in its own stop. A lock left behind by a crash is taken over (its process is dead).
   */
  handleSignals?: boolean;
}

/**
 * One engine process may write the tree and keys at a time: two processes would overwrite each other's saves (and
 * share one Sepolia nonce stream). Returns a release function, which also removes any process handlers this lock
 * installed; a lock left by a dead process is taken over.
 */
export function acquireLock(dataDir: string, opts: LockOptions = {}): () => void {
  if (process.env.HATCHERY_NO_LOCK) return () => undefined;
  // Database mode: the platform holds a Postgres advisory lock per scope for its whole life (db/state.ts); a scope
  // another process holds is refused here
  const db = dbScopeOf(dataDir);
  if (db) {
    db.state.assertServed(db.scope);
    return () => undefined;
  }
  mkdirSync(dataDir, { recursive: true });
  const path = `${dataDir}/engine.lock`;
  if (existsSync(path)) {
    const pid = Number(readFileSync(path, 'utf8'));
    if (pid && pid !== process.pid && alive(pid)) throw new Error(`another engine process is running (pid ${pid}); stop it first or set HATCHERY_NO_LOCK=1`);
  }
  writeFileSync(path, String(process.pid));
  const handleSignals = opts.handleSignals ?? true;
  let released = false;
  const onExit = () => release();
  const onInt = () => { release(); process.exit(130); };
  const onTerm = () => { release(); process.exit(143); };
  const release = () => {
    if (released) return;
    released = true;
    if (handleSignals) {
      process.off('exit', onExit);
      process.off('SIGINT', onInt);
      process.off('SIGTERM', onTerm);
    }
    try {
      if (readFileSync(path, 'utf8') === String(process.pid)) unlinkSync(path);
    } catch {
      /* already gone */
    }
  };
  if (handleSignals) {
    process.on('exit', onExit);
    process.on('SIGINT', onInt);
    process.on('SIGTERM', onTerm);
  }
  return release;
}
