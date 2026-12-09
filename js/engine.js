/* Video frame access, ball detection, impact finding and frame-by-frame tracking.
   Detection and tracking logic is carried over unchanged from the original Tracer Lab.
   What changed: drawing/progress calls now go through `hooks`, state resets are complete
   (fixes stale results after a new video), and the flight fit runs in a Web Worker. */
import { BALL, LENS, clamp, solve, runFitPure, makeRes } from './physics.js';

export const S = { W: 0, H: 0, fps: 30, N: 0, dur: 0, hand: 'R', club: 'driver', lens: '1', frame: 0, tee: null, vh: null, vhUser: false, impact: null, pts: [], fit: null, res: null, busy: false, url: null };
export const hooks = { progress() {}, trackFrame() {} };
/* frame-access health: seeks, frames that never showed up in time, frames with a different timestamp */
export const diag = { seeks: 0, late: 0, off: 0 };
export const sleep = ms => new Promise(r => setTimeout(r, ms));

export const video = document.createElement('video');
video.muted = true; video.playsInline = true; video.preload = 'auto';
video.setAttribute('playsinline', ''); video.setAttribute('aria-hidden', 'true');
video.style.cssText = 'position:fixed;left:0;top:0;width:2px;height:2px;opacity:0;pointer-events:none';
document.body.appendChild(video);

/* ---------- frames ---------- */
const cache = new Map();
export function waitEv(el, ev, ms) { return new Promise(res => { const t = setTimeout(() => { el.removeEventListener(ev, h); res(false); }, ms); function h() { clearTimeout(t); res(true); } el.addEventListener(ev, h, { once: true }); }); }
export async function getFrame(i) {
  i = clamp(Math.round(i), 0, S.N - 1);
  if (cache.has(i)) { const e = cache.get(i); cache.delete(i); cache.set(i, e); return e; }
  const tt = Math.min((i + 0.5) / S.fps, S.dur - 0.002);
  if (Math.abs(video.currentTime - tt) > 1e-4) {
    /* Wait until the new frame is actually presented, not just until the seek finished: drawing too
       early copies the previous frame under the new index, which scrambles tracking on slow devices.
       The callback is registered before seeking so it can't be missed. */
    let h = null; const shown = video.requestVideoFrameCallback ? new Promise(r => { h = video.requestVideoFrameCallback((now, m) => r(m)); }) : null;
    const p = waitEv(video, 'seeked', 5000); video.currentTime = tt; await p; diag.seeks++;
    if (shown) {
      const m = await Promise.race([shown, sleep(250).then(() => null)]);
      if (!m) { diag.late++; try { video.cancelVideoFrameCallback(h); } catch (e) { } }
      else if (Math.abs(m.mediaTime - (i / S.fps)) > 0.75 / S.fps && Math.abs(m.mediaTime - tt) > 0.75 / S.fps) diag.off++;
    }
  }
  let e; if (cache.size >= 6) { const k = cache.keys().next().value; e = cache.get(k); cache.delete(k); } else { const c = document.createElement('canvas'); c.width = S.W; c.height = S.H; e = { c, x: c.getContext('2d', { willReadFrequently: true }) }; }
  e.x.drawImage(video, 0, 0, S.W, S.H); e.i = i; cache.set(i, e); return e;
}
function grab(e, x0, y0, w, h) { x0 = Math.round(x0); y0 = Math.round(y0); w = Math.round(w); h = Math.round(h); const a = clamp(x0, 0, S.W - 1), b = clamp(y0, 0, S.H - 1), c = clamp(x0 + w, 1, S.W), d = clamp(y0 + h, 1, S.H); const W = Math.max(1, c - a), H = Math.max(1, d - b), D = e.x.getImageData(a, b, W, H).data; return { x0: a, y0: b, w: W, h: H, D }; }
function lumOf(g) { const L = new Float32Array(g.w * g.h); for (let i = 0; i < L.length; i++) L[i] = 0.299 * g.D[i * 4] + 0.587 * g.D[i * 4 + 1] + 0.114 * g.D[i * 4 + 2]; return L; }
function blur3(L, w, h) { const o = new Float32Array(L.length); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let s = 0, n = 0; for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) { const X = x + i, Y = y + j; if (X >= 0 && Y >= 0 && X < w && Y < h) { const k = (i || j) ? 1 : 2; s += L[Y * w + X] * k; n += k; } } o[y * w + x] = s / n; } return o; }
/* local median over a k x k window (clipped at the edges), the element n>>1 of the sorted window.
   Sliding histogram (Huang) on values quantised to a quarter level: within 0.125 of the exact
   median and about 8x faster than selecting each window, which made detection the slowest step. */
