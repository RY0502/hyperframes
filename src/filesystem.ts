import {
  closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";

export function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf8"));
}

export function writeAtomicJson(path: string, value: unknown) {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    const fd = openSync(temporary, "wx", 0o600);
    try {
      writeFileSync(fd, JSON.stringify(value, null, 2));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temporary, path);
  }
  finally { if (existsSync(temporary)) unlinkSync(temporary); }
}

export function acquireStoreLock(path: string): () => void {
  const token = randomUUID();
  for (let attempt = 0; attempt < 2; attempt++) {
    let fd: number;
    try { fd = openSync(path, "wx", 0o600); }
    catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "EEXIST") throw error;
      const stored = readJson(path);
      if (typeof stored !== "object" || stored === null || !("pid" in stored) ||
          typeof stored.pid !== "number" || !Number.isSafeInteger(stored.pid) || stored.pid <= 0) {
        throw new Error(`Invalid store lock ${path}; inspect it before removing it`);
      }
      try { process.kill(stored.pid, 0); }
      catch (probeError) {
        if (!(probeError instanceof Error) || !("code" in probeError) || probeError.code !== "ESRCH") throw probeError;
        unlinkSync(path);
        continue;
      }
      throw new Error(`DATA_DIR is already in use by process ${stored.pid}`);
    }
    try { writeFileSync(fd, JSON.stringify({ pid: process.pid, token })); fsyncSync(fd); }
    finally { closeSync(fd); }
    return () => {
      const stored = readJson(path);
      if (typeof stored !== "object" || stored === null || !("token" in stored) || stored.token !== token) {
        throw new Error(`Store lock ownership changed: ${path}`);
      }
      unlinkSync(path);
    };
  }
  throw new Error(`Could not acquire store lock ${path}`);
}
