/* Unit test for the swing measurements (js/swing.js computeSwing + notes) with synthetic body
   keypoints whose answers are known: 3:1 tempo, hips pushed 3 in toward the ball, head dipped 2.5 in.
   MoveNet itself is not exercised here (that needs real footage); this checks the maths on top of it.
   usage: node test/swing-unit.mjs */
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname, resolve } from 'node:path';

const ROOT = resolve(new URL('..', import.meta.url).pathname);
let pw; try { pw = createRequire(import.meta.url)('playwright'); } catch (e) { pw = createRequire('/opt/node22/lib/node_modules/')('playwright'); }
const T = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
const srv = createServer((q, r) => { const p = join(ROOT, q.url.split('?')[0]); if (!p.startsWith(ROOT) || !existsSync(p) || statSync(p).isDirectory()) { r.writeHead(404); r.end(); return; } r.writeHead(200, { 'content-type': T[extname(p)] || 'application/octet-stream' }); r.end(readFileSync(p)); });
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const b = await pw.chromium.launch(), page = await b.newPage();
await page.route(/cdn\.jsdelivr|fonts\./, r => r.abort());
await page.goto(`http://127.0.0.1:${srv.address().port}/index.html`); await page.waitForFunction(() => window.TL);

const cases = {
  /* everything as designed */
  faulty: { tempo: 3.0, hip: 3.0, dip: 2.5 },
  /* a clean swing: nothing should be flagged */
  clean: { tempo: 3.0, hip: 0.3, dip: 0.3 },
  /* rushed transition */
  quick: { tempo: 1.8, hip: 0.5, dip: 0.5 }
};
let fail = 0;
for (const [name, want] of Object.entries(cases)) {
  const got = await page.evaluate(async want => {
    const { computeSwing, notes } = await import('/js/swing.js'), { S } = await import('/js/engine.js');
    const fps = 30, imp = 100, d = 12, inch = d / 1.68 /* px per inch at the ball */, Tp = 130 /* torso px, 18 in */;
    Object.assign(S, { fps, impact: imp, fit: null, tee: { x: 700, y: 1500, d } });
    const down = 0.25, back = down * want.tempo, i0 = imp - Math.round(2.4 * fps), top = imp - down * fps, start = top - back * fps;
    const F = [];
    for (let i = i0; i <= imp + 27; i++) {
      /* phase 0 at address, 1 at top, 2 at impact */
      const ph = i < start ? 0 : i < top ? (i - start) / (top - start) : i < imp ? 1 + (i - top) / (imp - top) : 2 + (i - imp) / 10;
      const s = x => x * x * (3 - 2 * x), down01 = ph <= 1 ? 0 : Math.min(1, ph - 1);
      const hipX = 560 + want.hip * inch * s(down01), hipY = 1100, headDip = (ph > 1 && ph <= 2 ? want.dip * inch * Math.sin(down01 * Math.PI / 2) : ph > 2 ? want.dip * inch : 0);
      const shX = hipX + 40, shY = hipY - Tp;
      /* hands: low at address, high at the top, back down at impact, up again in the finish */
      const handH = ph <= 1 ? s(ph) : ph <= 2 ? 1 - s(ph - 1) : Math.min(1, (ph - 2) * 1.5);
      const hn = [shX + 60 - handH * 30, hipY + 60 - handH * 320];
      const head = [610, 1100 - Tp - 60 + headDip]; /* head stays put sideways */
      const kp = Array.from({ length: 17 }, () => [0, 0, 0.9]);
      for (let k = 0; k < 5; k++) kp[k] = [head[0] + (k - 2) * 4, head[1], 0.9];
      kp[5] = [shX - 20, shY, 0.9]; kp[6] = [shX + 20, shY, 0.9]; kp[7] = [shX, shY + 80, 0.9]; kp[8] = [shX + 30, shY + 80, 0.9];
      kp[9] = [...hn, 0.9]; kp[10] = [hn[0] + 6, hn[1], 0.9];
      kp[11] = [hipX - 20, hipY, 0.9]; kp[12] = [hipX + 20, hipY, 0.9];
      /* knees ~25° flexed toward the ball */ kp[13] = [hipX - 20 + 31, hipY + 140, 0.9]; kp[14] = [hipX + 20 + 31, hipY + 140, 0.9]; kp[15] = [560 - 20, hipY + 280, 0.9]; kp[16] = [560 + 20, hipY + 280, 0.9]; /* feet planted */
      F.push({ i, kp });
    }
    const sw = computeSwing(F), N = notes(sw, { shape: 'Straight', st: { curve: 0 }, rpm: 2600, la: 13 }, 'R', 'driver');
    return { tempo: sw.tempo, hip: sw.hip, dip: sw.dip, back: sw.back, down: sw.down, err: sw.err, fixes: N.W.map(w => w.h), good: N.G.map(g => g.h) };
  }, want);
  const ok = !got.err && Math.abs(got.tempo - want.tempo) <= 0.35 && Math.abs(got.hip - want.hip) <= 0.5 && Math.abs(got.dip - want.dip) <= 0.5;
  const flags = name === 'faulty' ? got.fixes.includes('Hips moved toward the ball') && got.fixes.includes('Head dropped on the way down')
    : name === 'clean' ? got.fixes.length === 0 && got.good.includes('Good tempo') : got.fixes.includes('Quick from the top');
  if (!(ok && flags)) fail++;
  console.log(`${ok && flags ? 'PASS' : 'FAIL'} ${name.padEnd(7)} tempo ${got.tempo?.toFixed(2)} (want ${want.tempo})  hips ${got.hip?.toFixed(2)} in (want ${want.hip})  head dip ${got.dip?.toFixed(2)} in (want ${want.dip})  fixes: ${got.fixes.join(', ') || '-'}  good: ${got.good.join(', ') || '-'}`);
}
await b.close(); srv.close();
process.exitCode = fail ? 1 : 0;
