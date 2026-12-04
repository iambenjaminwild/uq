import iconv from 'iconv-lite';

const VOWELS = /[aeiouàáâäèéêëìíîïòóôöùúûü]/i;

/**
 * Detect encoding of a .ult file. UltraStar files are usually UTF-8 or
 * Windows-1252. We check for a BOM, then try strict UTF-8; on failure we
 * assume CP1252 (superset of Latin-1, covers most Western European files).
 */
export function decodeUlt(buffer: Buffer): string {
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return buffer.subarray(3).toString('utf8');
  }
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return buffer.subarray(2).toString('utf16le');
  }
  const utf8 = buffer.toString('utf8');
  // strict check: re-encode and compare? cheaper: look for U+FFFD replacement chars
  if (!utf8.includes('\uFFFD')) {
    return utf8;
  }
  return iconv.decode(buffer, 'cp1252');
}

/** Does a string contain at least one vowel (cheap "is this real text" check)? */
export function looksLikeText(s: string): boolean {
  return VOWELS.test(s);
}
