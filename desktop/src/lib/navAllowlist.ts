/**
 * Navigation allowlist — pure functions, unit-tested.
 * The app window may only navigate to the local server origin (127.0.0.1 /
 * localhost on our port) or an explicit extra LAN origin. Everything else is
 * either a window.open target (external browser) or denied.
 */
export function isAllowedNavigation(target: string, allowedOrigins: string[]): boolean {
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  return allowedOrigins.includes(url.origin);
}

/** Origins the window may navigate to: loopback on our port + configured extras. */
export function allowedOrigins(port: number, extras: string[] = []): string[] {
  const origins = [
    `http://127.0.0.1:${port}`,
    `http://localhost:${port}`,
    `http://[::1]:${port}`,
    ...extras,
  ];
  return [...new Set(origins)];
}

/** http(s) link that is NOT on the allowlist → open in the default browser. */
export function isExternalHttpLink(target: string, allow: string[]): boolean {
  try {
    const url = new URL(target);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    return !isAllowedNavigation(target, allow);
  } catch {
    return false;
  }
}
