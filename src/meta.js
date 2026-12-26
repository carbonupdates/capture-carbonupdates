// Works out what a dropped file is, and reads the place and time stored inside it.
// Input is the first (and, for video, last) part of the file; nothing here needs the whole file.

const NPT = '+05:45'; // cameras store local time without a zone; captures are in Nepal
const dec = new TextDecoder('latin1');
export const extOf = (n) => (String(n).toLowerCase().match(/\.([a-z0-9]+)$/) || [])[1] || '';

export const IMAGE = ['jpg', 'jpeg', 'png', 'webp', 'heic', 'heif', 'dng', 'tif', 'tiff'];
export const VIDEO = ['mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi', '3gp'];
export const LIDAR = ['las', 'laz', 'e57', 'ply', 'xyz', 'pts'];
export const SENSOR = ['csv', 'json'];
export const TRACK = ['srt'];
export const ALLOWED = [...IMAGE, ...VIDEO, ...LIDAR, ...SENSOR, ...TRACK];

const DRONE = /\b(dji|autel|parrot|skydio|yuneec|hubsan|fimi|potensic|sensefly|wingtra)\b/i;
const CAMERA_NAME = /(^|[_\-. ])(ch\d{1,2}|cam(era)?[_-]?\d*|cctv|nvr|dvr|hikvision|dahua)([_\-. ]|$)/i;

export const okLat = (v) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 90;
export const okLng = (v) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 180;
const point = (lat, lng) => (okLat(lat) && okLng(lng) && !(lat === 0 && lng === 0) ? { lat, lng } : null);
/** Keeps believable capture times only (a camera with a dead clock says 1970 or 2000-01-01). */
export function okTime(ms) {
  return Number.isFinite(ms) && ms > Date.UTC(2003, 0, 1) && ms < Date.now() + 86400e3 ? Math.round(ms) : null;
}
export function parseTime(s) {
  if (typeof s === 'number') return okTime(s < 1e11 ? s * 1000 : s);
  let t = String(s || '').trim();
  if (/^\d{10}(\.\d+)?$/.test(t)) return okTime(Number(t) * 1000);
  if (/^\d{13}$/.test(t)) return okTime(Number(t));
  t = t.replace(/^(\d{4})[:/](\d{2})[:/](\d{2})/, '$1-$2-$3').replace(/^(\d{4}-\d{2}-\d{2})[ T](\d{1,2}:)/, '$1T$2').replace(/T(\d):/, 'T0$1:');
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) t += 'T12:00:00';
  if (!/(z|[+-]\d{2}:?\d{2})$/i.test(t)) t += NPT;
  return okTime(Date.parse(t));
}

