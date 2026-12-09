/* Swing analysis: MoveNet Thunder pose on the device, then body measurements and coaching notes.
   Ported from the Tracer Lab chat build; measurement and coaching logic is unchanged. */
import { S, getFrame } from './engine.js';
import { clamp } from './physics.js';

const TFJS = 'https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@4.22.0/dist/tf.min.js';
const POSE = { p: null, m: null, S: 256, err: null };
const loadScript = u => new Promise((res, rej) => { const s = document.createElement('script'); s.src = u; s.async = true; s.onload = res; s.onerror = () => rej(new Error('script')); document.head.appendChild(s); });

/* starts loading the model in the background; resolves the model or null */
export function poseReady() {
  if (!POSE.p) POSE.p = (async () => {
    if (!window.tf) await loadScript(TFJS);
    try { await tf.setBackend('webgl'); } catch (e) { }
    await tf.ready();
    const [mj, wt] = await Promise.all([
      fetch('models/movenet-thunder.json').then(r => { if (!r.ok) throw new Error('model'); return r.json(); }),
      fetch('models/movenet-thunder.weights.txt').then(r => { if (!r.ok) throw new Error('weights'); return r.text(); })
    ]);
    const bin = atob(wt.trim()), buf = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
    const m = await tf.loadGraphModel(tf.io.fromMemory({ modelTopology: mj.modelTopology, format: mj.format, generatedBy: mj.generatedBy, convertedBy: mj.convertedBy, signature: mj.signature, weightSpecs: mj.weightsManifest[0].weights, weightData: buf.buffer }));
    POSE.S = (m.inputs[0].shape && m.inputs[0].shape[1]) || 256;
    tf.tidy(() => { m.execute(tf.zeros([1, POSE.S, POSE.S, 3], 'int32')); });
    POSE.m = m; return m;
  })().catch(e => { POSE.err = e; POSE.p = null; return null; });
  return POSE.p;
}

const pc = document.createElement('canvas'), pg = pc.getContext('2d', { willReadFrequently: true });
function blit(g, src, box, W, H) { const sx = Math.max(0, box.x), sy = Math.max(0, box.y), ex = Math.min(S.W, box.x + box.w), ey = Math.min(S.H, box.y + box.h), kx = W / box.w, ky = H / box.h; if (ex > sx && ey > sy) g.drawImage(src, sx, sy, ex - sx, ey - sy, (sx - box.x) * kx, (sy - box.y) * ky, (ex - sx) * kx, (ey - sy) * ky); }
async function poseOn(e, box) {
  const Z = POSE.S; if (pc.width !== Z) { pc.width = pc.height = Z; }
  pg.fillStyle = '#000'; pg.fillRect(0, 0, Z, Z); blit(pg, e.c, { x: box.x, y: box.y, w: box.s, h: box.s }, Z, Z);
  const t = tf.tidy(() => POSE.m.execute(tf.browser.fromPixels(pc).toInt().expandDims(0))), d = await t.data(); t.dispose();
  const kp = []; for (let j = 0; j < 17; j++) kp.push([box.x + d[j * 3 + 1] * box.s, box.y + d[j * 3] * box.s, d[j * 3 + 2]]); return kp;
}
function boxOf(kp) { const c = kp.filter(p => p[2] > 0.25); if (c.length < 6) return null; const xs = c.map(p => p[0]), ys = c.map(p => p[1]), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys), s = Math.max(x1 - x0, y1 - y0) * 1.45 + 40; return { x: (x0 + x1) / 2 - s / 2, y: (y0 + y1) / 2 - s / 2, s }; }

export async function analyzeSwing(onProg) {
  const m = await poseReady(); if (!m) return { err: 'model' };
  const st = Math.max(1, Math.round(S.fps / 30)), i0 = Math.max(0, S.impact - Math.round(2.4 * S.fps)), i1 = Math.min(S.N - 1, S.impact + Math.round(0.9 * S.fps)), F = [];
  let box = null;
  for (let i = i0; i <= i1; i += st) {
    const e = await getFrame(i);
    if (!box) { const L = Math.max(S.W, S.H); box = { x: (S.W - L) / 2, y: (S.H - L) / 2, s: L }; for (let r = 0; r < 2; r++) { const kp = await poseOn(e, box); box = boxOf(kp) || box; } }
    const kp = await poseOn(e, box), nb = boxOf(kp); if (nb) box = { x: box.x * 0.3 + nb.x * 0.7, y: box.y * 0.3 + nb.y * 0.7, s: box.s * 0.3 + nb.s * 0.7 };
    F.push({ i, kp }); onProg((i - i0) / (i1 - i0 + 1));
  }
  return computeSwing(F);
}

