/* Bottom sheet: dragging, flicking, reopening, and that the laptop dialog and reduced motion still work.
   Uses the "How to film" sheet on the start screen, so it needs no test clip.
   usage: node test/sheet.mjs [screenshot-dir] */
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync, mkdirSync } from 'node:fs';
import { join, extname, resolve } from 'node:path';

const ROOT = resolve(new URL('..', import.meta.url).pathname), OUT = process.argv[2] && resolve(process.argv[2]);
let pw; try { pw = createRequire(import.meta.url)('playwright'); } catch (e) { pw = createRequire('/opt/node22/lib/node_modules/')('playwright'); }
const T = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.txt': 'text/plain' };
const srv = createServer((q, r) => { const p = join(ROOT, decodeURIComponent(q.url.split('?')[0])); if (!p.startsWith(ROOT) || !existsSync(p) || statSync(p).isDirectory()) { r.writeHead(404); r.end(); return; } r.writeHead(200, { 'content-type': T[extname(p)] || 'application/octet-stream' }); r.end(readFileSync(p)); });
await new Promise(r => srv.listen(0, '127.0.0.1', r));
if (OUT) mkdirSync(OUT, { recursive: true });
const browser = await pw.chromium.launch(), iphone = pw.devices['iPhone 14 Pro'];
let bad = 0; const ok = (name, pass, info) => { if (!pass) bad++; console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${info === undefined ? '' : '  ' + JSON.stringify(info)}`); };

async function start(opts, clock) {
  const ctx = await browser.newContext(opts), page = await ctx.newPage();
  page.setDefaultTimeout(8000); page.on('pageerror', e => ok('no page error', false, String(e)));
  await page.route(/fonts\.(googleapis|gstatic)|cdn\.jsdelivr/, r => r.abort());
  if (clock) await page.clock.install(); /* before the app loads: Motion keeps the frame timer it finds then */
  await page.goto(`http://127.0.0.1:${srv.address().port}/index.html`); await page.waitForFunction(() => window.TL);
  const p = {
    page, ctx,
    state: () => page.evaluate(() => { const s = document.querySelector('#sheet'), c = document.querySelector('#scrim'), r = s.getBoundingClientRect(); return { hidden: s.hidden, top: Math.round(r.top), left: Math.round(r.left), h: Math.round(r.height), dim: +getComputedStyle(c).opacity, scrimHidden: c.hidden, inline: s.style.transform + c.style.opacity, scroll: s.scrollTop, bar: Math.round(document.querySelector('#sheet .grab')?.getBoundingClientRect().top - r.top) }; }),
    tap: () => page.evaluate(() => document.querySelector('#bTips').click()),
    open: async () => { await p.tap(); await p.settled(); },
    /* wait until the sheet has not moved for 6 frames */
    settled: () => page.evaluate(() => new Promise(done => { const s = document.querySelector('#sheet'); let last, n = 0; const f = () => { const v = s.hidden + ':' + s.getBoundingClientRect().top; n = v === last ? n + 1 : 0; last = v; n > 6 ? done() : requestAnimationFrame(f); }; f(); })),
    gone: () => page.waitForFunction(() => document.querySelector('#sheet').hidden, null, { timeout: 3000 }).then(() => true, () => false),
    /* real touch input through the browser; steps are [dy, ms] from the start point. The ms are stamped on
       the events, so finger speed is exact however busy the machine is. */
    async drag(sel, steps, { end = true, mid } = {}) {
      const [x, y] = await page.evaluate(q => { const b = document.querySelector(q).getBoundingClientRect(); return [b.left + b.width / 2, b.top + Math.min(14, b.height / 2)]; }, sel);
      let at = Date.now(); const cdp = p.cdp ||= await ctx.newCDPSession(page), send = (type, dy) => cdp.send('Input.dispatchTouchEvent', { type, timestamp: at / 1000, touchPoints: type === 'touchEnd' ? [] : [{ x, y: y + dy }] });
      await send('touchStart', 0); for (const [dy, ms] of steps) { at += ms; await send('touchMove', dy); await page.waitForTimeout(16); }
      if (mid) await mid(); if (end) await send('touchEnd');
    }
  };
  return p;
}
const ramp = (to, n, ms) => Array.from({ length: n }, (_, i) => [to * (i + 1) / n, ms]);

/* ---------- phone ---------- */
let p = await start(iphone), s, rest;
await p.open(); rest = await p.state();
ok('opens fully, background dimmed, nothing left inline', !rest.hidden && rest.top + rest.h === iphone.viewport.height && rest.dim === 1 && !rest.inline && rest.bar === 0, rest);
if (OUT) await p.page.screenshot({ path: join(OUT, 'sheet-open.png') });

