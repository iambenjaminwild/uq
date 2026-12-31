/** 10-foot D-pad navigation for the TV — arrow keys / remote / gamepad move a
 *  real DOM focus between the nearest on-screen controls in that direction.
 *  Active only in phases that don't already own arrow keys (mode-select grid
 *  and the song carousel have bespoke handlers). */

const FOCUSABLE = 'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex="-1"])';
const PAD_DEADZONE = 0.55;
const PAD_REPEAT_MS = 190;

function visibles(root: ParentNode): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE))
    .filter(el => el.offsetParent !== null && !el.closest('[aria-hidden="true"]'));
}

function center(r: DOMRect) { return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }

/** Score candidate `cand` for a move in `dir` from `from` — primary-axis
 *  distance plus a steep penalty for being off-axis or backwards. */
function score(from: DOMRect, cand: DOMRect, dir: 'up' | 'down' | 'left' | 'right'): number {
  const a = center(from), b = center(cand);
  const dx = b.x - a.x, dy = b.y - a.y;
  const horiz = dir === 'left' || dir === 'right';
  const fwd = dir === 'left' ? -dx : dir === 'right' ? dx : dir === 'up' ? -dy : dy;
  if (fwd <= 4) return Infinity;                      // not in that direction
  const side = horiz ? Math.abs(dy) : Math.abs(dx);
  return fwd + side * (horiz ? 2.6 : 3.2);            // prefer staying in the row/column
}

export function dpadNext(dir: 'up' | 'down' | 'left' | 'right', root: ParentNode = document): boolean {
  const els = visibles(root);
  if (!els.length) return false;
  const cur = document.activeElement as HTMLElement | null;
  if (!cur || !els.includes(cur)) {
    const first = els.find(el => el.hasAttribute('data-dpad-default'))
      ?? els.find(el => el.classList.contains('primary'))
      ?? els[0];
    first.focus({ preventScroll: true });
    first.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    return true;
  }
  const from = cur.getBoundingClientRect();
  let best: HTMLElement | null = null; let bestScore = Infinity;
  for (const el of els) {
    if (el === cur) continue;
    const s = score(from, el.getBoundingClientRect(), dir);
    if (s < bestScore) { bestScore = s; best = el; }
  }
  if (!best) return false;
  best.focus({ preventScroll: true });
  best.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  return true;
}

const KEY_DIR: Record<string, 'up' | 'down' | 'left' | 'right' | undefined> = {
  ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
};

/** Installs arrow-key + gamepad spatial nav while `active`. Returns nothing —
 *  Enter/Space work natively on the focused element; Escape is left to the
 *  phase's own handler (it usually means "back"). */
export function installStageDpad(active: boolean, root: () => ParentNode): () => void {
  if (!active) return () => {};
  const typing = () => {
    const t = document.activeElement?.tagName;
    return t === 'INPUT' || t === 'TEXTAREA' || t === 'SELECT';
  };
  const onKey = (e: KeyboardEvent) => {
    const dir = KEY_DIR[e.key];
    if (!dir || typing()) return;
    if (dpadNext(dir, root())) e.preventDefault();
  };
  window.addEventListener('keydown', onKey);

  // Standard-mapping gamepad: dpad 12–15 / left stick move, button 0 confirms.
  let dirHeld = false; let okHeld = false; let lastMove = 0; let raf = 0;
  const poll = () => {
    const pad = (navigator.getGamepads?.() ?? []).find(p => p && p.connected);
    if (pad) {
      const b = (i: number) => !!pad.buttons[i]?.pressed;
      const ax = pad.axes[0] ?? 0, ay = pad.axes[1] ?? 0;
      const dir =
        b(12) || ay < -PAD_DEADZONE ? 'up' :
        b(13) || ay > PAD_DEADZONE ? 'down' :
        b(14) || ax < -PAD_DEADZONE ? 'left' :
        b(15) || ax > PAD_DEADZONE ? 'right' : null;
      const now = performance.now();
      if (dir && (!dirHeld || now - lastMove > PAD_REPEAT_MS) && !typing()) {
        if (dpadNext(dir, root())) lastMove = now;
      }
      dirHeld = !!dir;
      if (b(0) && !okHeld) (document.activeElement as HTMLElement | null)?.click?.();
      okHeld = b(0);
    }
    raf = requestAnimationFrame(poll);
  };
  raf = requestAnimationFrame(poll);

  return () => { window.removeEventListener('keydown', onKey); cancelAnimationFrame(raf); };
}
