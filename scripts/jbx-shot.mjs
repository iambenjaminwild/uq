/** Quick shot against the persistent fixture server on :18671.
 *  usage: node jbx-shot.mjs <outname> [extraQuery] [key] [pickSecs] */
import { chromium } from 'playwright';
import { openJukebox } from './jb-open.mjs';

const [,, out = 'shot', q = '', key = '', pick = ''] = process.argv;
const browser = await chromium.launch();
const tv = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
tv.on('pageerror', e => console.log('[err]', String(e)));
tv.on('console', m => { if (m.text().includes('jbcam')) console.log('[pg]', m.text()); });
await tv.goto(`http://127.0.0.1:18671/${q}#stage`);
await tv.waitForSelector('.stage-menu-card', { timeout: 20000 });
await openJukebox(tv);
await tv.waitForSelector('.jb3-root.gl canvas', { timeout: 90000 });
await tv.evaluate(() => { window.__keys = []; addEventListener('keydown', e => __keys.push(e.key + '@' + (e.target?.tagName ?? '?'))); });
await new Promise(r => setTimeout(r, 5000));
if (pick) {
  await tv.evaluate(() => {
    const btn = document.querySelector('.j3d-a11y li:nth-child(3) button');
    btn.style.cssText = 'position:fixed;left:8px;top:8px;clip:auto;width:auto;height:auto;';
    btn.click();
  });
  await new Promise(r => setTimeout(r, Number(pick) * 1000));
}
if (key) {
  await tv.keyboard.press(key);
  await new Promise(r => setTimeout(r, 800));
  await tv.screenshot({ path: `/tmp/jbx3d-pr3/${out}-early.png`, timeout: 60000 });
  await new Promise(r => setTimeout(r, 1600));
  console.log('keys seen:', await tv.evaluate(() => window.__keys.join(',')),
    'cam:', JSON.stringify(await tv.evaluate(() => window.__jbcam)));
}
await tv.screenshot({ path: `/tmp/jbx3d-pr3/${out}.png`, timeout: 60000 });
console.log('wrote', out);
await browser.close();
