import fs from 'node:fs';
import path from 'node:path';

/**
 * Atomically write text or binary data by writing to a sibling temp file,
 * flushing it to disk, and renaming over the destination. Prevents truncated
 * JSON/project files if the host restarts or loses power mid-write.
 */
export function writeFileAtomic(filePath: string, data: string | NodeJS.ArrayBufferView): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  let fd: number | null = null;
  try {
    fd = fs.openSync(tmp, 'w');
    if (typeof data === 'string') {
      fs.writeFileSync(fd, data, 'utf8');
    } else {
      fs.writeFileSync(fd, data);
    }
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmp, filePath);
  } catch (err) {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
    try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
    throw err;
  }
}

export function writeJsonAtomic(filePath: string, value: unknown, space?: number): void {
  writeFileAtomic(filePath, JSON.stringify(value, null, space));
}
