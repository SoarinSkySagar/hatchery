import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/**
 * One engine process may write the tree and keys at a time: two processes would overwrite each other's saves (and
 * share one Sepolia nonce stream). Returns a release function; a lock left by a dead process is taken over.
 */
export function acquireLock(dataDir: string): () => void {
  if (process.env.HATCHERY_NO_LOCK) return () => undefined;
  mkdirSync(dataDir, { recursive: true });
  const path = `${dataDir}/engine.lock`;
  if (existsSync(path)) {
    const pid = Number(readFileSync(path, 'utf8'));
    if (pid && pid !== process.pid && alive(pid)) throw new Error(`another engine process is running (pid ${pid}); stop it first or set HATCHERY_NO_LOCK=1`);
  }
  writeFileSync(path, String(process.pid));
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    try {
      if (readFileSync(path, 'utf8') === String(process.pid)) unlinkSync(path);
    } catch {
      /* already gone */
    }
  };
  process.once('exit', release);
  process.once('SIGINT', () => { release(); process.exit(130); });
  process.once('SIGTERM', () => { release(); process.exit(143); });
  return release;
}
