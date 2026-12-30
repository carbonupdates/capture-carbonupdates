import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
/** Smallest JPEG-like file with real EXIF: GPS, date, camera make. */
export function photo({ lat, lng, date, make = 'Apple', orientation = 1, pad = 0 } = {}) {
  const b = Buffer.alloc(600); let d = 200; // values area
  const w16 = (o, v) => b.writeUInt16LE(v, o), w32 = (o, v) => b.writeUInt32LE(v, o);
  b.write('II', 0); w16(2, 42); w32(4, 8);
  const ascii = (s) => { const at = d; b.write(s + '\0', at, 'latin1'); d += s.length + 1 + ((s.length + 1) % 2); return [2, s.length + 1, at]; };
  const rat3 = (v) => { const at = d, D = Math.floor(v), M = Math.floor((v - D) * 60), S = Math.round(((v - D) * 60 - M) * 60 * 10000); [[D, 1], [M, 1], [S, 10000]].forEach(([n, q], i) => { w32(at + i * 8, n); w32(at + i * 8 + 4, q); }); d += 24; return [5, 3, at]; };
  const ifd = (at, es) => { w16(at, es.length); es.forEach(([tag, [t, n, v]], i) => { const o = at + 2 + i * 12; w16(o, tag); w16(o + 2, t); w32(o + 4, n); if (t === 2 && n <= 4) b.write(String(v), o + 8, 'latin1'); else if (t === 3) w16(o + 8, v); else w32(o + 8, v); }); };
  const e0 = [[0x010f, ascii(make)], [0x0112, [3, 1, orientation]]];
  if (date) e0.push([0x8769, [4, 1, 80]]);
  if (lat != null) e0.push([0x8825, [4, 1, 110]]);
  ifd(8, e0);
  if (date) ifd(80, [[0x9003, ascii(date)]]);
  if (lat != null) ifd(110, [[1, [2, 2, lat < 0 ? 'S' : 'N']], [2, rat3(Math.abs(lat))], [3, [2, 2, lng < 0 ? 'W' : 'E']], [4, rat3(Math.abs(lng))]]);
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1, 0, 0]), Buffer.from('Exif\0\0', 'latin1'), b]); app1.writeUInt16BE(app1.length - 2, 2);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app1, Buffer.from([0xff, 0xda, 0, 2, 1, 2, 3]), Buffer.alloc(pad, 7), Buffer.from([0xff, 0xd9])]);
}
export async function server(port) {
  const dir = mkdtempSync(join(tmpdir(), 'cap-')), cfg = 'wrangler.test.jsonc'; // the real settings plus a test key
  writeFileSync(cfg, readFileSync('wrangler.jsonc', 'utf8').replace('"vars": {', '"vars": { "PROCESSOR_KEY": "pk", "DEV": "1",'));
  const p = spawn('node_modules/.bin/wrangler', ['dev', '-c', 'test/desk/wrangler.jsonc', '-c', cfg, '--port', String(port), '--ip', '127.0.0.1', '--persist-to', dir, '--show-interactive-dev-session=false'], { env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' }, detached: true });
  let out = ''; p.stdout.on('data', (x) => { out += x; }); p.stderr.on('data', (x) => { out += x; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 120; i++) { try { if ((await fetch(`${base}/api/config`)).ok) return { base, log: () => out, stop: () => { try { process.kill(-p.pid); } catch { /* gone */ } rmSync(dir, { recursive: true, force: true }); rmSync(cfg, { force: true }); } }; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 500)); }
  throw new Error(`server did not start\n${out}`);
}
