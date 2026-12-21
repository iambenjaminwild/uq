/** Quick UQ LIVE! shot against the persistent fixture server on :18671.
 *  usage: node uq-shot.mjs <outname> [waitScene] [actionsJson]
 *  actionsJson: e.g. '[["spin",{"playerId":"X","power":0.7}],["pause",{}]]' */
import { chromium } from 'playwright';

const [,, out = 'uq', waitScene = '', actions = '', q = ''] = process.argv;
const BASE = 'http://127.0.0.1:18671';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const api = (route, body) => fetch(`${BASE}${route}`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}),
});
const stage = () => fetch(`${BASE}/api/stage`).then(r => r.json());

const browser = await chromium.launch();
const tv = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
tv.on('pageerror', e => console.log('[err]', String(e)));
tv.on('console', m => { if (m.type() === 'error') console.log('[console]', m.text()); });
await tv.goto(`${BASE}/${q}#stage`);
await tv.waitForSelector('.uqlive-root canvas', { timeout: 90000 });
await sleep(3000);
if (waitScene) {
  for (let i = 0; i < 90; i++) {
    const s = await stage();
    if (s.uqLive?.scene === waitScene) break;
    await sleep(1000);
  }
  console.log('scene:', (await stage()).uqLive?.scene);
  await sleep(2500); // camera settle
}
if (actions) {
  for (const a of JSON.parse(actions)) {
    const [act, body] = a;
    if (act === 'waitWheel') { // poll for a wheel state, e.g. ["waitWheel","landed"]
      for (let i = 0; i < 60; i++) {
        const s = await stage();
        if (s.uqLive?.wheel?.state === body) break;
        await sleep(250);
      }
      console.log('wheel:', (await stage()).uqLive?.wheel?.state);
      continue;
    }
    const b = { ...body };
    if (b.playerId === 'AUTO') b.playerId = (await stage()).uqLive?.wheel?.spinnerId ?? (await stage()).uqLive?.contestants?.[0]?.playerId;
    const r = await api(`/api/stage/uqlive/${act}`, b);
    console.log(`action ${act}:`, r.status);
    await sleep(800);
  }
  await sleep(1200);
}
await tv.screenshot({ path: `/tmp/uql3d/${out}.png`, timeout: 60000 });
console.log('wrote', out);
await browser.close();
