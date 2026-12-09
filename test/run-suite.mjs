/* End-to-end check of the real app in headless Chromium against synthetic clips with known answers.

   usage: node test/run-suite.mjs [scenario ...]      (default: every fixture in test/fixtures)
   env:   MANUAL=0 to skip the tap baseline, JSON=path to write the results, STRICT=1 to fail on wrong results

   For each clip it runs
     auto   - the hands-free flow a user gets: load the video, wait for the result
     manual - the tap fallback: tap the true tee position, then the true in-air position
   and compares tee position, impact frame, tracked points and the stats with the truth. */
import { createServer } from 'node:http';
import { readFileSync, readdirSync, existsSync, writeFileSync, statSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';

const ROOT = resolve(new URL('..', import.meta.url).pathname), FIX = join(ROOT, 'test/fixtures');
const req = createRequire(import.meta.url);
let playwright; try { playwright = req('playwright'); } catch (e) { playwright = createRequire('/opt/node22/lib/node_modules/')('playwright'); }

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webm': 'video/webm', '.mp4': 'video/mp4', '.txt': 'text/plain', '.png': 'image/png' };
function serve() {
  return new Promise(res => {
    const srv = createServer((q, r) => {
      const p = join(ROOT, decodeURIComponent(q.url.split('?')[0]));
      if (!p.startsWith(ROOT) || !existsSync(p) || statSync(p).isDirectory()) { r.writeHead(404); r.end(); return; }
      r.writeHead(200, { 'content-type': TYPES[extname(p)] || 'application/octet-stream' }); r.end(readFileSync(p));
    });
    srv.listen(0, '127.0.0.1', () => res(srv));
  });
}

const END = ['result', 'tee', 'flight', 'lost', 'noimpact', 'error'];
async function runOne(browser, base, name, gt, mode) {
  const ctx = await browser.newContext({ viewport: { width: 430, height: 900 } }), page = await ctx.newPage(), errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  /* keep the run offline and fast: the body model is not part of what is measured here */
  await page.route(/cdn\.jsdelivr|fonts\.(googleapis|gstatic)/, r => r.abort());
  await page.goto(base + '/index.html'); await page.waitForFunction(() => window.TL);
  const t0 = Date.now();
  await page.evaluate(async ({ name, manual }) => { const b = await (await fetch(`/test/fixtures/${name}.webm`)).blob(); window.TL.loadVideo(new File([b], name + '.webm', { type: 'video/webm' }), { manual }); }, { name, manual: mode === 'manual' });
  let state;
  if (mode === 'manual') {
    await page.waitForFunction(() => document.querySelector('#rec').dataset.state === 'tee', null, { timeout: 30000 });
    state = await page.evaluate(async ({ gt }) => {
      const TL = window.TL; await TL.setTee(gt.teeFrame || 0, gt.tee.x, gt.tee.y); const j = await TL.findImpact(); if (j == null) return 'noimpact';
      TL.S.impact = j; TL.S.pts = []; const f = gt.frames.find(p => p.air && p.i >= j + Math.max(2, Math.round(gt.fps * 0.1)));
      await TL.show(f.i); await TL.airTap(f.x, f.y); return document.querySelector('#rec').dataset.state;
    }, { gt: { tee: gt.tee, teeFrame: gt.teeFrame, fps: gt.fps, frames: gt.frames } });
    if (state !== 'result') state = await page.evaluate(() => document.querySelector('#rec').dataset.state);
  }
  try { await page.waitForFunction(end => end.includes(document.querySelector('#rec').dataset.state), END, { timeout: 150000 }); } catch (e) { }
  state = await page.evaluate(() => document.querySelector('#rec').dataset.state);
  const S = await page.evaluate(() => { const S = window.TL.S; return { sure: S.fit ? window.TL.plausible(S.fit) : null, diag: { ...window.TL.diag }, fps: S.fps, N: S.N, W: S.W, H: S.H, dur: S.dur, tee: S.tee, impact: S.impact, pts: S.pts.map(p => ({ i: p.i, x: p.x, y: p.y })), fit: S.fit && { rms: +S.fit.rms.toFixed(2), n: S.fit.pts.length, span: +((S.fit.pts[S.fit.pts.length - 1].i - S.fit.pts[0].i) / S.fps).toFixed(2) }, res: S.res && { carry: S.res.carry, bs: S.res.bs, la: S.res.la, apex: S.res.apex, shape: S.res.shape, rpm: S.res.rpm } }; });
  await ctx.close();
  /* point accuracy: distance from each tracked point to the true ball position in that frame */
  const errs = S.pts.map(p => { const g = gt.frames[p.i]; return g && g.air ? Math.hypot(p.x - g.x, p.y - g.y) : 999; }).sort((a, b) => a - b);
  return {
    name, mode, state, sure: S.sure, video: `${S.W}x${S.H} ${S.fps}fps N${S.N} (truth ${gt.fps}fps N${gt.N}) seeks ${S.diag.seeks} late ${S.diag.late} off ${S.diag.off}`, sec: +((Date.now() - t0) / 1000).toFixed(1), errors,
    teeErr: S.tee ? +Math.hypot(S.tee.x - gt.tee.x, S.tee.y - gt.tee.y).toFixed(1) : null, teeD: S.tee && S.tee.d, impact: S.impact, impactTrue: gt.impact,
    fit: S.fit, pts: S.pts.length, ptsBad: errs.filter(e => e > 3 * gt.tee.d).length, ptErrMed: errs.length ? +errs[errs.length >> 1].toFixed(1) : null,
    res: S.res, truth: { carry: Math.round(gt.stats.carry), bs: Math.round(gt.stats.bs), la: Math.round(gt.stats.la), apex: Math.round(gt.stats.apex) }, ideal: gt.ideal
  };
}

export function verdict(r) {
  if (r.state !== 'result' || !r.res) return 'FAIL';
  const t = r.truth, e = Math.abs(r.res.carry - t.carry) / t.carry, v = Math.abs(r.res.bs - t.bs) / t.bs;
  return e <= 0.08 && v <= 0.08 ? 'PASS' : e <= 0.15 && v <= 0.15 ? 'ROUGH' : 'WRONG';
}

const names = process.argv.slice(2).length ? process.argv.slice(2) : readdirSync(FIX).filter(f => f.endsWith('.webm')).map(f => f.replace(/\.webm$/, '')).sort();
const srv = await serve(), base = `http://127.0.0.1:${srv.address().port}`, browser = await playwright.chromium.launch(), out = [];
try {
  for (const n of names) {
    const gt = JSON.parse(readFileSync(join(FIX, n + '.json'), 'utf8'));
    for (const mode of process.env.MANUAL === '0' ? ['auto'] : ['auto', 'manual']) {
      const r = await runOne(browser, base, n, gt, mode); r.verdict = verdict(r); out.push(r);
      const s = r.res ? `${r.res.carry} yd ${r.res.bs} mph ${r.res.la}° apex ${r.res.apex}` : '-';
      console.log(`${r.verdict.padEnd(5)} ${n.padEnd(10)}${r.sure === false ? '~' : ' '} ${mode.padEnd(6)} ${r.state.padEnd(8)} tee±${r.teeErr ?? '-'} imp ${r.impact ?? '-'}/${r.impactTrue} pts ${r.pts} (bad ${r.ptsBad}, med ${r.ptErrMed ?? '-'}px)  ${s}  | truth ${r.truth.carry} yd ${r.truth.bs} mph ${r.truth.la}° apex ${r.truth.apex}  fit rms ${r.fit ? r.fit.rms + 'px/' + r.fit.span + 's' : '-'}  ${r.sec}s  [${r.video}]${r.errors.length ? '  ERRORS: ' + r.errors.join('; ') : ''}`);
    }
  }
} finally { await browser.close(); srv.close(); }
if (process.env.JSON) writeFileSync(process.env.JSON, JSON.stringify(out, null, 1));
/* STRICT=1 (CI): also fail on any result that is not a PASS. `hard` is allowed to fall back to a tap
   hands-free (the ball is 2-3 px), but must never show a wrong automatic answer. */
/* `hard` (a 2-3 px ball) may fall back to a tap hands-free, and its tap result may be off as long
   as the app labels it a rough estimate; what must never happen is a wrong answer shown as sure */
const bad = r => r.verdict !== 'PASS' && !(r.name === 'hard' && ((r.mode === 'auto' && r.state === 'flight') || (r.mode === 'manual' && r.sure === false)));
const fails = out.filter(r => r.errors.length || (process.env.STRICT === '1' && bad(r)));
if (fails.length) console.log(`${fails.length} failing:`, fails.map(r => `${r.name}/${r.mode}`).join(', '));
process.exitCode = fails.length ? 1 : 0;
