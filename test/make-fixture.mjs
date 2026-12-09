/* Renders a synthetic "filmed from behind" drive with known ground truth, using the app's
   own camera and ball-flight model (js/physics.js), and encodes it with ffmpeg.

   usage: node test/make-fixture.mjs <scenario> <out-dir>
   writes <out-dir>/<scenario>.webm and <out-dir>/<scenario>.json (ground truth)

   Scenarios range from easy (big ball, clean) to hard (small ball, noise, blur,
   camera shake, white distractors), so the automatic ball finder can be measured
   against things real footage has. */
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { cam, proj, teeWorld, sim, at, stats, makeRes, runFitPure, LENS, BALL, MPH } from '../js/physics.js';

export const SCENARIOS = {
  /* roughly what the earlier session used: 1080x1350, large ball, clean */
  easy:      { W: 1080, H: 1350, fps: 30, dur: 3.6, impactT: 1.2, d: 20, noise: 2, shake: 0, crf: 30, distract: 0, shot: [65, 0.23, 0.02, 0, -0.15, 2700] },
  /* 1080p portrait phone clip, ball ~12 px on the tee, mild noise */
  phone:     { W: 1080, H: 1920, fps: 30, dur: 3.6, impactT: 1.3, d: 13, noise: 4, shake: 0.6, crf: 34, distract: 1, shot: [68, 0.21, -0.03, 0, 0.2, 2600] },
  /* 60 fps, smaller ball, more noise, white shoes + tee marker + sign */
  phone60:   { W: 1080, H: 1920, fps: 60, dur: 3.0, impactT: 1.1, d: 11, noise: 5, shake: 0.8, crf: 36, distract: 2, shot: [62, 0.25, 0.04, 0, -0.35, 3200] },
  /* 720p, tiny ball, heavy compression and noise, strong shake: the hard case */
  /* phone held higher than the app assumes (1.5 m): shows how much camera height matters */
  tall:      { W: 1080, H: 1920, fps: 30, dur: 3.6, impactT: 1.3, d: 13, noise: 4, shake: 0.6, crf: 34, distract: 1, camH: 1.5, shot: [68, 0.21, -0.03, 0, 0.2, 2600] },
  /* left-handed golfer, tee off-centre to the right */
  lefty:     { W: 1080, H: 1920, fps: 30, dur: 3.6, impactT: 1.3, d: 13, noise: 4, shake: 0.6, crf: 34, distract: 1, hand: 'L', teeX: 0.6, shot: [66, 0.22, 0.03, 0, -0.25, 2800] },
  /* long wait before the swing (people start recording, then walk in and settle) */
  preroll:   { W: 1080, H: 1920, fps: 30, dur: 7.5, impactT: 5.2, d: 13, noise: 4, shake: 0.6, crf: 34, distract: 1, teeX: 0.42, teeY: 0.76, shot: [70, 0.2, 0.0, 0, 0.1, 2500] },
  /* recording starts before the ball is teed up: no ball for the first 2 s */
  teeup:     { W: 1080, H: 1920, fps: 30, dur: 6.0, impactT: 4.2, teeUpT: 2.0, d: 13, noise: 4, shake: 0.6, crf: 34, distract: 1, shot: [67, 0.22, -0.02, 0, 0.15, 2700] },
  hard:      { W: 720, H: 1280, fps: 30, dur: 3.6, impactT: 1.25, d: 8, noise: 7, shake: 1.5, crf: 40, distract: 2, shot: [58, 0.27, 0.0, 0, 0.3, 3400] },
  /* landscape clip, slice */
  landscape: { W: 1920, H: 1080, fps: 30, dur: 3.6, impactT: 1.2, d: 12, noise: 4, shake: 0.5, crf: 34, distract: 1, shot: [64, 0.22, 0.05, 0, 0.55, 3000] },
};

/* deterministic random numbers so fixtures are reproducible */
function rng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