function median(L, w, h, k) {
  const r = k >> 1, o = new Float32Array(L.length), Q = new Uint16Array(L.length), F = new Uint16Array(1024), C = new Uint16Array(32);
  for (let i = 0; i < L.length; i++) Q[i] = clamp(Math.round(L[i] * 4), 0, 1023);
  for (let y = 0; y < h; y++) {
    F.fill(0); C.fill(0); let n = 0;
    const y0 = Math.max(0, y - r), y1 = Math.min(h - 1, y + r), rows = y1 - y0 + 1;
    const add = (x, s) => { for (let j = y0; j <= y1; j++) { const q = Q[j * w + x]; F[q] += s; C[q >> 5] += s; } n += s * rows; };
    for (let x = 0; x <= Math.min(w - 1, r); x++) add(x, 1);
    for (let x = 0; x < w; x++) {
      if (x > 0) { if (x - r - 1 >= 0) add(x - r - 1, -1); if (x + r < w) add(x + r, 1); }
      let kk = n >> 1, c = 0; while (kk >= C[c]) { kk -= C[c]; c++; }
      let b = c << 5; while (kk >= F[b]) { kk -= F[b]; b++; }
      o[y * w + x] = b / 4;
    }
  }
  return o;
}
/* find a small ball-sized blob near pred: contrast against local median, and (if given) motion against an earlier frame */
export function detect(cur, old, px, py, rad, d, scoreFn, keep) { const r = Math.round(rad); return detectRect(cur, old, px - r, py - r, 2 * r + 1, 2 * r + 1, px, py, d, scoreFn, keep); }
/* same detector over any rectangle; (px, py) is the point distances are measured from */
export function detectRect(cur, old, x0, y0, w, h, px, py, d, scoreFn, keep, maxC = 16) {
  const g = grab(cur, x0, y0, w, h), L = blur3(lumOf(g), g.w, g.h);
  const k = clamp((Math.round(d * 1.3) | 1), 5, 17), M = median(L, g.w, g.h, k);
  let Lo = null; if (old) { const go = grab(old, g.x0, g.y0, g.w, g.h); if (go.w === g.w && go.h === g.h) Lo = blur3(lumOf(go), g.w, g.h); }
  const R = new Float32Array(L.length); let sm = 0, s2 = 0;
  for (let i = 0; i < L.length; i++) { let v = Math.abs(L[i] - M[i]); if (Lo) v = Math.min(v, Math.abs(L[i] - Lo[i])); R[i] = v; sm += v; s2 += v * v; }
  const n = L.length, mean = sm / n, sd = Math.sqrt(Math.max(1e-6, s2 / n - mean * mean)), pen = 5.5 / d, W = g.w, H = g.h;
  /* candidates: local maxima, scored by how compact (ball-shaped) the response is; balls shrink as they fly away, so try several sizes */
  const cands = [];
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) { const v = R[y * W + x]; if (v < mean + 2 * sd || v < 1.2) continue; let mx = true; for (let j = -1; j <= 1 && mx; j++) for (let i = -1; i <= 1; i++) if ((i || j) && R[(y + j) * W + x + i] > v) { mx = false; break; } if (mx) cands.push([v, x, y]); }
  if (keep) for (let k = cands.length - 1; k >= 0; k--) if (!keep(cands[k][1] + g.x0, cands[k][2] + g.y0)) cands.splice(k, 1);
  cands.sort((p, q) => q[0] - p[0]);
  const scales = [d, d / 2, d / 4].map(z => Math.max(z, 2.2));
  let best = null; const list = [];
  for (const [v, x, y] of cands.slice(0, maxC)) {
    let comp = 0;
    for (const z of scales) {
      const ri = Math.max(1, z * 0.45), r1 = z * 0.95, r2 = z * 1.7, R2 = Math.ceil(r2); let si = 0, ni = 0, so = 0, no = 0;
      for (let j = -R2; j <= R2; j++) for (let i = -R2; i <= R2; i++) { const X = x + i, Y = y + j; if (X < 0 || Y < 0 || X >= W || Y >= H) continue; const dd = Math.hypot(i, j), w = R[Y * W + X]; if (dd <= ri) { si += w; ni++; } else if (dd >= r1 && dd <= r2) { so += w; no++; } }
      comp = Math.max(comp, si / Math.max(1, ni) - so / Math.max(1, no));
    }
    const dist = Math.hypot(x + g.x0 - px, y + g.y0 - py), score = scoreFn ? scoreFn(x + g.x0, y + g.y0, comp) : comp - pen * dist;
    const c = { score, comp, v, x, y, dist }; list.push(c);
    if (!best || score > best.score) best = c;
  }
  if (!best) return { x: px, y: py, pk: 0, snr: 0, shape: 0, dist: 1e9, list: [] };
  /* sub-pixel centre from the response around a candidate */
  const out = b => { let sw = 0, sx = 0, sy = 0; for (let y = Math.max(0, b.y - 2); y <= Math.min(H - 1, b.y + 2); y++) for (let x = Math.max(0, b.x - 2); x <= Math.min(W - 1, b.x + 2); x++) { const w = R[y * W + x]; sw += w; sx += w * x; sy += w * y; } return { x: g.x0 + (sw ? sx / sw : b.x), y: g.y0 + (sw ? sy / sw : b.y), pk: b.v, snr: b.v / sd, shape: b.comp / b.v, dist: b.dist }; };
  const r = out(best);
  /* the runners-up, best first, for callers that weigh several candidates per frame */
  Object.defineProperty(r, 'list', { get: () => list.sort((p, q) => q.score - p.score).map(out), enumerable: false });
  return r;
}
export function measureBall(e, x, y) {
  const R = Math.max(30, Math.round(Math.min(S.W, S.H) * 0.03)), g = grab(e, x - R, y - R, 2 * R + 1, 2 * R + 1), cx = x - g.x0, cy = y - g.y0, n = g.w * g.h, L = new Float32Array(n), ring = [];
  for (let i = 0; i < n; i++) L[i] = 0.299 * g.D[i * 4] + 0.587 * g.D[i * 4 + 1] + 0.114 * g.D[i * 4 + 2];
  for (let j = 0; j < g.h; j++) for (let i = 0; i < g.w; i++) { const d = Math.hypot(i - cx, j - cy); if (d > R * 0.6 && d < R) ring.push(L[j * g.w + i]); }
  ring.sort((p, q) => p - q); const bg = ring[ring.length >> 1], mad = ring.map(v => Math.abs(v - bg)).sort((p, q) => p - q)[ring.length >> 1], thr = Math.max(22, mad * 4);
  const mask = new Uint8Array(n); for (let i = 0; i < n; i++) mask[i] = L[i] - bg > thr ? 1 : 0;
  let s = -1, bd = 1e9; for (let j = 0; j < g.h; j++) for (let i = 0; i < g.w; i++) { const d = Math.hypot(i - cx, j - cy); if (mask[j * g.w + i] && d < bd && d < R * 0.4) { bd = d; s = j * g.w + i; } }
  if (s < 0) return { x, y, d: 10, auto: false };
  const seen = new Uint8Array(n), st = [s], rows = new Map(); seen[s] = 1; let cnt = 0;
  while (st.length) {
    const p = st.pop(), px = p % g.w, py = (p - px) / g.w; cnt++; const r = rows.get(py) || [px, px]; rows.set(py, [Math.min(r[0], px), Math.max(r[1], px)]);
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const X = px + dx, Y = py + dy; if (X < 0 || Y < 0 || X >= g.w || Y >= g.h) continue; const q = Y * g.w + X; if (mask[q] && !seen[q] && Math.hypot(X - cx, Y - cy) < R * 0.55) { seen[q] = 1; st.push(q); } }
  }
  let wmax = 0; for (const [, r] of rows) wmax = Math.max(wmax, r[1] - r[0] + 1);
  if (cnt < 5 || wmax < 3) return { x, y, d: 10, auto: false };
  let ys = 0, xs = 0, k = 0; for (const [py, r] of rows) if (r[1] - r[0] + 1 >= wmax * 0.75) { ys += py; xs += (r[0] + r[1]) / 2; k++; }
  const bx = xs / k, by = ys / k; let pkL = bg; for (let i = 0; i < n; i++) if (seen[i]) pkL = Math.max(pkL, L[i]);
  /* sub-pixel size from the top half of the ball (the tee sits under the bottom half) */
  /* The ball's edge is where brightness is half way between the grass and the ball itself (its median,
     not its brightest pixel, so a shiny highlight doesn't count). Counting every pixel above a low
     threshold, as the mask does, includes the partly covered pixels on both sides and reads ~0.6 px wide. */
  const inner = []; for (let j = Math.floor(by - wmax * 0.35); j <= by + wmax * 0.35; j++) for (let i = Math.floor(bx - wmax * 0.35); i <= bx + wmax * 0.35; i++) if (i >= 0 && j >= 0 && i < g.w && j < g.h && Math.hypot(i - bx, j - by) < wmax * 0.35) inner.push(L[j * g.w + i]);
  inner.sort((p, q) => p - q); const plate = inner.length ? Math.max(bg + 1, inner[inner.length >> 1]) : pkL, lvl = bg + 0.5 * (plate - bg);
  const at = (j, i) => L[j * g.w + clamp(i, 0, g.w - 1)];
  let dW = 0; for (let j = Math.round(by - wmax * 0.2); j <= Math.round(by); j++) {
    if (j < 0 || j >= g.h) continue; const c = Math.round(bx); if (at(j, c) < lvl) continue;
    let l = c; while (l > 0 && at(j, l - 1) >= lvl && c - l < wmax * 2) l--; let r = c; while (r < g.w - 1 && at(j, r + 1) >= lvl && r - c < wmax * 2) r++;
    const fl = (at(j, l) - lvl) / Math.max(1e-3, at(j, l) - at(j, l - 1)), fr = (at(j, r) - lvl) / Math.max(1e-3, at(j, r) - at(j, r + 1));
    dW = Math.max(dW, r - l + clamp(fl, 0, 1) + clamp(fr, 0, 1));
  }
  /* and from the area of the top half (the tee sits under the bottom half), each pixel weighted by how covered it is */
  let A = 0; const rr = wmax * 0.9; for (let j = Math.floor(by - rr); j < by; j++) for (let i = Math.floor(bx - rr); i <= Math.ceil(bx + rr); i++) { if (i < 0 || j < 0 || i >= g.w || j >= g.h) continue; A += clamp((L[j * g.w + i] - bg) / (plate - bg), 0, 1); }
  const dA = 2 * Math.sqrt(2 * A / Math.PI), w0 = dW > wmax * 0.6 && dW < wmax * 1.2 ? dW : wmax, dd = dA > w0 * 0.6 && dA < w0 * 1.4 ? (dA + w0) / 2 : w0;
  return { x: g.x0 + bx, y: g.y0 + by, d: clamp(Math.round(dd * 10) / 10, 3, 80), auto: true };
}
function patch(e, T) { const r = Math.max(1.5, T.d * 0.4), g = grab(e, T.x - r, T.y - r, 2 * r + 1, 2 * r + 1), o = []; for (let j = 0; j < g.h; j++) for (let i = 0; i < g.w; i++) if (Math.hypot(i + g.x0 - T.x, j + g.y0 - T.y) <= r) o.push(g.D[(j * g.w + i) * 4], g.D[(j * g.w + i) * 4 + 1], g.D[(j * g.w + i) * 4 + 2]); return o; }
const pdiff = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]); return s / Math.max(1, a.length); };
/* the same comparison, but forgiving a small camera shake: the best match within a few pixels */
const shakeOf = T => clamp(Math.round(T.d * 0.4), 2, 4);
function pdiffNear(e, T, ref) { const sh = shakeOf(T); let best = Infinity; for (let dy = -sh; dy <= sh; dy++) for (let dx = -sh; dx <= sh; dx++) { const p = patch(e, { x: T.x + dx, y: T.y + dy, d: T.d }); if (p.length === ref.length) best = Math.min(best, pdiff(p, ref)); } return best === Infinity ? pdiff(patch(e, T), ref) : best; }
/* threshold for "the ball is gone": well above the frame-to-frame noise right after the reference */
async function goneThr(T, ref) { const n = []; for (const i of [1, 2, 3]) n.push(pdiffNear(await getFrame(T.frame + i), T, ref)); n.sort((a, b) => a - b); return Math.max(20, n[1] * 4); }