export function computeSwing(F) {
  const n = F.length; if (n < 12) return { err: 'short' };
  const P = F.map(f => f.kp.map(p => p.slice()));
  for (let t = 1; t < n - 1; t++) for (let k = 0; k < 17; k++) for (let c = 0; c < 2; c++) { const a = F[t - 1].kp[k][c], b = F[t].kp[k][c], d = F[t + 1].kp[k][c]; P[t][k][c] = a + b + d - Math.max(a, b, d) - Math.min(a, b, d); }
  const mid = (p, a, b) => [(p[a][0] + p[b][0]) / 2, (p[a][1] + p[b][1]) / 2];
  const headOf = p => { let sx = 0, sy = 0, w = 0; for (let k = 0; k < 5; k++) { const c = p[k][2]; if (c > 0.15) { sx += p[k][0] * c; sy += p[k][1] * c; w += c; } } return w ? [sx / w, sy / w] : [p[0][0], p[0][1]]; };
  const Sr = P.map(p => ({ hip: mid(p, 11, 12), sh: mid(p, 5, 6), hd: headOf(p), hn: mid(p, 9, 10) }));
  const med = a => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; }, dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  if (med(F.map(f => (f.kp[5][2] + f.kp[6][2] + f.kp[11][2] + f.kp[12][2]) / 4)) < 0.25) return { err: 'low' };
  const T = med(Sr.slice(0, Math.min(8, n)).map(s => dist(s.sh, s.hip)));
  const impF = S.fit ? S.fit.x[3] * S.fps : S.impact;
  const kOf = fr => { let b = 0; for (let k = 0; k < n; k++) if (Math.abs(F[k].i - fr) < Math.abs(F[b].i - fr)) b = k; return b; };
  const kImp = kOf(impF), kLo = Math.max(1, kOf(impF - 1.6 * S.fps));
  let kTop = kLo; for (let k = kLo; k < kImp - 1; k++) if (Sr[k].hn[1] < Sr[kTop].hn[1]) kTop = k;
  const minY = Sr[kTop].hn[1]; let kTop2 = kTop; for (let k = kTop; k < kImp - 1; k++) { if (Sr[k].hn[1] <= minY + 0.08 * T) kTop2 = k; else break; }
  const vel = k => k > 0 ? dist(Sr[k].hn, Sr[k - 1].hn) / ((F[k].i - F[k - 1].i) || 1) : 0, still = 0.012 * T;
  let kTk = kTop; while (kTk > 1 && !(vel(kTk) < still && vel(kTk - 1) < still)) kTk--;
  const kA0 = Math.max(0, kTk - 5), A = Sr.slice(kA0, kTk + 1), PA = P.slice(kA0, kTk + 1);
  const am = key => [med(A.map(s => s[key][0])), med(A.map(s => s[key][1]))];
  const addr = { hip: am('hip'), sh: am('sh'), hd: am('hd'), hn: am('hn') };
  const lerpAt = key => { let a = 0; for (let k = 0; k < n - 1; k++) if (F[k].i <= impF) a = k; const b = Math.min(n - 1, a + 1), f = F[b].i > F[a].i ? clamp((impF - F[a].i) / (F[b].i - F[a].i), 0, 1) : 0; return [Sr[a][key][0] + (Sr[b][key][0] - Sr[a][key][0]) * f, Sr[a][key][1] + (Sr[b][key][1] - Sr[a][key][1]) * f]; };
  const imp = { hip: lerpAt('hip'), sh: lerpAt('sh'), hd: lerpAt('hd'), hn: lerpAt('hn') };
  const b = Math.sign(S.tee.x - addr.hip[0]) || 1, kb = 1.68 / S.tee.d, tIn = T * kb, k = tIn > 15 && tIn < 24 ? kb : 20 / T;
  const spine = s => Math.atan2(Math.abs(s.sh[0] - s.hip[0]), s.hip[1] - s.sh[1]) * 180 / Math.PI;
  let dip = 0; for (let q = kTop2; q <= kImp; q++) dip = Math.max(dip, (Sr[q].hd[1] - addr.hd[1]) * k);
  const Yc = addr.hip[1] - 0.5 * T, cross = (k0, k1, down) => { for (let q = k0 + 1; q <= Math.min(k1, n - 1); q++) { const y0 = Sr[q - 1].hn[1], y1 = Sr[q].hn[1]; if (down ? (y0 < Yc && y1 >= Yc) : (y0 > Yc && y1 <= Yc)) { const f = (Yc - y0) / ((y1 - y0) || 1); return Sr[q - 1].hn[0] + (Sr[q].hn[0] - Sr[q - 1].hn[0]) * f; } } return null; };
  const xb = cross(kTk, kTop, false), xd = cross(kTop2, kImp + 1, true);
  const ang = (a, o, c) => { const v1 = [a[0] - o[0], a[1] - o[1]], v2 = [c[0] - o[0], c[1] - o[1]]; return Math.acos(clamp((v1[0] * v2[0] + v1[1] * v2[1]) / ((Math.hypot(...v1) * Math.hypot(...v2)) || 1), -1, 1)) * 180 / Math.PI; };
  const pa = PA[PA.length - 1], knees = []; for (const [h, kn, an] of [[11, 13, 15], [12, 14, 16]]) if (pa[h][2] > 0.3 && pa[kn][2] > 0.3 && pa[an][2] > 0.3) knees.push(180 - ang(pa[h], pa[kn], pa[an]));
  const back = (F[kTop2].i - F[kTk].i) / S.fps, down = (impF - F[kTop2].i) / S.fps, partial = kTk === 0;
  return {
    k, b, T, addr, imp, partial, tempo: !partial && down > 0.05 && back > 0.1 ? back / down : null, back, down,
    hip: (imp.hip[0] - addr.hip[0]) * b * k, headDrop: (imp.hd[1] - addr.hd[1]) * k, dip, headToward: (imp.hd[0] - addr.hd[0]) * b * k,
    spineA: spine(addr), spineI: spine(imp), path: xb != null && xd != null ? (xd - xb) * b * k : null, topH: (addr.sh[1] - Sr[kTop2].hn[1]) / T,
    knee: knees.length ? knees.reduce((a, v) => a + v, 0) / knees.length : null,
    frames: { addr: F[kTk].i, top: F[kTop2].i, imp: F[kImp].i, fin: F[n - 1].i }, P, kIdx: { addr: kTk, top: kTop2, imp: kImp, fin: n - 1 }
  };
}

