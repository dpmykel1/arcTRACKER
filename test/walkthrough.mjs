/* Screenshots of the whole flow on a phone and a laptop, and a check for console errors.
   usage: node test/walkthrough.mjs [out-dir] [scenario]     (default test/out, phone)
   env:   ONLY=phone|laptop */
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync, mkdirSync } from 'node:fs';
import { join, extname, resolve } from 'node:path';

const ROOT = resolve(new URL('..', import.meta.url).pathname), OUT = resolve(process.argv[2] || join(ROOT, 'test/out')), NAME = process.argv[3] || 'phone';
let pw; try { pw = createRequire(import.meta.url)('playwright'); } catch (e) { pw = createRequire('/opt/node22/lib/node_modules/')('playwright'); }
const T = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webm': 'video/webm', '.txt': 'text/plain' };
const srv = createServer((q, r) => { const p = join(ROOT, decodeURIComponent(q.url.split('?')[0])); if (!p.startsWith(ROOT) || !existsSync(p) || statSync(p).isDirectory()) { r.writeHead(404); r.end(); return; } r.writeHead(200, { 'content-type': T[extname(p)] || 'application/octet-stream' }); r.end(readFileSync(p)); });
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}`, tf = join(ROOT, 'test/vendor/tf.min.js');
mkdirSync(OUT, { recursive: true });
const browser = await pw.chromium.launch(), errors = [];
const devices = { phone: { ...pw.devices['iPhone 14 Pro'] }, laptop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 } };
for (const [dev, opts] of Object.entries(devices)) {
  if (process.env.ONLY && process.env.ONLY !== dev) continue;
  const ctx = await browser.newContext(opts), page = await ctx.newPage();
  page.on('pageerror', e => errors.push(`${dev}: ${e}`));
  page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(`${dev}: ${m.text()}`); });
  await page.route(/fonts\.(googleapis|gstatic)/, r => r.abort());
  await page.route(/cdn\.jsdelivr/, r => existsSync(tf) ? r.fulfill({ path: tf, contentType: 'text/javascript' }) : r.abort());
  const shot = async n => { await page.screenshot({ path: join(OUT, `${dev}-${n}.png`) }); };
  await page.goto(base + '/index.html'); await page.waitForFunction(() => window.TL); await page.waitForTimeout(4500); await shot('01-start');
  page.evaluate(async n => { const b = await (await fetch(`/test/fixtures/${n}.webm`)).blob(); await window.TL.loadVideo(new File([b], n + '.webm', { type: 'video/webm' })); }, NAME);
  await page.waitForFunction(() => document.querySelector('#rec').dataset.state === 'find', null, { timeout: 30000 }); await page.waitForTimeout(400); await shot('02-finding-ball');
  await page.waitForFunction(() => document.querySelector('#rec').dataset.state === 'track', null, { timeout: 90000 }); await page.waitForTimeout(2500); await shot('03-tracking');
  await page.waitForFunction(() => ['result', 'tee', 'flight', 'lost'].includes(document.querySelector('#rec').dataset.state), null, { timeout: 240000 });
  const st = await page.evaluate(() => document.querySelector('#rec').dataset.state);
  if (st !== 'result') { errors.push(`${dev}: ended in state ${st}`); await shot('04-fallback'); await ctx.close(); continue; }
  await page.waitForTimeout(1500); await shot('04-result-inflight');
  await page.waitForTimeout(9000); await shot('05-result-landed');
  await page.click('#aSwing'); await page.waitForTimeout(1200); await shot('06-swing-tips');
  await page.keyboard.press('Escape'); await page.waitForTimeout(500);
  await page.click('#rClose'); await page.waitForTimeout(800); await shot('07-back-to-start');
  await ctx.close();
}
await browser.close(); srv.close();
console.log(errors.length ? 'ERRORS:\n' + errors.join('\n') : 'no console errors', '\nscreenshots in', OUT);
process.exitCode = errors.length ? 1 : 0;