/* ---------- loading ---------- */
export async function detectFps() {
  if (!video.requestVideoFrameCallback) return 30;
  const ts = []; video.currentTime = 0; await waitEv(video, 'seeked', 2000);
  try { await video.play(); } catch (e) { return 30; }
  await new Promise(res => { let n = 0; const cb = (now, m) => { ts.push(m.mediaTime); if (++n < 16) video.requestVideoFrameCallback(cb); else res(); }; video.requestVideoFrameCallback(cb); setTimeout(res, 1600); });
  video.pause(); const d = []; for (let i = 1; i < ts.length; i++) { const x = ts[i] - ts[i - 1]; if (x > 0.002) d.push(x); }
  if (d.length < 3) return 30; const fps = 1 / Math.min(...d); return [24, 25, 30, 50, 60, 120].reduce((a, b) => Math.abs(b - fps) < Math.abs(a - fps) ? b : a);
}
export function resetShot() {
  cache.clear();
  Object.assign(S, { tee: null, vh: null, vhUser: false, impact: null, pts: [], fit: null, res: null, busy: false, frame: 0 });
}
/* returns true when the browser could decode the file */
export async function openVideo(file) {
  resetShot();
  if (S.url) URL.revokeObjectURL(S.url); S.url = URL.createObjectURL(file); S.file = file; video.src = S.url; video.load();
  const ok = await waitEv(video, 'loadeddata', 15000);
  if (!ok || !video.videoWidth) return false;
  S.W = video.videoWidth; S.H = video.videoHeight; S.dur = video.duration; S.fps = await detectFps(); S.N = Math.max(1, Math.floor(S.dur * S.fps));
  return true;
}

