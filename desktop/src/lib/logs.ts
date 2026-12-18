/**
 * File logger — writes to <userData>/logs/uq-stage-YYYY-MM-DD.log and prunes
 * files older than `keepDays`. Electron-free; inject `now` in tests.
 */
import fs from 'node:fs';
import path from 'node:path';

export class FileLogger {
  readonly dir: string;
  private stream: fs.WriteStream;
  private day: string;

  constructor(userDataDir: string, keepDays = 14) {
    this.dir = path.join(userDataDir, 'logs');
    fs.mkdirSync(this.dir, { recursive: true });
    this.day = '';
    this.stream = this.open(this.dayStamp());
    this.prune(keepDays);
  }

  private dayStamp(d = new Date()): string {
    return d.toISOString().slice(0, 10);
  }

  private fileFor(day: string): string {
    return path.join(this.dir, `uq-stage-${day}.log`);
  }

  private open(day: string): fs.WriteStream {
    this.day = day;
    return fs.createWriteStream(this.fileFor(day), { flags: 'a' });
  }

  log(source: string, line: string): void {
    const today = this.dayStamp();
    if (today !== this.day) {
      this.stream.end();
      this.stream = this.open(today);
    }
    for (const l of line.replace(/\r/g, '').split('\n')) {
      if (l.length) this.stream.write(`${new Date().toISOString()} [${source}] ${l}\n`);
    }
  }

  /** newest log content, tail-limited — used by the error screen's Copy logs */
  tail(maxBytes = 64 * 1024): string {
    const file = this.fileFor(this.dayStamp());
    try {
      const size = fs.statSync(file).size;
      const fd = fs.openSync(file, 'r');
      const buf = Buffer.alloc(Math.min(size, maxBytes));
      fs.readSync(fd, buf, 0, buf.length, Math.max(0, size - buf.length));
      fs.closeSync(fd);
      return buf.toString('utf8');
    } catch {
      return '';
    }
  }

  private prune(keepDays: number): void {
    const cutoff = Date.now() - keepDays * 86_400_000;
    for (const f of fs.readdirSync(this.dir)) {
      if (!f.startsWith('uq-stage-') || !f.endsWith('.log')) continue;
      try {
        if (fs.statSync(path.join(this.dir, f)).mtimeMs < cutoff) {
          fs.rmSync(path.join(this.dir, f), { force: true });
        }
      } catch { /* ignore */ }
    }
  }

  close(): void {
    this.stream.end();
  }
}
