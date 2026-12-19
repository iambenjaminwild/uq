/**
 * shareCard.ts — renders the end-of-night share card as a vertical PNG.
 *
 * Pure client-side canvas — no server, no fonts beyond system stack, no
 * external assets (avatars are emoji/text). Output is a 1080×1920 (9:16)
 * image sized for stories/messaging apps.
 */

export interface ShareCardPlayer {
  name: string;
  color: string;
  avatar?: string;
  avatarUrl?: string | null;
  total: number;
}

export interface ShareCardAward {
  icon: string;
  title: string;
  winnerName: string;
  statLabel?: string;
}

export interface ShareCardInput {
  players: ShareCardPlayer[];   // cumulative night totals, pre-sorted or not
  awards: ShareCardAward[];     // up to ~4 shown
  stats: { label: string; value: string }[]; // the "funniest stat" lines
  code?: string;
  songs: number;
  url?: string;
}

const W = 1080;
const H = 1920;

const FONT = '"Segoe UI", -apple-system, BlinkMacSystemFont, system-ui, sans-serif';

function rr(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function trunc(ctx: CanvasRenderingContext2D, text: string, maxW: number): string {
  if (ctx.measureText(text).width <= maxW) return text;
  let t = text;
  while (t.length > 1 && ctx.measureText(`${t.slice(0, -1)}…`).width > maxW) t = t.slice(0, -1);
  return `${t}…`;
}

export async function renderShareCard(input: ShareCardInput): Promise<Blob | null> {
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  /* ---- backdrop ---- */
  const bg = ctx.createLinearGradient(0, 0, W * 0.4, H);
  bg.addColorStop(0, '#1b0b33');
  bg.addColorStop(0.55, '#2a0f4a');
  bg.addColorStop(1, '#150a26');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  const glow1 = ctx.createRadialGradient(W * 0.15, H * 0.1, 0, W * 0.15, H * 0.1, 560);
  glow1.addColorStop(0, 'rgba(236,72,153,0.28)');
  glow1.addColorStop(1, 'rgba(236,72,153,0)');
  ctx.fillStyle = glow1;
  ctx.fillRect(0, 0, W, H);
  const glow2 = ctx.createRadialGradient(W * 0.9, H * 0.28, 0, W * 0.9, H * 0.28, 620);
  glow2.addColorStop(0, 'rgba(121,0,232,0.32)');
  glow2.addColorStop(1, 'rgba(121,0,232,0)');
  ctx.fillStyle = glow2;
  ctx.fillRect(0, 0, W, H);

  const M = 72; // margin
  let y = M;

  /* ---- wordmark ---- */
  const gradText = ctx.createLinearGradient(M, 0, M + 620, 0);
  gradText.addColorStop(0, '#a855f7');
  gradText.addColorStop(0.5, '#ec4899');
  gradText.addColorStop(1, '#f97316');
  ctx.fillStyle = gradText;
  ctx.font = `italic 900 96px ${FONT}`;
  ctx.textBaseline = 'top';
  ctx.fillText('UQ STAGE', M, y);
  y += 116;
  ctx.fillStyle = 'rgba(255,255,255,0.75)';
  ctx.font = `700 40px ${FONT}`;
  ctx.fillText('NIGHT RECAP', M + 4, y);
  ctx.fillStyle = 'rgba(255,255,255,0.45)';
  ctx.font = `500 34px ${FONT}`;
  const when = new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
  ctx.textAlign = 'right';
  ctx.fillText(when, W - M, y + 2);
  ctx.textAlign = 'left';
  y += 88;

  /* ---- podium ---- */
  const podium = [...input.players].sort((a, b) => b.total - a.total).slice(0, 3);
  const medals = ['🥇', '🥈', '🥉'];
  if (podium.length) {
    ctx.fillStyle = 'rgba(255,255,255,0.07)';
    rr(ctx, M, y, W - M * 2, 560, 40);
    ctx.fill();
    let py = y + 44;
    ctx.font = `800 40px ${FONT}`;
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    ctx.fillText('TOP OF THE NIGHT', M + 44, py);
    py += 74;
    podium.forEach((p, i) => {
      const rowY = py + i * 142;
      // avatar disc
      ctx.fillStyle = p.color || '#7900e8';
      ctx.beginPath();
      ctx.arc(M + 96, rowY + 48, 52, 0, Math.PI * 2);
      ctx.fill();
      ctx.font = `64px ${FONT}`;
      ctx.textAlign = 'center';
      ctx.fillText(p.avatar || '🎤', M + 96, rowY + 22);
      ctx.textAlign = 'left';
      // medal + name + score
      ctx.font = `56px ${FONT}`;
      ctx.fillText(medals[i] ?? '', M + 172, rowY + 24);
      ctx.font = `800 54px ${FONT}`;
      ctx.fillStyle = '#fff';
      ctx.fillText(trunc(ctx, p.name, 480), M + 252, rowY + 26);
      ctx.textAlign = 'right';
      ctx.font = `800 54px ${FONT}`;
      ctx.fillStyle = i === 0 ? '#facc15' : 'rgba(255,255,255,0.85)';
      ctx.fillText(p.total.toLocaleString(), W - M - 44, rowY + 26);
      ctx.textAlign = 'left';
    });
    y += 560 + 40;
  }

  /* ---- awards ---- */
  const awards = input.awards.slice(0, 4);
  if (awards.length) {
    ctx.font = `800 40px ${FONT}`;
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    ctx.fillText('AWARDS', M + 4, y);
    y += 66;
    for (const a of awards) {
      ctx.fillStyle = 'rgba(255,255,255,0.07)';
      rr(ctx, M, y, W - M * 2, 132, 30);
      ctx.fill();
      ctx.font = `56px ${FONT}`;
      ctx.fillText(a.icon, M + 32, y + 36);
      ctx.font = `800 42px ${FONT}`;
      ctx.fillStyle = '#fff';
      ctx.fillText(trunc(ctx, a.title, 520), M + 122, y + 22);
      ctx.font = `500 34px ${FONT}`;
      ctx.fillStyle = 'rgba(255,255,255,0.65)';
      ctx.fillText(trunc(ctx, `${a.winnerName}${a.statLabel ? ` · ${a.statLabel}` : ''}`, 560), M + 122, y + 76);
      y += 152;
    }
    y += 24;
  }

  /* ---- funniest stats ---- */
  if (input.stats.length) {
    ctx.fillStyle = 'rgba(250,204,21,0.12)';
    rr(ctx, M, y, W - M * 2, 76 + input.stats.length * 62, 30);
    ctx.fill();
    ctx.strokeStyle = 'rgba(250,204,21,0.35)';
    ctx.lineWidth = 2;
    rr(ctx, M, y, W - M * 2, 76 + input.stats.length * 62, 30);
    ctx.stroke();
    let sy = y + 26;
    for (const s of input.stats.slice(0, 3)) {
      ctx.font = `600 34px ${FONT}`;
      ctx.fillStyle = 'rgba(255,255,255,0.7)';
      ctx.fillText(trunc(ctx, s.label, 460), M + 36, sy);
      ctx.font = `800 34px ${FONT}`;
      ctx.fillStyle = '#fde68a';
      ctx.textAlign = 'right';
      ctx.fillText(trunc(ctx, s.value, 380), W - M - 36, sy);
      ctx.textAlign = 'left';
      sy += 62;
    }
  }

  /* ---- footer ---- */
  ctx.textAlign = 'center';
  ctx.font = `italic 700 44px ${FONT}`;
  const fgrad = ctx.createLinearGradient(W / 2 - 300, 0, W / 2 + 300, 0);
  fgrad.addColorStop(0, '#a855f7');
  fgrad.addColorStop(1, '#ec4899');
  ctx.fillStyle = fgrad;
  ctx.fillText(`${input.songs} song${input.songs === 1 ? '' : 's'} sung${input.code ? ` · room ${input.code}` : ''}`, W / 2, H - 168);
  ctx.font = `600 34px ${FONT}`;
  ctx.fillStyle = 'rgba(255,255,255,0.55)';
  ctx.fillText(input.url ?? 'play.benjaminwild.co.uk — your phone is the mic', W / 2, H - 104);
  ctx.textAlign = 'left';

  return new Promise<Blob | null>(res => canvas.toBlob(res, 'image/png'));
}

/** Best-available share: Web Share w/ file → clipboard download → nothing. */
export async function shareCardImage(blob: Blob, filename: string): Promise<'shared' | 'downloaded' | 'failed'> {
  const file = new File([blob], filename, { type: 'image/png' });
  const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
  try {
    if (nav.canShare?.({ files: [file] }) && navigator.share) {
      await navigator.share({ files: [file], title: 'UQ Stage — night recap' });
      return 'shared';
    }
  } catch { /* user cancelled or unsupported → fall through to download */ }
  try {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
    return 'downloaded';
  } catch {
    return 'failed';
  }
}