/* ---------- setup ---------- */
export async function setTee(frame, x, y) {
  const ent = await getFrame(frame), m = measureBall(ent, x, y); S.tee = { x: m.x, y: m.y, d: m.d, frame };
  if (S.vh == null || !S.vhUser) S.vh = S.tee.y - S.tee.d / BALL * 1.0; S.vh = clamp(S.vh, S.H * 0.05, S.tee.y - 10);
  return m;
}
export function nudgeBall(dv) { if (!S.tee) return; S.tee.d = clamp(S.tee.d + dv, 3, 80); if (!S.vhUser) S.vh = clamp(S.tee.y - S.tee.d / BALL, S.H * 0.05, S.tee.y - 10); }
export function setHorizon(y) { S.vh = clamp(y, S.H * 0.02, (S.tee ? S.tee.y : S.H) - 10); S.vhUser = true; }

/* from: optional frame to start looking at (the impact is known to be after it) */
export async function findImpact(from) {
  const T = S.tee, ref = patch(await getFrame(T.frame), T), thr = await goneThr(T, ref);
  const gone = async i => pdiffNear(await getFrame(i), T, ref) > thr;
  const st = Math.max(1, Math.round(S.fps / 15)), maxI = Math.min(S.N - 1, T.frame + Math.round(S.fps * 15));
  const i0 = from != null && from > T.frame ? from : T.frame + st;
  for (let i = i0; i <= maxI; i += st) {
    hooks.progress(0.5 + 0.5 * (i - i0) / Math.max(1, maxI - i0), 'impact');
    if (await gone(i) && await gone(Math.min(i + st, S.N - 1)) && await gone(Math.min(i + 3 * st, S.N - 1))) { let j = i; while (j > i - st && j > T.frame + 1 && await gone(j - 1)) j--; return j; }
  }
  return null;
}

