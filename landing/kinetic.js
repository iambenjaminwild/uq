/**
 * Kinetic word-build — vanilla port of animata's kinetic-center-build.
 * Words appear one at a time and the line recenters as it grows (each new
 * word slides in from the right while existing ones reflow outward), holds,
 * then lifts out. mountKinetic(el, phrases) — phrases = string[][].
 */
(function () {
  const GAP = 10, ENTER_FIRST = 340, ENTER_PUSH = 430, ENTRY_OFFSET = 88,
    EXIT = 260, HOLD = 1600, GAP_MS = 300,
    EASE = 'cubic-bezier(.2,.8,.2,1)', EXIT_EASE = 'cubic-bezier(.4,0,.2,1)';

  const pose = (x, y, scale, blur, opacity) => ({
    transform: `translate(calc(-50% + ${x}px), calc(-50% + ${y}px)) scale(${scale})`,
    filter: `blur(${blur}px)`, opacity,
  });
  const setPose = (el, f) => { el.style.transform = f.transform; el.style.filter = f.filter; el.style.opacity = f.opacity; };
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  function positions(widths) {
    const total = widths.reduce((s, w) => s + w, 0) + GAP * Math.max(0, widths.length - 1);
    let cursor = -total / 2;
    return widths.map(w => { const p = cursor + w / 2; cursor += w + GAP; return p; });
  }

  async function build(line, words) {
    const els = [];
    let pos = [];
    for (let i = 0; i < words.length; i++) {
      const w = document.createElement('span');
      w.className = 'kin-word';
      w.textContent = words[i];
      line.appendChild(w);
      const next = positions([...line.children].map(n => n.offsetWidth));
      const anims = els.map((e, j) => {
        const from = pose(pos[j], 0, 1, 0, 1);
        const to = pose(next[j], 0, 1, 0, 1);
        return e.animate([from, { ...pose((pos[j] + next[j]) / 2, 0, 1, 0.8, 1), offset: 0.52 }, to],
          { duration: ENTER_PUSH, easing: EASE, fill: 'forwards' }).finished.catch(() => {});
      });
      const tx = next[i];
      const start = i === 0 ? pose(0, 6, 0.992, 3.5, 0) : pose(tx + ENTRY_OFFSET, 0, 0.992, 3.5, 0);
      const end = pose(tx, 0, 1, 0, 1);
      setPose(w, start);
      anims.push(w.animate([start, { ...pose(i === 0 ? 0 : tx + ENTRY_OFFSET * 0.28, i === 0 ? 2 : 0, 0.998, 1.3, 0.84), offset: 0.6 }, end],
        { duration: i === 0 ? ENTER_FIRST : ENTER_PUSH, easing: EASE, fill: 'forwards' }).finished.catch(() => {}));
      await Promise.all(anims);
      els.push(w); pos = next;
      els.forEach((e, j) => setPose(e, pose(pos[j], 0, 1, 0, 1)));
      w._x = tx;
    }
    return { els, pos };
  }

  async function exit(line, els, pos) {
    await Promise.all(els.map((e, i) => e.animate(
      [pose(pos[i], 0, 1, 0, 1), { ...pose(pos[i], -3, 1, 1.3, 0.62), offset: 0.52 }, pose(pos[i], -6, 1, 2.5, 0)],
      { duration: EXIT, easing: EXIT_EASE, fill: 'forwards' }).finished.catch(() => {})));
    line.innerHTML = '';
  }

  window.mountKinetic = function (el, phrases, opts) {
    if (!el || !phrases?.length) return;
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce) { el.textContent = phrases[0].join(' '); return; }
    const line = document.createElement('div');
    line.className = 'kin-line';
    el.appendChild(line);
    let i = 0, alive = true;
    const mo = new MutationObserver(() => { if (!document.contains(el)) { alive = false; mo.disconnect(); } });
    mo.observe(document.documentElement, { childList: true, subtree: true });
    (async () => {
      await sleep(opts?.delay ?? 400);
      while (alive && document.contains(el)) {
        const { els, pos } = await build(line, phrases[i]);
        if (!alive) return;
        await sleep(opts?.holdMs ?? HOLD);
        await exit(line, els, pos);
        i = (i + 1) % phrases.length;
        await sleep(GAP_MS);
      }
    })();
  };
})();

// Typewriter: types phrases char-by-char, backspaces only to the longest
// common prefix, and loops. Used for the hero 'for every ___' line.
(function () {
  function commonPrefix(a, b) {
    let i = 0;
    while (i < a.length && i < b.length && a[i] === b[i]) i++;
    return i;
  }
  window.mountTyper = function (el, phrases, opts) {
    if (!el || !phrases?.length) return;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      el.textContent = phrases[0];
      return;
    }
    const typeMs = opts?.typeMs ?? 62, delMs = opts?.delMs ?? 34,
      holdMs = opts?.holdMs ?? 2100, gapMs = opts?.gapMs ?? 420;
    let pi = 0, ci = phrases[0].length, mode = 'hold';
    el.textContent = phrases[0];
    let timer;
    function tick() {
      const cur = phrases[pi], next = phrases[(pi + 1) % phrases.length];
      if (mode === 'hold') { mode = 'del'; timer = setTimeout(tick, holdMs); return; }
      if (mode === 'del') {
        const stop = commonPrefix(cur, next);
        if (ci > stop) { el.textContent = cur.slice(0, --ci); timer = setTimeout(tick, delMs); return; }
        pi = (pi + 1) % phrases.length; mode = 'gap'; timer = setTimeout(tick, gapMs); return;
      }
      if (mode === 'gap') { mode = 'type'; timer = setTimeout(tick, 0); return; }
      const target = phrases[pi];
      if (ci < target.length) { el.textContent = target.slice(0, ++ci); timer = setTimeout(tick, typeMs); return; }
      mode = 'hold'; timer = setTimeout(tick, 10);
    }
    const mo = new MutationObserver(() => { if (!document.contains(el)) { clearTimeout(timer); mo.disconnect(); } });
    mo.observe(document.documentElement, { childList: true, subtree: true });
    timer = setTimeout(tick, opts?.delay ?? 900);
  };
})();
