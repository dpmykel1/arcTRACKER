# arcTRACKER: Tracer Lab

A golf shot tracer that runs entirely in the browser. Upload a drive filmed from behind and it:

1. finds the ball on the tee,
2. finds the moment of impact,
3. finds and follows the ball in the air,
4. fits real ball-flight physics to the track and estimates ball speed, carry, launch angle, apex, spin and shot shape,
5. reads your swing with an on-device body model (MoveNet) and gives feedback.

If it can't find the ball on its own at any step, it asks for one tap at that step.

Live version (private to you until you share it): https://claude.ai/artifact/TALDBTGFQmb27WzB3g37z5

## Run it locally

Any static file server works; the app is plain HTML, CSS and ES modules.

```
npx serve .            # or: python3 -m http.server
```

Then open the printed address and upload a video. The body model loads TensorFlow.js from cdn.jsdelivr.net.

## Files

| Path | What it does |
| --- | --- |
| `index.html`, `css/` | Page shell and styles (design tokens in `css/tokens.css`) |
| `js/app.js` | Screens and flow: upload, automatic run, tap fallbacks, results, replay and video export |
| `js/engine.js` | Video frames, ball detection, tee finding, impact finding, tracking, automatic ball finding |
| `js/physics.js` | Ball-flight simulation, camera model and the least-squares flight fit |
| `js/fit-worker.js` | Runs the fit in a Web Worker so the page stays smooth |
| `js/render.js` | Tracer drawing, stat card, sample shot on the start screen |
| `js/swing.js` | MoveNet pose, swing measurements (tempo, hips, head, posture, path) and coaching notes |
| `js/sheet.js` | Bottom sheets: drag, flick to close, and the spring that finishes the move |
| `js/vendor/motion.js` | The spring from [Motion](https://motion.dev) (MIT), cut down to the one function used; how to rebuild it is at the top of the file |
| `js/insights.js` | Ball-flight advice used when the swing can't be read |
| `models/` | MoveNet Thunder (TF.js graph model; weights are base64 text) |
| `test/` | Synthetic test clips and automated tests (below) |

## Tests

The tests run the real app in headless Chromium against computer-generated clips whose true answer is known.

```
test/setup.sh                                   # once: fetch TensorFlow.js for offline tests
npm run fixtures                                # render the test clips (needs ffmpeg)
node test/run-suite.mjs                         # every clip, hands-free and with taps
node test/run-suite.mjs phone                   # one clip
MANUAL=0 node test/run-suite.mjs                # hands-free only
node test/swing-unit.mjs                        # swing measurement maths
node test/sheet.mjs                             # dragging and closing the bottom sheets (no clips needed)
node test/walkthrough.mjs                       # screenshots of every screen, phone and laptop
```

`test/make-fixture.mjs` draws a golfer from behind, a ball on a tee and the ball's flight using the app's own camera and physics model, adds noise, motion blur, camera shake and white distractors (shoes, tee markers, signs, an old ball), and encodes it with ffmpeg. The `.json` next to each clip holds the truth.

| Clip | What makes it hard |
| --- | --- |
| `easy` | Nothing: big ball, clean picture |
| `phone` | 1080×1920 portrait, 13 px ball, white shoes, tee marker, sign |
| `phone60` | 60 fps, 11 px ball, more noise and distractors |
| `tall` | Phone held at 1.5 m instead of the 1 m the app assumes |
| `lefty` | Left-handed golfer, tee right of centre |
| `preroll` | 5 s of waiting before the swing |
| `teeup` | Recording starts before the ball is teed up |
| `hard` | 720p, 8 px ball shrinking to 2 px, heavy compression and shake |
| `landscape` | 1920×1080, slice |

A result is `PASS` when carry and ball speed are within 8% of the truth, `ROUGH` within 15%.

## Known limits

- Tested on synthetic clips only. Real footage needs a check.
- The flight fit assumes the phone is about 1 m off the ground. Held much higher, carry and speed stay close but launch angle and apex read high.
- Distances scale with the measured ball size on the tee: 3% error there is about 3–4% on carry.
- On very small, blurry balls (about 2–3 px in the air) the automatic in-air search gives up and asks for a tap, by design.