/* ---------- tracking ---------- */
/* smooth extrapolation of the image path: averaged velocity early, then a robust least-squares quadratic */
function quad(Q, tc, key, t, damp = 0.7) { let s0 = 0, s1 = 0, s2 = 0, s3 = 0, s4 = 0, b0 = 0, b1 = 0, b2 = 0; for (const p of Q) { const u = p.i - tc, v = p[key]; s0++; s1 += u; s2 += u * u; s3 += u ** 3; s4 += u ** 4; b0 += v; b1 += v * u; b2 += v * u * u; } const c = solve([[s0, s1, s2], [s1, s2, s3], [s2, s3, s4]], [b0, b1, b2]); return c[0] + c[1] * t + c[2] * t * t * damp; }
export function predict(i) {
  const P = S.pts, n = P.length, a = P[n - 1];
  if (n === 1) {
    /* one point so far (a tap). A ball flying away from the camera slows down sharply on screen:
       its offset from the tee grows like t / (t + tau), where tau is the time the ball takes to
       travel its own distance from the phone (known from the ball's size on the tee and the lens). */
    const t0 = S.impact - 0.5, t1 = Math.max(0.5, a.i - t0), t2 = Math.max(t1, i - t0);
    const depth = LENS[S.lens || '1'] * Math.min(S.W, S.H) * BALL / Math.max(2, S.tee.d), tau = depth / 62 * S.fps;
    const g = (t2 / (t2 + tau)) / (t1 / (t1 + tau));
    return [S.tee.x + (a.x - S.tee.x) * g, S.tee.y + (a.y - S.tee.y) * g];
  }
  if (n < 5) { const r = P[Math.max(0, n - 3)], dt = (i - a.i) / (a.i - r.i) * 0.93; return [a.x + (a.x - r.x) * dt, a.y + (a.y - r.y) * dt]; }
  let Q = P.slice(-7); const tc = a.i;
  const err = Q.map(p => Math.hypot(quad(Q, tc, 'x', p.i - tc) - p.x, quad(Q, tc, 'y', p.i - tc) - p.y)), w = err.indexOf(Math.max(...err));
  if (err[w] > 3 && Q.length > 5) Q = Q.filter((_, k) => k !== w);
  return [quad(Q, tc, 'x', i - tc), quad(Q, tc, 'y', i - tc)];
}
function speedAt() { const P = S.pts, n = P.length; if (n < 2) return 60; const a = P[n - 1], b = P[n - 2]; return Math.hypot(a.x - b.x, a.y - b.y) / (a.i - b.i); }
export async function trackFrom() {
  const d = S.tee.d; let miss = 0, i = S.pts[S.pts.length - 1].i + 1; const stop = Math.min(S.N - 1, S.impact + Math.round(S.fps * 4));
  while (i <= stop && miss < 7) {
    const [px, py] = predict(i); if (px < -d || py < -d || px > S.W + d || py > S.H + d) break;
    const last = S.pts[S.pts.length - 1], gap = i - last.i, n = S.pts.length, v = n < 2 ? Math.hypot(px - last.x, py - last.y) / gap : speedAt();
    const rad = clamp(Math.max(2.5 * d, 0.5 * v * gap + 1.5 * d), 8, 6 * d + 60), kref = clamp(Math.ceil(1.6 * d / Math.max(v, 1)), 2, 6);
    const old = await getFrame(i - kref), cur = await getFrame(i), r = detect(cur, old, px, py, rad, d);
    const lim = n < 2 ? Math.max(2 * d, 0.6 * v * gap) : n < 5 ? Math.max(2 * d, 0.45 * v * gap) : Math.max(1.5 * d, 0.3 * v * gap + 0.5 * d), need = miss > 2 ? 5 : 3.5;
    if (r.pk >= 1.6 && r.snr >= need && r.shape >= 0.3 && r.dist <= lim) { S.pts.push({ i, x: r.x, y: r.y }); miss = 0; } else miss++;
    if (i % 3 === 0) { S.frame = i; hooks.trackFrame(cur); hooks.progress((i - S.impact) / (stop - S.impact), 'track'); }
    i++;
  }
}
/* right after impact the ball moves fast and close to the golfer: look for it along the line from the tee to the first tracked point */
async function refineEarly() {
  const d = S.tee.d, found = [], nx = S.pts[0]; if (nx.i <= S.impact) return;
  const ax = S.tee.x, ay = S.tee.y, bx = nx.x, by = nx.y, L = Math.hypot(bx - ax, by - ay); if (L < 2 * d) return; let lastU = 1;
  const seg = (x, y) => { const u = ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / (L * L), off = Math.abs((x - ax) * (by - ay) - (y - ay) * (bx - ax)) / L; return { u, off }; };
  const umin = Math.max(0.03, 1.8 * d / L), Q = S.pts.slice(0, 7);
  const total = Math.max(1, nx.i - S.impact);
  for (let i = nx.i - 1; i >= S.impact; i--) {
    hooks.progress((nx.i - 1 - i) / total, 'refine');
    if (i >= nx.i - 2 && Q.length >= 5) {
      const old = await getFrame(i - 2), cur = await getFrame(i), px = quad(Q, nx.i, 'x', i - nx.i, 1), py = quad(Q, nx.i, 'y', i - nx.i, 1), r = detect(cur, old, px, py, Math.max(2 * d, 12), d), q = seg(r.x, r.y);
      if (r.pk >= 1.6 && r.snr >= 3.5 && r.shape >= 0.3 && r.dist <= 1.8 * d && q.u < lastU - 0.03) { found.push({ i, x: r.x, y: r.y }); lastU = q.u; continue; }
    }
    const old = await getFrame(i - 2), cur = await getFrame(i);
    const top = lastU - 0.03, r = detect(cur, old, (ax + bx) / 2, (ay + by) / 2, L / 2 + 2 * d, d, (x, y, c) => { const q = seg(x, y); return q.u < umin || q.u > top ? -1e9 : c - (5.5 / d) * q.off; }, (x, y) => { const q = seg(x, y); return q.off <= 1.5 * d && q.u > umin && q.u < top; });
    const q = seg(r.x, r.y);
    if (r.pk >= 1.6 && r.snr >= 3.5 && r.shape >= 0.3 && q.off <= d && q.u > umin && q.u < top) { found.push({ i, x: r.x, y: r.y }); lastU = q.u; }
  }
  S.pts = [...found.reverse(), ...S.pts];
}

