#!/usr/bin/env node
/**
 * jbx-bounds — overlay-vs-rect screenshot check for the 3D jukebox.
 * Loads ?jbdebug, orbits the camera to azimuth 0 / +35 / -35 degrees and
 * verifies each tagged overlay (userData.jbOverlay: strips, lcd, coin,
 * reject, record) projects inside its face rect — fails when an
 * overlay's projected bounds exceed the rect's by > 0.5% of screen
 * width. PNGs land in /tmp/jbx-bounds/.
 *
 *   node scripts/jbx-bounds.mjs [baseUrl]
 */
import { chromium } from 'playwright';
import fs from 'node:fs';

const BASE = process.argv[2] || 'http://127.0.0.1:18671';
const OUT = '/tmp/jbx-bounds';
fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch();
const tv = await browser.newPage({ viewport: { width: 1280, height: 720 } });
await tv.goto(`${BASE}/?jbdebug=1#stage`);
await tv.waitForSelector('.stage-menu-card', { timeout: 30000 });
for (let i = 0; i < 5; i++) {
  await tv.evaluate(() => document.querySelector('.stage-menu-u').click());
  await new Promise(r => setTimeout(r, 300));
}
await tv.waitForSelector('.jb3-root canvas', { state: 'attached', timeout: 90000 });
await tv.waitForFunction(() => {
  let m = 0; window.__jbscene?.traverse(o => { if (o.isMesh) m++; });
  return m > 60;
}, null, { timeout: 240000, polling: 2000 });
await tv.evaluate(() => document.activeElement?.blur?.());
await new Promise(r => setTimeout(r, 8000)); // measured rects + troika warmup

const CHECK = `(() => {
  const T = window.__jbTHREE, cam3 = window.__jbcam3, scene = window.__jbscene, rects = window.__jbrects;
  if (!T || !cam3 || !scene || !rects) return { err: 'missing probes' };
  const W = innerWidth, H = innerHeight, M = W * 0.005;
  const sb = bb => {
    let lo=[1e9,1e9], hi=[-1e9,-1e9];
    for (const x of [bb.min.x,bb.max.x]) for (const y of [bb.min.y,bb.max.y]) for (const z of [bb.min.z,bb.max.z]) {
      const v = new T.Vector3(x,y,z).project(cam3);
      const px=(v.x*.5+.5)*W, py=(.5-v.y*.5)*H;
      lo=[Math.min(lo[0],px),Math.min(lo[1],py)]; hi=[Math.max(hi[0],px),Math.max(hi[1],py)];
    }
    return [lo,hi];
  };
  const rbox = r => sb(new T.Box3(
    new T.Vector3(r.cx-r.width/2, r.cy-r.height/2, r.z-0.06),
    new T.Vector3(r.cx+r.width/2, r.cy+r.height/2, r.z+0.06)));
  const map = { strip:'sel', lcd:'lcd', coin:'coin', reject:'reject', record:'win' };
  const fails=[], worst={};
  scene.traverse(o => {
    const t = o.userData?.jbOverlay, rk = map[t];
    if (!rk || !rects[rk]) return;
    const [lo,hi] = sb(new T.Box3().setFromObject(o)), [rlo,rhi] = rbox(rects[rk]);
    const over = Math.max(rlo[0]-lo[0], hi[0]-rhi[0], rlo[1]-lo[1], hi[1]-rhi[1], 0);
    worst[t] = Math.max(worst[t]||0, over);
    if (over > M) fails.push(t + ' exceeds ' + rk + ' by ' + over.toFixed(1) + 'px');
  });
  return { fails, worst };
})()`;

const fails = [];
for (const [name, deg] of [['az0', 0], ['az+35', 35], ['az-35', -35]]) {
  await tv.evaluate(d => {
    const c = window.__jbcontrols, cam = window.__jbcam;
    if (!c || !cam || !cam.targ) return;
    const baseAz = Math.atan2(cam.pos[0] - cam.targ[0], cam.pos[2] - cam.targ[2]);
    c.rotateAzimuthTo(baseAz + d * Math.PI / 180);
  }, deg);
  await new Promise(r => setTimeout(r, 2500));
  const check = await tv.evaluate(CHECK);
  const data = await tv.evaluate(() => document.querySelector('.jb3-root canvas').toDataURL('image/png'));
  fs.writeFileSync(`${OUT}/${name}.png`, Buffer.from(data.split(',')[1], 'base64'));
  console.log(name, JSON.stringify(check));
  for (const f of check.fails || []) fails.push(`${name}: ${f}`);
}
await browser.close();
if (fails.length) { console.log('FAILS:\n' + fails.join('\n')); process.exit(1); }
console.log('ok — shots in', OUT);
