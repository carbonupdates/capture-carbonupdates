// The example on the home page: one flat video frame that opens into 3D, on three dates.
// About 50,000 coloured points, built here, drawn with plain WebGL so it is quick on phones.
import { $ } from '/js/common.js';
const cv = $('scene'), small = matchMedia('(pointer: coarse)').matches; // phones: less graphics memory
const gl = cv.getContext('webgl', { alpha: true, antialias: !small, premultipliedAlpha: true });
if (!gl) $('demo').hidden = true; else start();
function start() {
  let seed = 7; const R = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }, N = () => (R() + R() + R() - 1.5) / 1.5;
  const P = [], C = [[], [], []], S = [], L = []; // position, colour on each date, size, how early a leaf falls (2 = never)
  const sun = [0.45, 0.8, 0.4], put = (x, y, z, n, cols, size, leaf = 2) => {
    const l = 0.62 + 0.45 * Math.max(0, n[0] * sun[0] + n[1] * sun[1] + n[2] * sun[2]) + 0.09 * N();
    P.push(x, y, z); S.push(size); L.push(leaf);
    cols.forEach((c, d) => C[d].push(...c.map((v) => Math.min(1, (v / 255) * l))));
  };
  const same = (c) => [c, c, c];
  // Ground: a round patch of grass with a worn path
  for (let i = 0; i < 15000; i++) { const a = R() * 6.283, r = 2.75 * Math.sqrt(R()), x = r * Math.cos(a), z = r * Math.sin(a), path = Math.abs(x + 0.25 * Math.sin(z * 2)) < 0.42 && z > 1;
    put(x, 0.05 * Math.sin(x * 2) * Math.cos(z * 2) + 0.02 * N(), z, [0, 1, 0], path ? [[196, 160, 118], [150, 112, 80], [205, 172, 128]] : [[122, 150, 70], [62, 128, 62], [172, 152, 82]], 0.075); }
  // Two steps of dressed stone, laid in courses
  const block = (w, y0, y1, d) => {
    const area = 4 * w * 2 * (y1 - y0), n = Math.round(area * 1000);
    for (let i = 0; i < n; i++) { const f = Math.floor(R() * 4), u = (R() * 2 - 1) * w, y = y0 + R() * (y1 - y0), row = Math.floor(y / 0.17), col = Math.floor(u / 0.36 + (row % 2) * 0.5);
      const joint = ((y / 0.17) % 1) < 0.13 || (((u / 0.36 + (row % 2) * 0.5) % 1) + 1) % 1 < 0.07, k = joint ? 0.5 : 0.86 + 0.2 * Math.abs(Math.sin(col * 12.9 + row * 78.2 + f * 3.3));
      const nrm = [[0, 0, 1], [1, 0, 0], [0, 0, -1], [-1, 0, 0]][f], p = [[u, w], [w, u], [u, -w], [-w, u]][f]; put(p[0], y, p[1], nrm, same([168 * k, 150 * k, 134 * k]), 0.045); }
    for (let i = 0; i < w * w * 4 * 750; i++) { const x = (R() * 2 - 1) * w, z = (R() * 2 - 1) * w; if (Math.max(Math.abs(x), Math.abs(z)) < d) continue; const e = Math.abs(((x / 0.5) % 1 + 1) % 1 - 0.5) > 0.47 || Math.abs(((z / 0.5) % 1 + 1) % 1 - 0.5) > 0.47 ? 0.72 : 1; put(x, y1, z, [0, 1, 0], same([206 * e, 190 * e, 170 * e]), 0.05); }
  };
  block(1.62, 0, 0.42, 1.12); block(1.15, 0.42, 0.86, 0.12);
  // Trunk and branches
  const tips = [], limb = (a, b, r0, r1, depth) => {
    const d = a.map((v, i) => b[i] - v), len = Math.hypot(...d), u = d.map((v) => v / len), s = Math.abs(u[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
    const e = [u[1] * s[2] - u[2] * s[1], u[2] * s[0] - u[0] * s[2], u[0] * s[1] - u[1] * s[0]], m = Math.hypot(...e), v1 = e.map((x) => x / m), v2 = [u[1] * v1[2] - u[2] * v1[1], u[2] * v1[0] - u[0] * v1[2], u[0] * v1[1] - u[1] * v1[0]];
    for (let i = 0; i < len * (r0 + r1) * 3400; i++) { const t = R(), g = R() * 6.283, r = (r0 + (r1 - r0) * t) * (1 + 0.13 * Math.sin(g * 5 + t * 3)), n = v1.map((x, k) => x * Math.cos(g) + v2[k] * Math.sin(g)); put(...a.map((x, k) => x + d[k] * t + n[k] * r), n, same([122, 92, 70]), 0.045); }
    if (!depth) { tips.push(b); return; }
    for (let k = 0, n = depth === 3 ? 5 : 3; k < n; k++) { const g = (k / n) * 6.283 + R() * 1.1, sp = 0.62 + R() * 0.35, l = len * (depth === 3 ? 0.62 : 0.7); limb(b, [b[0] + Math.cos(g) * l * sp, b[1] + l * (0.42 + 0.35 * R()), b[2] + Math.sin(g) * l * sp], r1, r1 * 0.55, depth - 1); }
  };
  limb([0, 0.8, 0], [0.1, 2.15, -0.04], 0.27, 0.16, 3);
  // Leaves around every twig
  const per = Math.round(23000 / tips.length);
  for (const t of tips) for (let i = 0; i < per; i++) { const n = [N(), N(), N()], y = R();
    put(t[0] + n[0] * 0.52, t[1] + 0.08 + n[1] * 0.38, t[2] + n[2] * 0.52, [n[0] * 0.8, 0.25 + n[1], n[2] * 0.8], [[118 + 40 * y, 168 + 25 * y, 62], [34 + 22 * y, 102 + 34 * y, 48], [206 - 40 * y, 122 + 30 * y, 40]], 0.062, R()); }
  const count = S.length, sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; }, prog = gl.createProgram();
  gl.attachShader(prog, sh(gl.VERTEX_SHADER, `attribute vec3 p,a,b,c; attribute float s,l; uniform vec3 mix3; uniform vec4 v; uniform vec2 turn; uniform float fall; varying vec3 col;
    void main(){ vec3 q=vec3(p.x,p.y-1.55,p.z*v.x); float cy=cos(turn.x),sy=sin(turn.x); q=vec3(q.x*cy+q.z*sy,q.y,-q.x*sy+q.z*cy); float cx=cos(turn.y),sx=sin(turn.y); q=vec3(q.x,q.y*cx-q.z*sx,q.y*sx+q.z*cx);
      float d=9.5-q.z; gl_Position=vec4(q.x*v.y/v.z,q.y*v.y,(d-6.)/8.*d-d*.5,d); col=a*mix3.x+b*mix3.y+c*mix3.z; gl_PointSize=(l<fall?0.:s)*v.w/d; }`));
  gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, 'precision mediump float; varying vec3 col; void main(){ vec2 k=gl_PointCoord-.5; if(dot(k,k)>.25) discard; gl_FragColor=vec4(col,1.); }'));
  gl.linkProgram(prog); gl.useProgram(prog); gl.enable(gl.DEPTH_TEST);
  const at = (name, data, n) => { const i = gl.getAttribLocation(prog, name); gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW); gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, n, gl.FLOAT, false, 0, 0); data.length = 0; };
  at('p', P, 3); at('a', C[0], 3); at('b', C[1], 3); at('c', C[2], 3); at('s', S, 1); at('l', L, 1);
  const U = (n) => gl.getUniformLocation(prog, n), u = { m: U('mix3'), v: U('v'), t: U('turn'), f: U('fall') };
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches, FALL = [0.22, 0, 0.55];
  const now = { deep: still ? 1 : 0.02, turn: still ? 0.6 : 0, tilt: still ? 0.2 : 0.04, m: [1, 0, 0], fall: FALL[0] }, to = { deep: 1, turn: 0.6, tilt: 0.2, m: [1, 0, 0], fall: FALL[0] };
  let going = false, last = 0, resting = false;
  function draw(ts) {
    if (resting) return;
    const k = still ? 1 : 1 - Math.exp(-Math.min(50, ts - last || 16) / 260); last = ts; let far = 0;
    const near = (a, b) => { far = Math.max(far, Math.abs(b - a)); return a + (b - a) * k; };
    for (const n of ['deep', 'turn', 'tilt', 'fall']) now[n] = near(now[n], to[n]);
    now.m = now.m.map((x, i) => near(x, to.m[i])); paint();
    going = far > 0.0006; if (going) requestAnimationFrame(draw);
  }
  const wake = () => { if (!going) { going = true; last = performance.now(); requestAnimationFrame(draw); } };
  function paint() {
    if (resting) return;
    const r = Math.min(devicePixelRatio || 1, small ? 1.5 : 2), w = Math.round(cv.clientWidth * r), h = Math.round(cv.clientHeight * r); if (!w || !h) return;
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
    const zoom = 3.0 * Math.min(1, (w / h) * 1.12);
    gl.viewport(0, 0, w, h); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.uniform3fv(u.m, now.m); gl.uniform4f(u.v, now.deep, zoom, w / h, h * zoom * 0.5); gl.uniform2f(u.t, now.turn, now.tilt); gl.uniform1f(u.f, now.fall); gl.drawArrays(gl.POINTS, 0, count);
  }
  new ResizeObserver(paint).observe(cv);
  // Before a phone opens its gallery: keep a still picture and give all graphics memory back.
  addEventListener('scene:rest', () => {
    if (resting) return;
    paint(); const im = new Image(); im.src = cv.toDataURL(); im.alt = 'Example: a stone chautari and tree in 3D'; im.className = 'still';
    resting = true; gl.getExtension('WEBGL_lose_context')?.loseContext(); cv.width = cv.height = 1; cv.replaceWith(im); $('dates').hidden = true;
  });
  const open = () => { $('demo').classList.add('open'); wake(); };
  if (still) open(); else setTimeout(open, 1100); // first the flat frame, then it opens
  let hold = null;
  cv.onpointerdown = (e) => { hold = [e.clientX, to.turn]; cv.setPointerCapture(e.pointerId); open(); };
  cv.onpointermove = (e) => { if (hold) { to.turn = hold[1] + (e.clientX - hold[0]) / 130; wake(); } };
  cv.onpointerup = cv.onpointercancel = () => { hold = null; };
  $('dates').onclick = (e) => { const b = e.target.closest('[data-d]'); if (!b) return; const d = +b.dataset.d; for (const x of $('dates').querySelectorAll('button')) x.setAttribute('aria-pressed', x === b); to.m = [0, 1, 2].map((i) => +(i === d)); to.fall = FALL[d]; to.turn += 0.25; open(); };
}