export function groundTruth(sc) {
  const { W, H, fps, dur, impactT, d } = sc, f = LENS['1'] * Math.min(W, H), tee = { x: W * (sc.teeX || 0.5), y: H * (sc.teeY || 0.8), d };
  /* the app assumes the phone is ~1 m above the ground, which puts the horizon d/BALL pixels above the ball;
     camH lets a scenario break that assumption on purpose */
  const vh = tee.y - d / BALL * (sc.camH || 1), C = cam(W, H, f, vh);
  const P0 = teeWorld(C, tee.x, tee.y, d), x = sc.shot.slice(); x[3] = impactT;
  const N = Math.floor(dur * fps), tr = sim(x, dur + 1), st = stats(x), frames = [];
  for (let i = 0; i < N; i++) {
    const t = i / fps; /* frame i is shown from its timestamp i / fps */
    if (t < impactT) { frames.push({ i, x: tee.x, y: tee.y, d, air: false }); continue; }
    const w = at(tr, t - impactT); if (w[1] < 0 && t - impactT > 0.2) { frames.push({ i, air: false, gone: true }); continue; }
    const X = w[0] + P0[0], Y = w[1] + P0[1], Z = w[2] + P0[2], uv = proj(C, X, Y, Z), depth = Y * C.fy + Z * C.fz;
    frames.push({ i, x: uv[0], y: uv[1], d: f * BALL / depth, air: true });
  }
  /* the app's frame index i samples time (i + 0.5) / fps; impact is the first frame with the ball gone */
  const impact = frames.findIndex(p => p.air && Math.hypot(p.x - tee.x, p.y - tee.y) > d * 0.5);
  /* ball position at any time, for motion blur */
  const pos = t => { if (t < impactT) return [tee.x, tee.y]; const w = at(tr, t - impactT); if (w[1] < 0 && t - impactT > 0.2) return null; return proj(C, w[0] + P0[0], w[1] + P0[1], w[2] + P0[2]); };
  const teeFrame = sc.teeUpT ? Math.ceil(sc.teeUpT * fps) + 1 : 0; /* first frame with the ball on the tee */
  return { W, H, fps, N, f, vh, camH: sc.camH || 1, tee, teeFrame, impact, x, frames, pos, stats: { carry: st.carry, apex: st.apex, hang: st.hang, bs: x[0] / MPH, la: x[1] * 180 / Math.PI, rpm: x[5] } };
}

