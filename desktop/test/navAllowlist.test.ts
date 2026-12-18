import { describe, expect, it } from 'vitest';
import { allowedOrigins, isAllowedNavigation, isExternalHttpLink } from '../src/lib/navAllowlist.js';

const allow = allowedOrigins(5123);

describe('allowedOrigins', () => {
  it('covers loopback variants on the server port', () => {
    expect(allow).toContain('http://127.0.0.1:5123');
    expect(allow).toContain('http://localhost:5123');
    expect(allow).toContain('http://[::1]:5123');
  });
});

describe('isAllowedNavigation', () => {
  it('allows own-origin pages incl. hash routes', () => {
    expect(isAllowedNavigation('http://127.0.0.1:5123/#stage', allow)).toBe(true);
    expect(isAllowedNavigation('http://127.0.0.1:5123/api/health', allow)).toBe(true);
    expect(isAllowedNavigation('http://localhost:5123/', allow)).toBe(true);
  });

  it('denies other ports, other hosts and non-http schemes', () => {
    expect(isAllowedNavigation('http://127.0.0.1:9999/', allow)).toBe(false);
    expect(isAllowedNavigation('http://192.168.1.10:5123/', allow)).toBe(false);
    expect(isAllowedNavigation('https://evil.example/', allow)).toBe(false);
    expect(isAllowedNavigation('file:///etc/passwd', allow)).toBe(false);
    expect(isAllowedNavigation('javascript:alert(1)', allow)).toBe(false);
    expect(isAllowedNavigation('not a url', allow)).toBe(false);
  });
});

describe('isExternalHttpLink', () => {
  it('flags off-allowlist http(s) links for the external browser', () => {
    expect(isExternalHttpLink('https://github.com/iambenjaminwild/uq', allow)).toBe(true);
    expect(isExternalHttpLink('http://127.0.0.1:5123/#stage', allow)).toBe(false);
    expect(isExternalHttpLink('mailto:x@y.z', allow)).toBe(false);
  });
});
