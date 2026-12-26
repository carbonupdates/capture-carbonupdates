// Copies browser libraries into public/vendor so the site needs no CDN.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
const out = 'public/vendor';
rmSync(out, { recursive: true, force: true });
const n = 'node_modules/', f = `${n}@fontsource/mukta/files/`;
const files = {
  [`${n}three/build/three.module.js`]: 'three/three.module.js',
  [`${n}three/build/three.core.js`]: 'three/three.core.js',
  [`${n}three/examples/jsm/controls/OrbitControls.js`]: 'three/addons/controls/OrbitControls.js',
  [`${n}three/examples/jsm/postprocessing/Pass.js`]: 'three/addons/postprocessing/Pass.js',
  [`${n}@sparkjsdev/spark/dist/spark.module.min.js`]: 'spark/spark.module.js',
  [`${n}leaflet/dist/leaflet.js`]: 'leaflet/leaflet.js',
  [`${n}leaflet/dist/leaflet.css`]: 'leaflet/leaflet.css',
  [`${n}leaflet/dist/images`]: 'leaflet/images',
};
for (const w of [400, 600, 800]) for (const s of ['latin', 'devanagari']) files[`${f}mukta-${s}-${w}-normal.woff2`] = `fonts/mukta-${s}-${w}.woff2`;
for (const [from, to] of Object.entries(files)) { mkdirSync(dirname(join(out, to)), { recursive: true }); cpSync(from, join(out, to), { recursive: true }); }
// Full paths instead of an inline import map, which the security policy would block.
for (const f of ['three/addons/controls/OrbitControls.js', 'three/addons/postprocessing/Pass.js', 'spark/spark.module.js']) {
  const p = join(out, f), a = readFileSync(p, 'utf8'), b = a.replace(/(\bfrom\s*|\bimport\s*)(["'])three\2/g, '$1$2/vendor/three/three.module.js$2').replace(/(\bfrom\s*)(["'])three\/addons\//g, '$1$2/vendor/three/addons/');
  if (a === b) throw new Error(`${f}: the three import was not found`);
  writeFileSync(p, b);
}
console.log('vendored', Object.keys(files).length);