function render(sc, gt, outPath) {
  const { W, H, fps, N } = gt, R = rng(1234), tee = gt.tee, vh = gt.vh;
  /* static background: sky gradient, tree line, mown grass stripes, texture */
  const bg = new Float32Array(W * H * 3), tex = rng(99);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const k = (y * W + x) * 3; let r, g, b;
    if (y < vh - H * 0.04) { const u = y / vh; r = 120 + 60 * u; g = 165 + 45 * u; b = 215 + 25 * u; }
    else if (y < vh) { const n = Math.sin(x * 0.05) * 6 + tex() * 10; r = 40 + n; g = 70 + n; b = 45 + n; }
    else { const stripe = Math.floor((x - W / 2) / ((y - vh + 30) * 0.9)) & 1, n = tex() * 14; r = 62 + stripe * 10 + n; g = 118 + stripe * 14 + n; b = 52 + stripe * 6 + n; }
    bg[k] = r; bg[k + 1] = g; bg[k + 2] = b;
  }
  /* distractors: fixed white things that are NOT the ball */
  const statics = [];
  if (sc.distract >= 1) { statics.push({ x: tee.x + W * 0.22, y: tee.y + tee.d * 0.5, r: tee.d * 0.45, c: [245, 245, 245] }); /* white tee marker */ statics.push({ x: W * 0.83, y: vh + 8, r: 5, c: [250, 250, 250], rect: [30, 14] }); /* range sign */ }
  if (sc.distract >= 2) { statics.push({ x: tee.x - W * 0.3, y: tee.y - tee.d * 2, r: tee.d * 0.5, c: [240, 240, 235] }); /* old ball on the grass */ statics.push({ x: W * 0.15, y: vh - 40, r: 9, c: [255, 255, 255], rect: [18, 70] }); /* white post */ }
  const buf = Buffer.alloc(W * H * 3);
  const ff = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${W}x${H}`, '-r', String(fps), '-i', '-', '-c:v', 'libvpx-vp9', '-b:v', '0', '-crf', String(sc.crf), '-deadline', 'realtime', '-cpu-used', '8', '-row-mt', '1', '-pix_fmt', 'yuv420p', outPath], { stdio: ['pipe', 'inherit', 'inherit'] });
  const disk = (F, cx, cy, rad, col, a = 1) => { const r2 = rad + 1.5; for (let y = Math.floor(cy - r2); y <= Math.ceil(cy + r2); y++) { if (y < 0 || y >= H) continue; for (let x = Math.floor(cx - r2); x <= Math.ceil(cx + r2); x++) { if (x < 0 || x >= W) continue; const cov = Math.max(0, Math.min(1, rad + 0.5 - Math.hypot(x - cx, y - cy))) * a; if (cov <= 0) continue; const k = (y * W + x) * 3; for (let c = 0; c < 3; c++) F[k + c] = F[k + c] * (1 - cov) + col[c] * cov; } } };
  const rect = (F, x0, y0, w, h, col) => { for (let y = Math.max(0, Math.round(y0)); y < Math.min(H, Math.round(y0 + h)); y++) for (let x = Math.max(0, Math.round(x0)); x < Math.min(W, Math.round(x0 + w)); x++) { const k = (y * W + x) * 3; F[k] = col[0]; F[k + 1] = col[1]; F[k + 2] = col[2]; } };
  const line = (F, x0, y0, x1, y1, wdt, col) => { const L = Math.hypot(x1 - x0, y1 - y0), n = Math.ceil(L); for (let s = 0; s <= n; s++) { const t = s / Math.max(1, n); disk(F, x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, wdt / 2, col); } };
  const F = new Float32Array(W * H * 3), sk = tee.d / 20; /* body scale follows ball size */
  const impactT = sc.impactT;
  let sx = 0, sy = 0;
  const write = () => new Promise(res => { if (!ff.stdin.write(buf)) ff.stdin.once('drain', res); else res(); });
  return (async () => {
    for (let i = 0; i < N; i++) {
      F.set(bg);
      for (const s of statics) s.rect ? rect(F, s.x - s.rect[0] / 2, s.y - s.rect[1], s.rect[0], s.rect[1], s.c) : disk(F, s.x, s.y, s.r, s.c);
      const t = i / fps, ph = t - impactT; /* swing phase: back from -1.0 s, down from -0.28 s */
      /* golfer seen from behind, standing left of the ball (right-handed) */
      const m = sc.hand === 'L' ? -1 : 1; /* left-handers stand on the other side of the ball */
      const gx = tee.x - 90 * sk * m, gy = tee.y + 10 * sk, hip = [gx, gy - 230 * sk], shoulder = [gx + 18 * sk * m, gy - 420 * sk];
      const sway = ph > -1 && ph < 0.4 ? Math.sin((ph + 1) / 1.4 * Math.PI) * 10 * sk : 0;
      rect(F, gx - 45 * sk + sway, gy - 240 * sk, 90 * sk, 240 * sk, [40, 40, 55]); /* legs */
      rect(F, gx - 55 * sk + sway, gy - 440 * sk, 110 * sk, 210 * sk, [30, 70, 120]); /* torso */
      disk(F, shoulder[0] + sway, gy - 470 * sk, 34 * sk, [215, 175, 140]); /* head */
      /* white shoes: a classic false positive near the tee */
      if (sc.distract >= 1) { disk(F, gx - 30 * sk, gy - 6 * sk, 14 * sk, [250, 250, 250]); disk(F, gx + 30 * sk + (ph > 0 && ph < 0.6 ? 6 * sk : 0), gy - 6 * sk, 14 * sk, [250, 250, 250]); }
      /* club angle: address -> top -> through */
      let ang; if (ph < -1) ang = 0; else if (ph < -0.28) ang = -2.6 * (ph + 1) / 0.72; else if (ph < 0.5) ang = -2.6 + 5.4 * (ph + 0.28) / 0.78; else ang = 2.8;
      const hand = [hip[0] + 40 * sk * m + sway, hip[1] + 20 * sk], len = Math.hypot(tee.x - hand[0], tee.y - hand[1]), a0 = Math.atan2(tee.y - hand[1], tee.x - hand[0]);
      const ca = a0 + ang * m, head = [hand[0] + Math.cos(ca) * len, hand[1] + Math.sin(ca) * len];
      line(F, hand[0], hand[1], head[0], head[1], 3 * sk + 1, [70, 70, 70]); disk(F, head[0], head[1], 7 * sk, [50, 50, 55]);
      /* tee peg and ball, with motion blur over a half-frame exposure */
      rect(F, tee.x - tee.d * 0.12, tee.y + tee.d * 0.4, tee.d * 0.24, tee.d * 0.8, [235, 225, 200]);
      const p = gt.frames[i];
      if (p && !p.gone) {
        if (!p.air) { if (!(sc.teeUpT && t < sc.teeUpT)) disk(F, p.x, p.y, p.d / 2, [248, 248, 244]); }
        else {
          /* exposure of half a frame, centred on the frame time */
          const steps = 8;
          for (let s = 0; s < steps; s++) { const q = gt.pos(t + (s / (steps - 1) - 0.5) * 0.5 / fps); if (q) disk(F, q[0], q[1], Math.max(0.6, p.d / 2), [250, 250, 248], Math.min(1, 2.2 / steps * Math.max(1, p.d / 2))); }
        }
      }
      /* sensor noise and hand-held shake (whole-frame shift) */
      sx = sx * 0.7 + (R() - 0.5) * sc.shake * 2; sy = sy * 0.7 + (R() - 0.5) * sc.shake * 2;
      const ox = Math.round(sx), oy = Math.round(sy);
      for (let y = 0; y < H; y++) { const yy = Math.min(H - 1, Math.max(0, y + oy)); for (let x = 0; x < W; x++) { const xx = Math.min(W - 1, Math.max(0, x + ox)), k = (yy * W + xx) * 3, o = (y * W + x) * 3, n = sc.noise ? (R() + R() + R() - 1.5) * sc.noise * 1.4 : 0; buf[o] = F[k] + n; buf[o + 1] = F[k + 1] + n; buf[o + 2] = F[k + 2] + n; } }
      await write();
    }
    ff.stdin.end(); await new Promise((res, rej) => ff.on('close', c => c === 0 ? res() : rej(new Error('ffmpeg ' + c))));
  })();
}

/* stats the app would report if it tracked every in-air frame perfectly: the ceiling for any tracker */
export function idealFit(gt) {
  const pts = gt.frames.filter(p => p.air && p.x > 0 && p.x < gt.W && p.y > 0 && p.y < gt.H && p.i < gt.impact + gt.fps * 3).map(p => ({ i: p.i, x: p.x, y: p.y }));
  const fit = runFitPure({ W: gt.W, H: gt.H, fps: gt.fps, tee: { ...gt.tee, frame: 0 }, pts, club: 'driver', lens: '1', impact: gt.impact, vh: gt.tee.y - gt.tee.d / BALL });
  const r = makeRes(fit, 'driver', 'R'); return { carry: r.carry, bs: r.bs, la: r.la, apex: r.apex, shape: r.shape, pts: pts.length };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const name = process.argv[2] || 'easy', out = process.argv[3] || 'test/fixtures', sc = SCENARIOS[name];
  if (!sc) { console.error('unknown scenario', name, Object.keys(SCENARIOS)); process.exit(1); }
  mkdirSync(out, { recursive: true });
  const gt = groundTruth(sc), t0 = Date.now();
  await render(sc, gt, `${out}/${name}.webm`);
  const { frames, pos, ...meta } = gt;
  writeFileSync(`${out}/${name}.json`, JSON.stringify({ scenario: name, ...meta, ideal: idealFit(gt), frames }, null, 1));
  console.log(name, `${gt.W}x${gt.H}@${gt.fps}`, 'frames', gt.N, 'impact', gt.impact, 'carry', gt.stats.carry.toFixed(1), 'yd', `${((Date.now() - t0) / 1000).toFixed(1)} s`);
}
