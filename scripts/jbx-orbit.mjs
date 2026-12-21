/** Orbit parallax check: window zone, rotate azimuth -40/0/+40 deg.
 *  usage: node jbx-orbit.mjs [baseName] */
import { chromium } from 'playwright';
import { openJukebox } from './jb-open.mjs';

const base = process.argv[2] ?? 'orb';
const browser = await chromium.launch();
const tv = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
tv.on('pageerror', e => console.log('[err]', String(e)));
await tv.goto('http://127.0.0.1:18671/?jbdebug=1#stage');
await tv.waitForSelector('.stage-menu-card', { timeout: 20000 });
await openJukebox(tv);
await tv.waitForSelector('.jb3-root.gl canvas', { timeout: 90000 });
await new Promise(r => setTimeout(r, 6000));
await tv.keyboard.press('3');
await new Promise(r => setTimeout(r, 2500));
for (const deg of [-40, 0, 40]) {
  await tv.evaluate(async d => {
    const c = window.__jbcontrols;
    const az = c.azimuthAngle;
    await c.rotate((d * Math.PI / 180) - az, 0, true);
  }, deg);
  await new Promise(r => setTimeout(r, 1200));
  await tv.screenshot({ path: `/tmp/jbx3d-pr3/${base}${deg >= 0 ? '+' : ''}${deg}.png`, timeout: 60000 });
  console.log('wrote', base, deg);
}
await browser.close();