/* ---------- coaching notes: what went wrong / what's working ---------- */
export function notes(sw, R, hand, club) {
  const leadSide = hand === 'R' ? 'left' : 'right';
  const W = [], G = [], sh = R.shape, sl = sh === 'Slice' || sh === 'Fade', hk = sh === 'Hook' || sh === 'Draw', add = (sev, o) => { if (sev >= 1) W.push({ ...o, sev }); };
  if (sw && !sw.err) {
    if (sw.hip >= 2.5) add(sw.hip / 2.5, {
      h: 'Hips moved toward the ball', val: '+' + sw.hip.toFixed(1) + ' in', g: [sw.hip, 0, 8, 0, 1.5],
      p: `From address to impact your hips pushed ${sw.hip.toFixed(1)} inches toward the ball. That takes away the room your arms need, so you stand up and save the shot with your hands.` + (sl ? ` It tends to leave the face open, which fits the ${sh.toLowerCase()} on this one.` : hk ? ` Your hands flip to save it, which fits the ${sh.toLowerCase()}.` : ''),
      fix: 'Turn your belt buckle toward the target while your backside stays back. Feel your lead hip move behind you, not toward the ball.',
      drill: `Wall drill: set up with your backside touching a wall or chair. Make slow half swings and keep your ${leadSide} glute on it through impact.`
    });
    else if (sw.hip < 1.5) G.push({ h: 'Hips stayed back', p: `They moved ${Math.max(0, sw.hip).toFixed(1)} in toward the ball by impact, which keeps room for your arms.` });
    const ds = sw.spineI - sw.spineA, ee = W.find(w => w.h === 'Hips moved toward the ball');
    if (ee && ds <= -6) { ee.h = 'Early extension'; ee.sev += (-ds / 6) * 0.5; ee.p = `From address to impact your hips pushed ${sw.hip.toFixed(1)} inches toward the ball and your upper body rose about ${Math.round(-ds)}°. That takes away the room your arms need, so you stand up and save the shot with your hands.` + (sl ? ` It tends to leave the face open, which fits the ${sh.toLowerCase()} on this one.` : hk ? ` Your hands flip to save it, which fits the ${sh.toLowerCase()}.` : ''); }
    else if (ds <= -7) add(-ds / 7, {
      h: 'You stood up through impact', val: Math.round(-ds) + '° taller', g: [-ds, 0, 20, 0, 4],
      p: `Your spine angle opened about ${Math.round(-ds)}° from address to impact. Standing up lifts the club off its arc, which shows up as thin or toe strikes.`,
      fix: "Keep your chest over the ball until it's gone. Let your arms swing past your body instead of lifting your body to make room.",
      drill: 'Chair drill: hit half shots with a chair just touching your backside, keeping your chest pointed at the ball through impact.'
    });
    else if (Math.abs(ds) < 4) G.push({ h: 'Posture held', p: `Your spine angle at impact stayed within ${Math.max(1, Math.round(Math.abs(ds)))}° of address.` });
    if (sw.dip >= 2.2) add(sw.dip / 2.2, {
      h: 'Head dropped on the way down', val: sw.dip.toFixed(1) + ' in', g: [sw.dip, 0, 6, 0, 1.2],
      p: `Your head sank about ${sw.dip.toFixed(1)} inches during the downswing. Dropping moves the low point of your swing, which leads to fat and thin contact.`,
      fix: 'Stay tall as you start down. Feel your chest stay the same height while your hips turn.',
      drill: "Shadow drill: with the sun behind you, keep your head's shadow on a tee stuck in the ground until after impact."
    });
    else if (sw.headDrop <= -2.5) add(-sw.headDrop / 2.5, {
      h: 'Head came up early', val: (-sw.headDrop).toFixed(1) + ' in', g: [-sw.headDrop, 0, 6, 0, 1.2],
      p: `Your head rose about ${(-sw.headDrop).toFixed(1)} inches by impact. Lifting pulls the club up with it, a common cause of thin and topped shots.`,
      fix: 'Keep your eyes on the back of the ball until your trail shoulder turns your chin.',
      drill: 'Coin drill: set a coin just behind the ball and keep looking at it until your follow-through.'
    });
    else if (sw.dip < 1.5 && Math.abs(sw.headDrop) < 1.5) G.push({ h: 'Steady head', p: `Your head stayed within about ${Math.max(0.5, sw.dip, Math.abs(sw.headDrop)).toFixed(1)} in of where it started.` });
    if (sw.headToward >= 2.5) add(sw.headToward / 2.5, {
      h: 'Weight drifted to your toes', val: sw.headToward.toFixed(1) + ' in', g: [sw.headToward, 0, 6, 0, 1.2],
      p: `Your head moved ${sw.headToward.toFixed(1)} inches closer to the ball by impact, which usually means your weight slid onto your toes.`,
      fix: 'Keep your weight over the middle of your feet and start the downswing from your heels.',
      drill: 'Toes-up drill: hit balls with your toes lifted inside your shoes so you have to stay back on your heels.'
    });
    if (sw.tempo != null) {
      if (sw.tempo < 2.3) add(2.3 / sw.tempo, {
        h: 'Quick from the top', val: sw.tempo.toFixed(1) + ' : 1', g: [sw.tempo, 1, 5, 2.6, 3.4],
        p: `Your backswing took ${sw.back.toFixed(2)} s and your downswing ${sw.down.toFixed(2)} s. Good players sit near 3 to 1. Rushing the change of direction throws the club early and costs contact and speed.`,
        fix: 'Let the backswing finish before you start down. Count "one, two" going back and "three" coming down.',
        drill: 'Pause drill: make half-speed swings with a full one-second stop at the top.'
      });
      else if (sw.tempo >= 2.5 && sw.tempo <= 3.6) G.push({ h: 'Good tempo', p: `${sw.tempo.toFixed(1)} to 1 (${sw.back.toFixed(2)} s back, ${sw.down.toFixed(2)} s down), right around tour average.` });
    }
    if (sw.path != null) {
      if (sw.path >= 3) add(sw.path / 3, {
        h: 'Over the top', val: sw.path.toFixed(1) + ' in out', g: [sw.path, -8, 8, -2, 2],
        p: `Starting down, your hands moved ${sw.path.toFixed(1)} inches farther from your body than on the way back. That throws the club outside the line and across the ball` + (sl ? `, the classic recipe for the ${sh.toLowerCase()} you hit.` : '.'),
        fix: 'Start the downswing with your lower body and let your trail elbow drop toward your hip before your shoulders turn.',
        drill: 'Headcover drill: set a headcover just outside and a few inches behind the ball, then swing without touching it.'
      });
      else if (sw.path <= -3.5) add(-sw.path / 3.5, {
        h: 'Hands dropped too far inside', val: (-sw.path).toFixed(1) + ' in in', g: [sw.path, -8, 8, -2, 2],
        p: `Coming down, your hands worked ${(-sw.path).toFixed(1)} inches closer to your body than on the way back. Too far inside leads to pushes and hooks` + (hk ? `, which fits the ${sh.toLowerCase()}.` : '.'),
        fix: 'Feel your hands stay in front of your chest as you turn through.',
        drill: 'Gate drill: push two tees in just outside the heel and toe and swing through the gate without touching them.'
      });
      else if (Math.abs(sw.path) < 2) G.push({ h: 'On-plane hand path', p: `Your hands came down within ${Math.max(0.5, Math.abs(sw.path)).toFixed(1)} in of their backswing path.` });
    }
    if (sw.knee != null && sw.knee < 8) add(8 / Math.max(sw.knee, 2), {
      h: 'Legs too straight at address', val: Math.round(sw.knee) + '° flex', g: [sw.knee, 0, 50, 15, 35],
      p: `Your knees were flexed only about ${Math.round(sw.knee)}°. Locked legs make it hard to turn and keep your posture.`, fix: 'Soften your knees until you feel athletic, like guarding someone in basketball.', drill: 'Set up in front of a mirror and add flex until your knees sit just over your shoelaces.'
    });
    else if (sw.knee != null && sw.knee > 48) add(sw.knee / 48, {
      h: 'Too much knee bend', val: Math.round(sw.knee) + '° flex', g: [sw.knee, 0, 60, 15, 35],
      p: `About ${Math.round(sw.knee)}° of knee flex puts you in a squat, which makes you rise up during the swing.`, fix: 'Hinge more from your hips and straighten your legs a little.', drill: 'Set up in front of a mirror and add flex until your knees sit just over your shoelaces.'
    });
  }
  const fl = [], curve = Math.abs(Math.round(R.st.curve));
  if (sh === 'Slice' && !W.some(w => /top|toward the ball|Early extension/.test(w.h))) fl.push({ sev: 1.1, h: 'Square the clubface', val: curve + ' yds curve', g: [curve, 0, 80, 0, 10], p: `The ball curved about ${curve} yards. That much curve means the face was well open to your swing path at impact.`, fix: 'Strengthen your grip a touch (turn both hands away from the target until you see two or three knuckles on your lead hand) and let your forearms rotate through the ball.', drill: 'Split-hand drill: hit half shots with your hands two inches apart on the grip to feel the club release.' });
  if (sh === 'Hook' && !W.some(w => /inside|toward the ball|Early extension/.test(w.h))) fl.push({ sev: 1.1, h: 'Quiet your hands', val: curve + ' yds curve', g: [curve, 0, 80, 0, 10], p: `The ball curved about ${curve} yards. The face closed too fast through impact.`, fix: 'Weaken your grip slightly and keep your chest turning so your hands don\'t have to flip.', drill: 'Hold-off drill: hit half shots and hold the finish with the clubface pointing at the sky.' });
  /* spin and launch targets are driver numbers, so they only apply to the driver */
  if (club === 'driver') {
    if (R.rpm > 3300) fl.push({ sev: 1, h: 'Too much spin', val: R.rpm.toLocaleString('en-US') + ' rpm', g: [R.rpm, 1500, 5500, 2000, 2800], p: 'A driver wants about 2,000 to 2,800 rpm. Extra spin turns speed into height and curve instead of distance.', fix: 'Hit up on it: tee it so half the ball sits above the face, play it off your lead heel and tilt your spine slightly away from the target.', drill: 'Tee-height ladder: hit five balls at each of three tee heights and keep the height that flies farthest.' });
    else if (R.la < 10) fl.push({ sev: 1, h: 'Launch it higher', val: R.la + '°', g: [R.la, 4, 24, 12, 16], p: `A ${R.la}° launch is low for a driver, so you're probably hitting down on it.`, fix: 'Tee it higher, move the ball up to your lead heel and feel like you sweep it off the tee.', drill: 'Tee-height ladder: hit five balls at each of three tee heights and keep the height that flies farthest.' });
  }
  W.sort((a, b) => b.sev - a.sev);
  return { W: [...W, ...fl].slice(0, 4), G: G.slice(0, 4) };
}