/* ---------- fit (off the main thread when possible) ---------- */
let worker = null;
function fitInWorker(J) {
  return new Promise((resolve, reject) => {
    try { worker = worker || new Worker(new URL('./fit-worker.js', import.meta.url), { type: 'module' }); }
    catch (e) { reject(e); return; }
    const t = setTimeout(() => { cleanup(); worker.terminate(); worker = null; reject(new Error('timeout')); }, 90000);
    const onMsg = e => { cleanup(); e.data && e.data.ok ? resolve(e.data.fit) : reject(new Error(e.data && e.data.error)); };
    const onErr = e => { cleanup(); worker && worker.terminate(); worker = null; reject(e); };
    function cleanup() { clearTimeout(t); worker && worker.removeEventListener('message', onMsg); worker && worker.removeEventListener('error', onErr); }
    worker.addEventListener('message', onMsg); worker.addEventListener('error', onErr);
    worker.postMessage(J);
  });
}
export async function runFit() {
  const J = { W: S.W, H: S.H, fps: S.fps, tee: { ...S.tee }, pts: S.pts.map(p => ({ i: p.i, x: p.x, y: p.y })), club: S.club, lens: S.lens, impact: S.impact, vh: S.vh };
  let fit;
  try { fit = await fitInWorker(J); } catch (e) { await sleep(30); fit = runFitPure(J); }
  S.pts = fit.pts; S.fit = fit; S.res = makeRes(fit, S.club, S.hand);
  return S.res;
}
export function remakeRes() { if (S.fit) S.res = makeRes(S.fit, S.club, S.hand); return S.res; }

/* The original airTap() pipeline without its UI: tap the ball in flight, track, refine, fit.
   Resolves {ok:true} with S.fit/S.res set, or {ok:false, found:n} when the ball was lost. */
export async function trackFromTap(x, y) {
  if (S.busy) return { ok: false, busy: true };
  S.busy = true;
  try {
    const d = S.tee.d, i = S.frame;
    const old = await getFrame(i - 2), cur = await getFrame(i), r = detect(cur, old, x, y, Math.max(3 * d, 14), d);
    S.pts = S.pts.filter(p => p.i < i); S.pts.push({ i, x: r.snr > 3 ? r.x : x, y: r.snr > 3 ? r.y : y });
    return await finishTrack();
  } finally { S.busy = false; }
}
async function finishTrack() {
  await trackFrom();
  if (S.pts.length < 5) return { ok: false, found: S.pts.length };
  hooks.progress(0, 'refine'); await sleep(20);
  await refineEarly();
  hooks.progress(1, 'fit'); await sleep(30);
  await runFit();
  return { ok: true };
}

/* =====================================================================
   Automatic ball finding (falls back to taps when unsure)
   ===================================================================== */

/* Part 1: the ball on the tee. Looks for a small, bright, whitish, round spot that
   stays still for the first ~0.6 s, in the lower part of the frame. Returns
   candidates in full-resolution pixels, best first, each already measured. */
