/** Magic-byte content sniffing for uploads — never trust the file name.
 *  kind buckets let routes accept/reject without enumerating every codec. */

export type SniffKind = 'audio' | 'video' | 'image' | 'markup' | 'archive' | 'unknown';

export interface Sniff { kind: SniffKind; mime: string; ext?: string }

const at = (b: Buffer, sig: string | number[], off = 0): boolean => {
  if (typeof sig === 'string') return b.subarray(off, off + sig.length).toString('latin1') === sig;
  return sig.every((v, i) => b[off + i] === v);
};

const MARKUP_RE = /^\s*(<\?xml|<!doctype\s+html|<html[\s>]|<svg[\s>])/i;

export function sniffBytes(buf: Buffer): Sniff {
  if (buf.length >= 8) {
    // markup first — SVG covers are an XSS vector when served as images
    const head = buf.subarray(0, Math.min(512, buf.length)).toString('utf8');
    if (MARKUP_RE.test(head)) {
      return head.match(/<svg[\s>]/i)
        ? { kind: 'markup', mime: 'image/svg+xml', ext: '.svg' }
        : { kind: 'markup', mime: 'text/html', ext: '.html' };
    }
    if (at(buf, [0xff, 0xd8, 0xff])) return { kind: 'image', mime: 'image/jpeg', ext: '.jpg' };
    if (at(buf, [0x89, 0x50, 0x4e, 0x47])) return { kind: 'image', mime: 'image/png', ext: '.png' };
    if (at(buf, 'GIF8')) return { kind: 'image', mime: 'image/gif', ext: '.gif' };
    if (at(buf, 'RIFF') && at(buf, 'WEBP', 8)) return { kind: 'image', mime: 'image/webp', ext: '.webp' };
    if (at(buf, 'BM')) return { kind: 'image', mime: 'image/bmp', ext: '.bmp' };
    if (at(buf, 'RIFF') && at(buf, 'WAVE', 8)) return { kind: 'audio', mime: 'audio/wav', ext: '.wav' };
    if (at(buf, 'RIFF') && at(buf, 'AVI ', 8)) return { kind: 'video', mime: 'video/x-msvideo', ext: '.avi' };
    if (at(buf, 'fLaC')) return { kind: 'audio', mime: 'audio/flac', ext: '.flac' };
    if (at(buf, 'OggS')) return { kind: 'audio', mime: 'audio/ogg', ext: '.ogg' };
    if (at(buf, 'ID3') || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0)) {
      return { kind: 'audio', mime: 'audio/mpeg', ext: '.mp3' };
    }
    if (at(buf, [0x1a, 0x45, 0xdf, 0xa3])) return { kind: 'video', mime: 'video/x-matroska', ext: '.mkv' };
    // ISO-BMFF (mp4/mov/m4a/m4v) — box size then `ftyp` at offset 4
    if (at(buf, 'ftyp', 4)) {
      const brand = buf.subarray(8, 12).toString('latin1');
      if (/^(M4A|M4B)/i.test(brand)) return { kind: 'audio', mime: 'audio/mp4', ext: '.m4a' };
      if (/^(qt)/.test(brand)) return { kind: 'video', mime: 'video/quicktime', ext: '.mov' };
      return { kind: 'video', mime: 'video/mp4', ext: '.mp4' };
    }
    if (at(buf, [0x50, 0x4b, 0x03, 0x04])) return { kind: 'archive', mime: 'application/zip', ext: '.zip' };
  }
  return { kind: 'unknown', mime: 'application/octet-stream' };
}
