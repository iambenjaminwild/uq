/**
 * Runs the bundled server in an Electron utilityProcess so a server crash can
 * never take the UI down with it — and reports startup failure distinctly.
 */
import { utilityProcess, type UtilityProcess } from 'electron';
import { pickFreePort, waitForHealth } from './lib/ports.js';
import type { FileLogger } from './lib/logs.js';

export interface ServerHandle {
  port: number;
  baseUrl: string;
  stop: () => Promise<void>;
}

export type ServerErrorListener = (err: string) => void;

export async function startServer(
  entryPath: string,
  env: NodeJS.ProcessEnv,
  logger: FileLogger,
  onError?: ServerErrorListener,
): Promise<ServerHandle> {
  const port = await pickFreePort();
  const child: UtilityProcess = utilityProcess.fork(entryPath, [], {
    env: { ...env, UQ_PORT: String(port) },
    stdio: 'pipe',
    // serviceName omitted: macOS requires a signed bundle for named helpers —
    // an unsigned build silently fails to spawn

  });

  child.once('spawn', () => logger.log('server', `spawned pid=${child.pid} entry=${entryPath}`));
  child.once('error', e => logger.log('server-err', `spawn error: ${String(e)}`));
  child.stdout?.on('data', (d: Buffer) => logger.log('server', d.toString()));
  child.stderr?.on('data', (d: Buffer) => logger.log('server-err', d.toString()));
  child.once('exit', code => {
    logger.log('server', `exited with code ${code}`);
    onError?.(`Server exited (code ${code})`);
  });

  const ok = await waitForHealth(port);
  if (!ok) {
    try { child.kill(); } catch { /* already gone */ }
    throw new Error(`Server did not become healthy within 30s on port ${port}`);
  }
  logger.log('server', `healthy on port ${port}`);
  return {
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    stop: () =>
      new Promise(resolve => {
        const t = setTimeout(() => { try { child.kill(); } catch { /* */ } resolve(); }, 5_000);
        child.once('exit', () => { clearTimeout(t); resolve(); });
        try { child.kill(); } catch { clearTimeout(t); resolve(); }
      }),
  };
}