// ── Photos (EXIF: JPEG, HEIC, DNG, TIFF) ──
function readTiff(v, base) {
  const le = v.getUint16(base) === 0x4949;
  if (!le && v.getUint16(base) !== 0x4d4d) return null;
  const u16 = (o) => v.getUint16(o, le), u32 = (o) => v.getUint32(o, le);
  if (u16(base + 2) !== 42) return null;
  const size = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 };
  const ifd = (off) => {
    const m = new Map(), n = u16(off);
    for (let i = 0; i < Math.min(n, 200); i++) {
      const e = off + 2 + i * 12, type = u16(e + 2), count = u32(e + 4);
      const at = (size[type] || 1) * count > 4 ? base + u32(e + 8) : e + 8;
      m.set(u16(e), { type, count, at });
    }
    return m;
  };
  const text = (e) => { if (!e) return ''; let s = ''; for (let i = 0; i < Math.min(e.count, 100); i++) { const c = v.getUint8(e.at + i); if (!c) break; s += String.fromCharCode(c); } return s.trim(); };
  const rat = (o) => { const d = u32(o + 4); return d ? u32(o) / d : NaN; };
  const dms = (e) => (e ? rat(e.at) + rat(e.at + 8) / 60 + rat(e.at + 16) / 3600 : NaN);
  const val = (e) => (e ? (e.type === 3 ? u16(e.at) : u32(e.at)) : 0);
  const out = {};
  const i0 = ifd(base + u32(base + 4));
  out.make = text(i0.get(0x010f)); out.model = text(i0.get(0x0110)); out.orientation = val(i0.get(0x0112)) || 1;
  let date = text(i0.get(0x0132)), zone = '';
  try {
    if (i0.has(0x8769)) { const x = ifd(base + val(i0.get(0x8769))); date = text(x.get(0x9003)) || date; zone = text(x.get(0x9011)); }
  } catch { /* damaged block: keep what was read */ }
  out.takenAt = date ? parseTime(date + (/^[+-]\d\d:\d\d$/.test(zone) ? zone : '')) : null;
  try {
    if (i0.has(0x8825)) {
      const g = ifd(base + val(i0.get(0x8825)));
      const p = point(dms(g.get(2)) * (text(g.get(1)) === 'S' ? -1 : 1), dms(g.get(4)) * (text(g.get(3)) === 'W' ? -1 : 1));
      if (p) Object.assign(out, p);
    }
  } catch { /* no usable GPS block */ }
  return out;
}
export function readExif(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  try { if ([0x4949, 0x4d4d].includes(v.getUint16(0))) return readTiff(v, 0) || {}; } catch { return {}; }
  for (let i = 0; i < bytes.length - 14; i++) { // "Exif\0\0" then the TIFF block (JPEG APP1 and HEIC)
    if (bytes[i] === 0x45 && bytes[i + 1] === 0x78 && bytes[i + 2] === 0x69 && bytes[i + 3] === 0x66 && !bytes[i + 4] && !bytes[i + 5]) {
      try { const r = readTiff(v, i + 6); if (r) return r; } catch { /* keep looking */ }
    }
  }
  return {};
}

