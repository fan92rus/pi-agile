import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/**
 * Acquire an exclusive filesystem lock using an atomic directory create. Each
 * owner writes its own token file inside the directory; release removes only
 * that token file before attempting rmdir, so it can never delete a replacement
 * owner's lock. A stale directory is not reclaimed automatically — an operator
 * must remove it after verifying that no campaign is running.
 */
export function acquireQueueLock(lockPath, { timeoutMs = 30_000, retryMs = 25 } = {}) {
  const dir = `${lockPath}.lock`;
  const token = crypto.randomUUID();
  const tokenFile = path.join(dir, `${token}.json`);
  const deadline = Date.now() + timeoutMs;
  const pause = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, retryMs);

  for (;;) {
    try {
      fs.mkdirSync(dir);
      fs.writeFileSync(tokenFile, JSON.stringify({ pid: process.pid, token, createdAt: Date.now() }));
      let released = false;
      return () => {
        if (released) return;
        released = true;
        try { fs.unlinkSync(tokenFile); } catch (error) { if (error.code !== 'ENOENT') throw error; }
        try { fs.rmdirSync(dir); } catch (error) { if (!['ENOENT', 'ENOTEMPTY'].includes(error.code)) throw error; }
      };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    if (Date.now() >= deadline) throw new Error(`Timed out acquiring queue lock: ${lockPath}`);
    pause();
  }
}