await p.drag('#sheet .grab', ramp(120, 8, 16).concat([[121, 200]]), { mid: async () => { await p.page.waitForTimeout(150); s = await p.state(); if (OUT) await p.page.screenshot({ path: join(OUT, 'sheet-dragging.png') }); } });
ok('follows the finger and the background brightens', Math.abs(s.top - rest.top - 120) <= 2 && s.dim < 0.9 && s.dim > 0.5, s);
await p.settled(); s = await p.state(); ok('short, slow drag springs back open', !s.hidden && s.top === rest.top && !s.inline, s);

await p.drag('#sheet .grab', ramp(60, 6, 16).concat([[60, 300], [64, 90], [68, 4]])); await p.settled(); s = await p.state(); ok('a twitch on letting go is not a flick', !s.hidden && s.top === rest.top, s);

await p.drag('#sheet h2', ramp(-200, 8, 16), { mid: async () => { await p.page.waitForTimeout(150); s = await p.state(); } });
ok('gives a little when pulled up, then stops', rest.top - s.top > 8 && rest.top - s.top <= 28, rest.top - s.top);
await p.settled(); ok('settles back', (await p.state()).top === rest.top);

await p.drag('#sheet .grab', ramp(90, 4, 12)); ok('short fast flick closes', await p.gone());
await p.open(); await p.drag('#sheet .grab', ramp(260, 10, 16).concat(ramp(-70, 4, 12).map(([d, t]) => [260 + d, t]))); await p.settled(); s = await p.state(); ok('flicked back up past half way: stays open', !s.hidden && s.top === rest.top, s);
await p.page.click('#sheet .close'); await p.gone();
await p.open(); await p.drag('#sheet .grab', ramp(330, 14, 16).concat([[331, 200]])); ok('long slow drag closes', await p.gone());
s = await p.state(); ok('closed clean', s.scrimHidden && !s.inline, s);

await p.open(); await p.page.click('#sheet .close'); await p.page.waitForTimeout(80); s = await p.state(); await p.tap(); const s2 = await p.state();
ok('reopened while leaving: carries on from there', !s.hidden && s.top > rest.top && Math.abs(s2.top - s.top) < 160, [s.top, s2.top]);
await p.page.waitForTimeout(700); s = await p.state(); ok('...and stays open', !s.hidden && s.top === rest.top, s);

await p.page.keyboard.press('Escape'); ok('Escape closes', await p.gone());
await p.open(); await p.page.setViewportSize({ width: 852, height: 393 }); await p.settled(); s = await p.state(); ok('turning the phone keeps it on screen', !s.hidden && s.top >= 0 && s.top + s.h <= 393 && !s.inline, s);
await p.page.setViewportSize({ width: 393, height: 480 }); await p.page.click('#sheet .close'); await p.gone(); await p.open(); s = await p.state(); ok('a tall sheet opens at the top', s.scroll === 0, s);
await p.page.evaluate(() => { document.querySelector('#sheet').scrollTop = 60; }); s = await p.state(); ok('bar stays at the top after scrolling', s.scroll > 40 && s.bar === 0, s); await p.drag('#sheet .grab', ramp(90, 4, 12)); ok('bar still works after scrolling', await p.gone());
await p.ctx.close();

/* ---------- caught half way up, on a stopped clock so the moment is exact ---------- */
p = await start(iphone, true); await p.page.clock.pauseAt(Date.now() + 60000);
await p.tap(); await p.page.clock.runFor(110); s = await p.state();
await p.drag('#sheet .grab', [], { end: false }); await p.page.clock.runFor(400); const held = await p.state();
ok('can be caught while opening', s.top > rest.top + 40 && held.top === s.top, [s.top, held.top]);
await p.cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await p.page.clock.runFor(900); ok('...and finishes opening when let go', (await p.state()).top === rest.top); await p.ctx.close();

/* ---------- reduced motion, laptop ---------- */
p = await start({ ...iphone, reducedMotion: 'reduce' });
await p.tap(); await p.page.waitForTimeout(50); s = await p.state(); ok('reduced motion: opens at once', !s.hidden && s.top === rest.top && !s.inline, s);
await p.drag('#sheet .grab', ramp(90, 4, 12)); ok('reduced motion: drag still closes', (await p.gone())); await p.ctx.close();

p = await start({ viewport: { width: 1440, height: 900 } });
await p.open(); await p.page.waitForTimeout(400); const d = await p.state(); ok('laptop: centred dialog', Math.abs(d.top + d.h / 2 - 450) <= 1 && Math.abs(d.left - 440) <= 1 && !d.inline, d);
if (OUT) await p.page.screenshot({ path: join(OUT, 'dialog.png') });
await p.page.mouse.move(700, d.top + 40); await p.page.mouse.down(); await p.page.mouse.move(700, d.top + 300, { steps: 6 }); s = await p.state(); await p.page.mouse.up(); ok('laptop: does not drag', s.top === d.top);
await p.page.mouse.click(60, 450); ok('laptop: click outside closes', await p.gone()); await p.ctx.close();

await browser.close(); srv.close();
console.log(bad ? `${bad} FAILED` : 'all passed'); process.exitCode = bad ? 1 : 0;