/* ref: the frame to look for the ball in (0 unless the ball was teed up after recording started) */
export async function findTeeCandidates(ref = 0) {
  const sw = Math.min(480, S.W), s = sw / S.W, ry0 = Math.round(S.H * 0.25), ry1 = Math.round(S.H * 0.985), sh = Math.max(8, Math.round((ry1 - ry0) * s));
  const cv = document.createElement('canvas'); cv.width = sw; cv.height = sh; const g = cv.getContext('2d', { willReadFrequently: true });
  const snap = async i => { const e = await getFrame(i); g.drawImage(e.c, 0, ry0, S.W, ry1 - ry0, 0, 0, sw, sh); return g.getImageData(0, 0, sw, sh).data; };
  const later = Math.min(S.N - 1, ref + Math.round(S.fps * 0.6)), A = await snap(ref), B = await snap(later), n = sw * sh;
  const L = new Float32Array(n), Lb = new Float32Array(n), Wt = new Float32Array(n);
  for (let i = 0; i < n; i++) { const r = A[i * 4], gg = A[i * 4 + 1], b = A[i * 4 + 2]; L[i] = 0.299 * r + 0.587 * gg + 0.114 * b; Wt[i] = Math.min(r, gg, b); Lb[i] = 0.299 * B[i * 4] + 0.587 * B[i * 4 + 1] + 0.114 * B[i * 4 + 2]; }
  /* integral image for fast box means */
  const I = new Float64Array((sw + 1) * (sh + 1));
  for (let y = 0; y < sh; y++) { let row = 0; for (let x = 0; x < sw; x++) { row += L[y * sw + x]; I[(y + 1) * (sw + 1) + x + 1] = I[y * (sw + 1) + x + 1] + row; } }
  const box = (x0, y0, x1, y1) => { x0 = clamp(x0, 0, sw); x1 = clamp(x1, 0, sw); y0 = clamp(y0, 0, sh); y1 = clamp(y1, 0, sh); const a = (x1 - x0) * (y1 - y0); if (a <= 0) return [0, 0]; return [I[y1 * (sw + 1) + x1] - I[y0 * (sw + 1) + x1] - I[y1 * (sw + 1) + x0] + I[y0 * (sw + 1) + x0], a]; };
  const resp = new Float32Array(n), scaleAt = new Uint8Array(n), radii = [1, 2, 3, 5];
  for (let y = 2; y < sh - 2; y++) for (let x = 2; x < sw - 2; x++) {
    const i = y * sw + x; if (L[i] < 110 || Wt[i] < 80 || Math.abs(L[i] - Lb[i]) > 22) continue;
    let best = 0, bk = 0;
    for (let k = 0; k < radii.length; k++) {
      const r = radii[k], [ci, ca] = box(x - r, y - r, x + r + 1, y + r + 1), R3 = r * 3 + 1, [oi, oa] = box(x - R3, y - R3, x + R3 + 1, y + R3 + 1);
      const c = ci / ca, ring = (oi - ci) / Math.max(1, oa - ca), v = c - ring; if (v > best) { best = v; bk = k; }
    }
    resp[i] = best; scaleAt[i] = bk;
  }
  /* local maxima, strongest first */
  const cands = [];
  for (let y = 3; y < sh - 3; y++) for (let x = 3; x < sw - 3; x++) {
    const i = y * sw + x, v = resp[i]; if (v < 28) continue; let mx = true;
    for (let j = -3; j <= 3 && mx; j++) for (let k = -3; k <= 3; k++) if ((j || k) && resp[i + j * sw + k] > v) { mx = false; break; }
    if (mx) cands.push({ v: v * (0.6 + 0.4 * Wt[i] / 255), x: x / s, y: ry0 + y / s });
  }
  cands.sort((p, q) => q.v - p.v);
  /* one entry per object: a shoe or a sign gives several maxima, which used to crowd the ball out */
  const sep = Math.max(10, Math.min(S.W, S.H) * 0.02) * s, near = [];
  for (const c of cands) { if (near.some(o => Math.hypot(o.x - c.x, o.y - c.y) * s < sep)) continue; near.push(c); if (near.length >= 16) break; }
  const out = [], e0 = await getFrame(ref), dmax = Math.min(S.W, S.H) * 0.06;
  for (const c of near) {
    const m = measureBall(e0, c.x, c.y);
    if (m.auto && m.d >= 3 && m.d <= dmax && !out.some(o => Math.hypot(o.x - m.x, o.y - m.y) < Math.max(6, m.d))) out.push({ x: m.x, y: m.y, d: m.d, v: c.v });
  }
  return rankByVanish(out, ref);
}
/* The ball on the tee is the white spot that sits still and then disappears for good,
   leaving no ball-sized white spot behind. White shoes, gloves, tee markers, signs and
   range balls don't. Sample the clip coarsely and put candidates that behave like that first. */
async function rankByVanish(C, r0 = 0) {
  if (C.length <= 1) return C;
  const st = Math.max(1, Math.round(S.fps * 0.1), Math.ceil(S.N / 60)), first = r0 + Math.round(S.fps * 0.25), I = [];
  for (let i = first; i < S.N; i += st) I.push(i);
  if (!I.length || I[I.length - 1] !== S.N - 1) I.push(S.N - 1);
  const e0 = await getFrame(r0), ref = C.map(c => patch(e0, c)), thr = [];
  for (let k = 0; k < C.length; k++) thr.push(await goneThr({ ...C[k], frame: r0 }, ref[k]));
  const gone = C.map(() => []);
  for (let j = 0; j < I.length; j++) {
    hooks.progress(j / I.length * 0.5, 'impact');
    const e = await getFrame(I[j]); C.forEach((c, k) => gone[k].push(pdiffNear(e, c, ref[k]) > thr[k]));
  }
  const last = await getFrame(S.N - 1);
  for (let k = 0; k < C.length; k++) {
    const g = gone[k], c = C[k]; let at = -1;
    for (let j = 0; j < g.length - 2; j++) {
      const after = g.slice(j), before = g.slice(0, j);
      if (g[j] && after.filter(Boolean).length >= after.length * 0.85 && before.filter(Boolean).length <= before.length * 0.25) { at = j; break; }
    }
    const m = measureBall(last, c.x, c.y), stayed = m.auto && Math.hypot(m.x - c.x, m.y - c.y) < c.d && Math.abs(m.d - c.d) < c.d * 0.35;
    c.vanish = at >= 0 ? I[at] : null; c.after = at > 0 ? I[at - 1] : null; c.rank = (at >= 0 ? 2 : 0) + (stayed ? 0 : 1);
  }
  return C.sort((p, q) => q.rank - p.rank || q.v - p.v);
}
/* tries the candidates in order and keeps the first one that leaves the tee (impact found).
   Looks at the start of the clip first; if the ball isn't there (it was teed up after
   recording started), tries again from a third and then half of the way through. */
export async function autoTee() {
  const refs = [0]; if (S.N > S.fps * 2.5) refs.push(Math.round(S.N * 0.3), Math.round(S.N * 0.5));
  const tried = new Set(), rest = [];
  const attempt = async (ref, c) => {
    const key = Math.round(c.x / 4) + ',' + Math.round(c.y / 4) + ',' + ref; if (tried.has(key)) return null; tried.add(key);
    await setTee(ref, c.x, c.y);
    const j = await findImpact(c.after);
    return j != null && j > ref + Math.round(S.fps * 0.3) ? { ok: true, impact: j } : null;
  };
  /* first only the candidates that were seen to vanish (cheap to confirm, almost always the ball) */
  for (const ref of refs) {
    const C = await findTeeCandidates(ref);
    for (const c of C.slice(0, 3)) { if (c.rank == null || c.rank >= 2) { const r = await attempt(ref, c); if (r) return r; } else rest.push([ref, c]); }
  }
  /* then the rest, best first */
  for (const [ref, c] of rest) { const r = await attempt(ref, c); if (r) return r; }
  S.tee = null; S.vh = null; return { ok: false };
}

