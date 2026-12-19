import { describe, expect, it } from 'vitest';
import { cleanStageName, stageName } from '../nameRules.js';

describe('stageName', () => {
  it('keeps normal names untouched', () => {
    expect(stageName('Nova')).toBe('Nova');
    expect(stageName('DJ Rex')).toBe('DJ Rex');
  });

  it('collapses whitespace and strips invisible chars', () => {
    expect(stageName('  Nova   Rey  ')).toBe('Nova Rey');
    expect(stageName('No​va')).toBe('Nova');           // zero-width space
    expect(stageName('‮evil')).toBe('evil');          // RTL override
    expect(stageName('No﻿va')).toBe('Nova');          // BOM
  });

  it('caps at 40 chars', () => {
    expect(stageName('x'.repeat(60))).toHaveLength(40);
  });

  it('blocks impersonation handles, including leet + spacing tricks', () => {
    expect(stageName('Tony')).toBe('Guest 1');
    expect(stageName('T0ny')).toBe('Guest 1');
    expect(stageName('h o s t')).toBe('Guest 1');
    expect(stageName('Admin')).toBe('Guest 1');
    expect(stageName('HOST')).toBe('Guest 1');
  });

  it('blocks slurs but not innocent substrings', () => {
    expect(stageName('n1gger')).toBe('Guest 1');
    expect(stageName('Cass')).toBe('Cass');                // "ass" inside a name is fine
    expect(stageName('Dick')).toBe('Dick');
    expect(stageName('Scunthorpe')).toBe('Scunthorpe');
  });

  it('falls back to the first free Guest-N', () => {
    expect(stageName('   ', ['Guest 1', 'Guest 2'])).toBe('Guest 3');
    expect(stageName('Admin', ['Guest 1'])).toBe('Guest 2');
  });

  it('cleanStageName returns empty for pure-symbol input', () => {
    expect(cleanStageName('​​')).toBe('');
  });
});
