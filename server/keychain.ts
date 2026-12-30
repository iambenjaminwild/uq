// OS-credential-store access without native dependencies:
//   macOS  — `security` (generic-password items)
//   Linux  — `secret-tool` (libsecret / GNOME Keyring / KWallet)
//   Windows — PowerShell Windows.Security.Credentials.PasswordVault
// Secrets travel via stdin or env vars, never argv, where the platform
// allows it (macOS `security -w` is the documented exception).
import { execFile } from 'node:child_process';

const SERVICE = 'ultraqueue-usdb';
const TIMEOUT = 5000;

const run = (cmd: string, args: string[], opts: { env?: Record<string, string>; input?: string } = {}) =>
  new Promise<{ code: number | null; out: string }>(resolve => {
    execFile(cmd, args, { timeout: TIMEOUT, env: { ...process.env, ...opts.env } }, (err, stdout) => {
      resolve({ code: err ? ((err as { code?: number | null }).code ?? 1) : 0, out: String(stdout) });
    }).stdin?.end(opts.input);
  });

const available = async () => {
  const cmd = process.platform === 'darwin' ? 'security'
    : process.platform === 'win32' ? 'powershell' : 'secret-tool';
  const probe = process.platform === 'win32'
    ? run(cmd, ['-NoProfile', '-NonInteractive', '-Command', '$PSVersionTable.PSVersion'])
    : run(cmd, process.platform === 'darwin' ? ['help'] : ['--version']);
  return (await probe).code === 0;
};

export async function keychainSet(account: string, secret: string): Promise<boolean> {
  if (!account || !secret || !await available()) return false;
  if (process.platform === 'darwin') {
    const r = await run('security', ['add-generic-password', '-U', '-s', SERVICE, '-a', account, '-w', secret]);
    return r.code === 0;
  }
  if (process.platform === 'win32') {
    const r = await run('powershell', ['-NoProfile', '-NonInteractive', '-Command',
      '[void][Windows.Security.Credentials.PasswordVault,Windows.Security.Credentials,ContentType=WindowsRuntime];' +
      '$v=[Windows.Security.Credentials.PasswordVault]::new();' +
      'try{$c=$v.Retrieve($env:UQ_KS_SVC,$env:UQ_KS_ACC);$v.Remove($c)}catch{};' +
      '$v.Add([Windows.Security.Credentials.PasswordCredential]::new($env:UQ_KS_SVC,$env:UQ_KS_ACC,$env:UQ_KS_SEC))'],
      { env: { UQ_KS_SVC: SERVICE, UQ_KS_ACC: account, UQ_KS_SEC: secret } });
    return r.code === 0;
  }
  const r = await run('secret-tool', ['store', '--label=UQ USDB password', 'service', SERVICE, 'account', account], { input: secret });
  return r.code === 0;
}

export async function keychainGet(account: string): Promise<string | null> {
  if (!account || !await available()) return null;
  if (process.platform === 'darwin') {
    const r = await run('security', ['find-generic-password', '-s', SERVICE, '-a', account, '-w']);
    return r.code === 0 ? r.out.replace(/\n$/, '') : null;
  }
  if (process.platform === 'win32') {
    const r = await run('powershell', ['-NoProfile', '-NonInteractive', '-Command',
      '$v=[Windows.Security.Credentials.PasswordVault]::new();' +
      'try{$c=$v.Retrieve($env:UQ_KS_SVC,$env:UQ_KS_ACC);$c.RetrievePassword();$c.Password}catch{""}'],
      { env: { UQ_KS_SVC: SERVICE, UQ_KS_ACC: account } });
    const out = r.out.trim();
    return r.code === 0 && out ? out : null;
  }
  const r = await run('secret-tool', ['lookup', 'service', SERVICE, 'account', account]);
  return r.code === 0 && r.out ? r.out.replace(/\n$/, '') : null;
}

export async function keychainDelete(account: string): Promise<void> {
  if (!account || !await available()) return;
  if (process.platform === 'darwin') { await run('security', ['delete-generic-password', '-s', SERVICE, '-a', account]); return; }
  if (process.platform === 'win32') {
    await run('powershell', ['-NoProfile', '-NonInteractive', '-Command',
      '$v=[Windows.Security.Credentials.PasswordVault]::new();' +
      'try{$c=$v.Retrieve($env:UQ_KS_SVC,$env:UQ_KS_ACC);$v.Remove($c)}catch{}'],
      { env: { UQ_KS_SVC: SERVICE, UQ_KS_ACC: account } });
    return;
  }
  await run('secret-tool', ['clear', 'service', SERVICE, 'account', account]);
}