/* Part 2: the ball just after impact. From behind the golfer it climbs away from the tee,
   so look in a corridor above the tee for a small moving blob, and accept it only when
   the next frames show it moving further from the tee in the same direction. */
export async function findLaunchSeeds() {
  const T = S.tee, d = T.d, half = Math.max(8 * d, S.W * 0.14), top = Math.max(0, T.y - S.H * 0.5), bot = T.y - 1.5 * d;
  const x0 = T.x - half, w = 2 * half, h = bot - top; if (h < 4 * d) return [];
  const last = Math.min(S.N - 1, S.impact + Math.max(6, Math.round(S.fps * 0.35))), chains = [];
  const keep = (x, y) => y < bot && Math.abs(x - T.x) < Math.max(4 * d, (T.y - y) * 0.6);
  /* a launched ball leaves the tee fast: at least 0.6% of the frame's short side per frame at 30 fps
     (in practice 10-100 times that); a swaying head or a shoe moves far less */
  const minStep = 0.006 * Math.min(S.W, S.H) * 30 / S.fps;
  for (let i = S.impact + 1; i <= last; i++) {
    hooks.progress((i - S.impact) / (last - S.impact), 'launch');
    const old = await getFrame(i - 2), cur = await getFrame(i);
    /* a wide search area holds the golfer too, whose edges respond more strongly than a tiny ball: weigh more candidates */
    const r = detectRect(cur, old, x0, top, w, h, T.x, T.y, d, (x, y, c) => c, keep, 64);
    /* one candidate per object: a head or a shoe gives a cluster of maxima */
    const found = [], sepL = Math.max(3 * d, 12);
    for (const q of r.dist < 1e8 ? r.list : []) { if (!(q.pk >= 1.6 && q.snr >= 4 && q.shape >= 0.3) || found.some(o => Math.hypot(o.x - q.x, o.y - q.y) < sepL)) continue; found.push(q); if (found.length >= 6) break; }
    for (const q of found) {
      const p = { i, x: q.x, y: q.y, dt: Math.hypot(q.x - T.x, q.y - T.y), ang: Math.atan2(q.x - T.x, T.y - q.y) };
      if (Math.abs(p.ang) > 0.9) continue;
      /* extend any chain this detection continues: later frame, further out fast enough, same direction */
      let ext = false;
      for (const c of chains) { const z = c[c.length - 1]; if (z.i < i && i - z.i <= 3 && p.dt > z.dt + minStep * (i - z.i) && Math.abs(p.ang - z.ang) < 0.25) { c.push(p); ext = true; } }
      if (!ext && chains.length < 60) chains.push([p]);
    }
    const done = chains.filter(c => c.length >= 3).sort((a, b) => b.length - a.length || b[b.length - 1].dt - a[a.length - 1].dt)[0]; if (done) return [done];
  }
  return chains.filter(c => c.length >= 2).sort((a, b) => b.length - a.length);
}
/* is an automatic track believable enough to show without asking? A real flight gives many
   points over a good fraction of a second that the physics fits closely; a track that latched
   onto something else doesn't. When this fails the app asks for a tap instead of guessing. */
export function plausible(fit = S.fit) {
  if (!fit || !fit.pts || fit.pts.length < 8) return false;
  const P = fit.pts, span = (P[P.length - 1].i - P[0].i) / S.fps;
  /* on the test clips good tracks fit within 0.6-1.4 px; a track that drifted off a tiny ball fit at 3+ px */
  if (P.length < 10 || span < 0.6 || fit.rms > 2.5) return false;
  /* between 0.15 s and 0.5 s after impact a struck drive still crosses 12-18% of the frame's short
     side per second (whatever the resolution or frame rate); a head, shoe or sign barely moves.
     Ask for at least 3% net movement over that window. */
  const win = P.filter(p => p.i >= S.impact + S.fps * 0.15 && p.i <= S.impact + S.fps * 0.5);
  if (win.length < 2) return false;
  const a = win[0], b = win[win.length - 1];
  return Math.hypot(b.x - a.x, b.y - a.y) >= 0.03 * Math.min(S.W, S.H);
}
/* finds the ball in the air and tracks it; same result shape as trackFromTap */
export async function autoTrack() {
  if (S.busy) return { ok: false, busy: true };
  S.busy = true;
  try {
    const chains = await findLaunchSeeds();
    for (const c of chains.slice(0, 2)) {
      /* the whole chain first; right after impact the ball is a long blur, so if that goes wrong
         start again from the chain's last point only, the way a tap is followed */
      const tries = c.length > 1 ? [c, c.slice(-1)] : [c];
      for (const seed of tries) {
        S.pts = seed.map(p => ({ i: p.i, x: p.x, y: p.y })); S.fit = null; S.res = null; S.frame = seed[seed.length - 1].i;
        const r = await finishTrack();
        if (r.ok && plausible()) return r;
      }
    }
    S.pts = []; S.fit = null; S.res = null; return { ok: false, found: 0 };
  } finally { S.busy = false; }
}