/* ---------- key frames: address, top, impact, finish with a skeleton and reference lines ---------- */
const EDGES = [[5, 6], [5, 7], [7, 9], [6, 8], [8, 10], [5, 11], [6, 12], [11, 12], [11, 13], [13, 15], [12, 14], [14, 16]];
export async function drawKeyFrames(sw, strip, isCurrent) {
  strip.innerHTML = '';
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9; for (const p of sw.P) for (const q of p) if (q[2] > 0.3) { x0 = Math.min(x0, q[0]); x1 = Math.max(x1, q[0]); y0 = Math.min(y0, q[1]); y1 = Math.max(y1, q[1]); }
  const h = (y1 - y0) * 1.18 + sw.T * 0.5, w = h * 0.74, box = { x: (x0 + x1) / 2 - w / 2, y: y0 - sw.T * 0.45, w, h };
  const caps = { addr: ['Address', '0.00 s'], top: ['Top', sw.back.toFixed(2) + ' s back'], imp: ['Impact', (sw.hip >= 0 ? '+' : '') + sw.hip.toFixed(1) + ' in hips'], fin: ['Finish', ''] };
  for (const key of ['addr', 'top', 'imp', 'fin']) {
    const fig = document.createElement('figure'); fig.className = 'kf'; const c = document.createElement('canvas'); c.width = 420; c.height = Math.round(420 * h / w);
    const cap = document.createElement('figcaption'); const b = document.createElement('b'), s = document.createElement('span'); b.textContent = caps[key][0]; s.textContent = caps[key][1]; cap.append(b, s); fig.append(c, cap); strip.append(fig);
    const e = await getFrame(sw.frames[key]); if (!isCurrent()) return;
    const g = c.getContext('2d'); g.fillStyle = '#0c0c0e'; g.fillRect(0, 0, c.width, c.height); blit(g, e.c, box, c.width, c.height);
    g.fillStyle = 'rgba(0,0,0,.25)'; g.fillRect(0, 0, c.width, c.height);
    const sc = c.width / box.w, X = x => (x - box.x) * sc, Y = y => (y - box.y) * sc, A = sw.addr;
    g.setLineDash([10, 7]); g.lineWidth = 3; g.strokeStyle = '#ff453a'; g.beginPath(); g.moveTo(X(A.hip[0]), Y(A.hip[1] - sw.T * 0.7)); g.lineTo(X(A.hip[0]), Y(A.hip[1] + sw.T * 1.1)); g.stroke();
    g.strokeStyle = '#ffd60a'; g.beginPath(); g.moveTo(X(A.hd[0] - sw.T * 0.8), Y(A.hd[1])); g.lineTo(X(A.hd[0] + sw.T * 0.8), Y(A.hd[1])); g.stroke(); g.setLineDash([]);
    const p = sw.P[sw.kIdx[key]]; g.lineCap = 'round'; g.strokeStyle = 'rgba(255,255,255,.92)'; g.lineWidth = 4;
    for (const [a, bb] of EDGES) if (p[a][2] > 0.2 && p[bb][2] > 0.2) { g.beginPath(); g.moveTo(X(p[a][0]), Y(p[a][1])); g.lineTo(X(p[bb][0]), Y(p[bb][1])); g.stroke(); }
    for (let j = 5; j < 17; j++) if (p[j][2] > 0.2) { g.fillStyle = '#fff'; g.beginPath(); g.arc(X(p[j][0]), Y(p[j][1]), 4.5, 0, 7); g.fill(); }
    const hp = [(p[11][0] + p[12][0]) / 2, (p[11][1] + p[12][1]) / 2]; g.fillStyle = '#ff453a'; g.beginPath(); g.arc(X(hp[0]), Y(hp[1]), 8, 0, 7); g.fill();
    let hx = 0, hy = 0, hw = 0; for (let j = 0; j < 5; j++) { const q = p[j]; if (q[2] > 0.15) { hx += q[0] * q[2]; hy += q[1] * q[2]; hw += q[2]; } }
    if (hw) { g.strokeStyle = '#ffd60a'; g.lineWidth = 3; g.beginPath(); g.arc(X(hx / hw), Y(hy / hw), sw.T * 0.16 * sc, 0, 7); g.stroke(); }
  }
}