// ── Video (MP4/MOV) ──
export function readVideo(head, tail) {
  const out = {};
  for (const bytes of [tail, head]) {
    if (!bytes?.length) continue;
    const s = dec.decode(bytes);
    const g = s.match(/([+-]\d{2}\.\d{2,})([+-]\d{3}\.\d{2,})(?:[+-]\d+(?:\.\d+)?)?(?:CRS[\w]+)?\//);
    if (g) Object.assign(out, point(Number(g[1]), Number(g[2])) || {});
    const i = s.indexOf('mvhd');
    if (i >= 0 && i + 16 < bytes.length) {
      const v = new DataView(bytes.buffer, bytes.byteOffset + i + 4);
      const secs = v.getUint8(0) === 1 ? Number(v.getBigUint64(4)) : v.getUint32(4);
      const t = okTime((secs - 2082844800) * 1000);
      if (t) out.takenAt = t;
    }
    const make = s.match(/com\.apple\.quicktime\.make|\bApple\b|\bDJI\b|\bSamsung\b|\bGoPro\b/);
    if (make) out.make ||= /apple/i.test(make[0]) ? 'Apple' : make[0];
  }
  return out;
}

// ── DJI flight log (.srt next to the video) ──
export function readSrt(text) {
  const pts = [...text.matchAll(/latitude\s*:\s*(-?\d+\.\d+).{0,40}?long?t?itude\s*:\s*(-?\d+\.\d+)/gis)].map((m) => point(+m[1], +m[2])).filter(Boolean);
  if (!pts.length) for (const m of text.matchAll(/GPS\s*\(\s*(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)/gi)) { const p = point(+m[2], +m[1]); if (p) pts.push(p); }
  const d = text.match(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/);
  return { ...(pts[Math.floor(pts.length / 2)] || {}), takenAt: d ? parseTime(d[0]) : null, make: 'DJI' };
}

// ── LiDAR (.las/.laz header) ──
export function utmToLatLng(e, n, zone) {
  const a = 6378137, f = 1 / 298.257223563, k0 = 0.9996, e2 = f * (2 - f), ep = e2 / (1 - e2);
  const m = n / k0, mu = m / (a * (1 - e2 / 4 - (3 * e2 ** 2) / 64 - (5 * e2 ** 3) / 256));
  const e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2));
  const p = mu + ((3 * e1) / 2 - (27 * e1 ** 3) / 32) * Math.sin(2 * mu) + ((21 * e1 ** 2) / 16 - (55 * e1 ** 4) / 32) * Math.sin(4 * mu) + ((151 * e1 ** 3) / 96) * Math.sin(6 * mu);
  const s = Math.sin(p), c = Math.cos(p), t = Math.tan(p) ** 2, C = ep * c * c;
  const N = a / Math.sqrt(1 - e2 * s * s), R = (a * (1 - e2)) / (1 - e2 * s * s) ** 1.5, D = (e - 500000) / (N * k0);
  const lat = p - ((N * Math.tan(p)) / R) * (D ** 2 / 2 - ((5 + 3 * t + 10 * C - 4 * C * C - 9 * ep) * D ** 4) / 24);
  const lng = (D - ((1 + 2 * t + C) * D ** 3) / 6 + ((5 - 2 * C + 28 * t - 3 * C * C + 8 * ep + 24 * t * t) * D ** 5) / 120) / c;
  return { lat: (lat * 180) / Math.PI, lng: (lng * 180) / Math.PI + zone * 6 - 183 };
}
export function readLas(bytes) {
  if (dec.decode(bytes.subarray(0, 4)) !== 'LASF' || bytes.length < 227) return {};
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), f = (o) => v.getFloat64(o, true);
  const out = { points: v.getUint32(107, true) || (bytes.length >= 255 ? Number(v.getBigUint64(247, true)) : 0) };
  const day = v.getUint16(90, true), year = v.getUint16(92, true);
  if (year > 2002 && day) out.takenAt = okTime(Date.UTC(year, 0, day, 6));
  const x = (f(179) + f(187)) / 2, y = (f(195) + f(203)) / 2;
  let epsg = 0, o = v.getUint16(94, true);
  for (let i = 0, n = Math.min(v.getUint32(100, true), 50); i < n && o + 54 <= bytes.length; i++) {
    const id = v.getUint16(o + 18, true), len = v.getUint16(o + 20, true);
    if (id === 34735) for (let k = o + 62; k + 8 <= o + 54 + len && k + 8 <= bytes.length; k += 8) if ([3072, 2048].includes(v.getUint16(k, true)) && !epsg) epsg = v.getUint16(k + 6, true);
    if (id === 2112) { const m = dec.decode(bytes.subarray(o + 54, o + 54 + len)).match(/UTM zone (\d+)N/i); if (m) epsg ||= 32600 + Number(m[1]); }
    o += 54 + len;
  }
  const p = epsg > 32600 && epsg <= 32660 ? utmToLatLng(x, y, epsg - 32600) : (Math.abs(x) <= 180 && Math.abs(y) <= 90 && x > 79 && x < 90) ? { lat: y, lng: x } : null;
  return { ...out, ...(p && point(p.lat, p.lng) ? p : {}) };
}

// ── Sensor tables (.csv, .json) ──
const T_COL = /^(time|date|timestamp|datetime|recorded|at)\b|time|date/i;
const LAT = /^lat(itude)?$/i, LNG = /^(lng|lon|long|longitude)$/i;
function splitCsv(line, sep) {
  const out = []; let cur = '', q = false;
  for (const c of line) { if (c === '"') q = !q; else if (c === sep && !q) { out.push(cur.trim()); cur = ''; } else cur += c; }
  return [...out, cur.trim()];
}
/** → { rows: [{ at, metric, unit, value }], lat, lng } */
export function readTable(text, ext, limit = 5000) {
  let recs;
  if (ext === 'json') {
    let j; try { j = JSON.parse(text); } catch { return { rows: [], error: 'not valid JSON' }; }
    recs = Array.isArray(j) ? j : j.readings || j.data || [j];
    if (!Array.isArray(recs)) recs = [];
  } else {
    const lines = text.replace(/^\ufeff/, '').split(/\r?\n/).filter((l) => l.trim());
    if (lines.length < 2) return { rows: [] };
    const sep = [',', ';', '\t'].sort((a, b) => lines[0].split(b).length - lines[0].split(a).length)[0];
    const head = splitCsv(lines[0], sep);
    recs = lines.slice(1).map((l) => Object.fromEntries(splitCsv(l, sep).map((x, i) => [head[i] || `column ${i + 1}`, x])));
  }
  recs = recs.filter((r) => r && typeof r === 'object');
  const keys = Object.keys(recs[0] || {});
  const long = keys.includes('metric') && keys.includes('value');
  const tKey = keys.find((k) => /^(time|timestamp|datetime|at|date)$/i.test(k)) || keys.find((k) => T_COL.test(k));
  if (!tKey) return { rows: [], error: 'no time column' };
  let lat, lng; const rows = [];
  for (const r of recs) {
    const at = parseTime(r[tKey]);
    if (!at) continue;
    for (const k of keys) {
      const n = r[k] === '' || r[k] == null ? NaN : Number(r[k]);
      if (LAT.test(k)) { lat ??= n; continue; }
      if (LNG.test(k)) { lng ??= n; continue; }
      if (k === tKey || !Number.isFinite(n) || (long && k !== 'value')) continue;
      const m = long ? [null, String(r.metric), r.unit || ''] : k.match(/^(.*?)\s*[([]([^)\]]+)[)\]]\s*$/) || [null, k, ''];
      rows.push({ at, metric: m[1].replace(/_/g, ' ').trim().slice(0, 60), unit: String(m[2]).slice(0, 20), value: n });
    }
  }
  const step = Math.ceil(rows.length / limit);
  return { rows: step > 1 ? rows.filter((_, i) => i % step === 0) : rows, total: rows.length, ...(point(lat, lng) || {}) };
}

// ── What kind of source is this? ──
/** → { kind: image|video|lidar|table|track, source: phone|drone|lidar|cctv|sensor|null } (null = ask the person) */
export function classify(name, meta = {}) {
  const e = extOf(name);
  if (LIDAR.includes(e)) return { kind: 'lidar', source: 'lidar' };
  if (SENSOR.includes(e)) return { kind: 'table', source: 'sensor' };
  if (TRACK.includes(e)) return { kind: 'track', source: 'drone' };
  const kind = VIDEO.includes(e) ? 'video' : 'image';
  if (DRONE.test(`${meta.make || ''} ${meta.model || ''}`) || /^dji[_-]/i.test(name)) return { kind, source: 'drone' };
  if (CAMERA_NAME.test(name)) return { kind, source: meta.make ? 'phone' : null };
  if (kind === 'video' && !meta.make && meta.lat == null) return { kind, source: null };
  return { kind, source: 'phone' };
}

/** A copy of a JPEG without its hidden data (GPS, phone model, thumbnails), keeping only the rotation. */
export function cleanJpeg(bytes) {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const o = readExif(bytes.subarray(0, Math.min(bytes.length, 262144))).orientation || 1;
  const exif = new Uint8Array([0xff, 0xe1, 0, 34, 0x45, 0x78, 0x69, 0x66, 0, 0, 0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, o, 0, 0, 0, 0, 0, 0]);
  const parts = [bytes.subarray(0, 2), exif];
  let i = 2;
  while (i + 4 <= bytes.length && bytes[i] === 0xff) {
    const m = bytes[i + 1];
    if (m === 0xff) { i++; continue; }
    if (m === 0xda) break; // picture data starts
    const len = 2 + bytes[i + 2] * 256 + bytes[i + 3];
    if (!((m >= 0xe1 && m <= 0xef && m !== 0xe2 && m !== 0xee) || m === 0xfe)) parts.push(bytes.subarray(i, i + len));
    i += len;
  }
  // Stop at this picture's end marker: some phones append a second image or a video after it.
  let end = bytes.length;
  for (let k = i; k < bytes.length - 1; k++) if (bytes[k] === 0xff && bytes[k + 1] === 0xd9) { end = k + 2; break; }
  parts.push(bytes.subarray(i, end));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0; for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
