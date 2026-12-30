import test from 'node:test';
import assert from 'node:assert/strict';
const M = await import('../src/meta.js'), L = await import('../src/label.js');
import { photo } from './helpers.mjs';
const near = (a, b, e = 1e-4) => assert.ok(Math.abs(a - b) < e, `${a} ≠ ${b}`);

test('photo: place, Nepal time, camera', () => {
  const x = M.readExif(photo({ lat: 27.92, lng: 85.15, date: '2026:12:20 14:30:00', orientation: 6 }));
  near(x.lat, 27.92); near(x.lng, 85.15); assert.equal(x.make, 'Apple'); assert.equal(x.orientation, 6);
  assert.equal(new Date(x.takenAt).toISOString(), '2026-12-20T08:45:00.000Z');
});
test('published photos lose GPS and camera but keep rotation', () => {
  const c = M.cleanJpeg(new Uint8Array(photo({ lat: 27.92, lng: 85.15, orientation: 6, pad: 500 }))), x = M.readExif(c);
  assert.equal(x.lat, undefined); assert.equal(x.make, ''); assert.equal(x.orientation, 6);
  assert.equal(Buffer.from(c).includes('Apple'), false); assert.equal(c.at(-1), 0xd9);
  assert.equal(M.cleanJpeg(new Uint8Array([1, 2, 3])), null);
});
test('damaged photos do not break anything', () => { const p = photo({ lat: 27, lng: 85, date: '2026:01:01 00:00:00' }); for (let i = 0; i < 300; i++) { const q = Buffer.from(p); q[(i * 37) % q.length] = (i * 91) & 255; M.readExif(q); M.cleanJpeg(new Uint8Array(q.subarray(0, 20 + i))); } });
test('DJI flight log, both styles', () => {
  const a = M.readSrt('1\n00:00\n2026-12-01 09:10:11.000\n[iso: 100] [latitude: 27.700100] [longitude: 85.300200] [rel_alt: 30.0]'); near(a.lat, 27.7001); near(a.lng, 85.3002); assert.ok(a.takenAt);
  const b = M.readSrt('GPS(85.3002,27.7001,19) BAROMETER:30'); near(b.lat, 27.7001);
});
test('UTM zone 45N to latitude and longitude', () => { const p = M.utmToLatLng(332705.18, 3065961.23, 45); near(p.lat, 27.7078, 2e-3); near(p.lng, 85.303, 2e-3); });
test('sensor tables: units, long form, unusable', () => {
  const t = M.readTable('time,water_level (m),lat,lng\n2026-12-01 06:00,2.1,27.9,85.1\n2026-12-01 07:00,2.4,27.9,85.1\n,9,27.9,85.1', 'csv');
  assert.deepEqual(t.rows.map((r) => [r.metric, r.unit, r.value]), [['water level', 'm', 2.1], ['water level', 'm', 2.4]]); near(t.lat, 27.9);
  assert.equal(M.readTable('[{"at":1764550800,"metric":"rain","value":3,"unit":"mm"}]', 'json').rows[0].metric, 'rain');
  assert.equal(M.readTable('a,b\n1,2', 'csv').error, 'no time column'); assert.equal(M.readTable('{oops', 'json').rows.length, 0);
});
test('source is recognised, or asked', () => {
  assert.equal(M.classify('DJI_0001.MP4').source, 'drone'); assert.equal(M.classify('x.jpg', { make: 'DJI' }).source, 'drone'); assert.equal(M.classify('IMG_1.HEIC').source, 'phone');
  assert.equal(M.classify('ch01_2026.mp4').source, null); assert.equal(M.classify('VID.mp4', { lat: 27, lng: 85 }).source, 'phone'); assert.equal(M.classify('a.laz').source, 'lidar'); assert.equal(M.classify('a.csv').source, 'sensor');
});
test('every one of the 753 local governments can be named, cities are right, borders ask', () => {
  for (const [n, a, b] of [['Kathmandu', 27.7045, 85.3075], ['Pokhara', 28.2096, 83.9856], ['Damak', 26.6586, 87.7026], ['Bidur', 27.92, 85.15]]) assert.equal(L.localGov(a, b).unit.name, n);
  assert.equal(L.localGov(28.61, 77.2).unit, null);
  const f = (lat, lng) => ({ id: '1', name: 'a', kind: 'image', source: 'phone', lat, lng, taken_at: 1.76e12 });
  assert.deepEqual(L.label({ files: [f(27.7045, 85.3075)] }).issues, []);
  assert.deepEqual(L.label({ files: [f(28.61, 77.2)] }).issues.map((i) => i.id), ['outside']);
  assert.deepEqual(L.label({ files: [{ ...f(null, null), lat: null, source: null, taken_at: null }] }).issues.map((i) => i.id), ['source', 'location', 'date']);
  const s = L.label({ files: [f(27.7045, 85.3075), f(27.7046, 85.3075), { ...f(27.8, 85.4), id: '3' }] }); assert.equal(s.issues[0].id, 'spread');
  assert.deepEqual(L.label({ files: [f(27.7045, 85.3075), f(27.7046, 85.3075), { ...f(27.8, 85.4), id: '3' }], answers: { spread: 'trim' } }).exclude, ['3']);
  assert.equal(L.label({ files: [f(27.7045, 85.3075)], given: { lat: 27.72, lng: 85.32 } }).issues[0].id, 'conflict');
});
test('a sensor table does not shift the date of a video', () => {
  const f = { name: 'a', source: 'phone', lat: 27.7045, lng: 85.3075, status: 'ok' };
  assert.equal(L.label({ files: [{ ...f, id: '1', kind: 'video', taken_at: 100 }, { ...f, id: '2', kind: 'table', source: 'sensor', taken_at: 900 }] }).takenAt, 100);
});
test('what each drop becomes', () => {
  const f = (kind, source, n = 1) => Array.from({ length: n }, () => ({ kind, source, status: 'ok' }));
  assert.deepEqual(L.recipes([...f('video', 'phone'), ...f('lidar', 'lidar'), ...f('video', 'cctv'), ...f('table', 'sensor')]), ['splat', 'pointcloud', 'frames']);
  assert.deepEqual(L.recipes(f('image', 'phone', 29)), []); assert.deepEqual(L.recipes(f('image', 'drone', 30)), ['splat']);
});

test('links: only public https addresses are fetched, and Drive sharing links become the file', async () => {
  const { direct, allowedUrl } = await import('../src/fetchin.js');
  for (const u of ['http://example.org/a.jpg', 'https://127.0.0.1/a.jpg', 'https://10.0.0.1/a.jpg', 'https://[::1]/a.jpg', 'https://localhost/a.jpg', 'https://db.internal/a.jpg', 'https://a:b@example.org/a.jpg', 'https://example.org:8443/a.jpg', 'https://action.carbonupdates.com/x.jpg', 'https://2130706433/a.jpg', 'https://0x7f.1/a.jpg', 'file:///etc/passwd']) assert.throws(() => allowedUrl(direct(u)), undefined, u);
  assert.equal(allowedUrl(direct('https://example.org/a.jpg')).href, 'https://example.org/a.jpg');
  for (const u of ['https://drive.google.com/file/d/1AbCdEfGhIjKlMn/view?usp=sharing', 'https://drive.google.com/open?id=1AbCdEfGhIjKlMn', 'https://drive.google.com/uc?export=download&id=1AbCdEfGhIjKlMn']) { const d = allowedUrl(direct(u)); assert.equal(d.hostname, 'drive.usercontent.google.com'); assert.equal(d.searchParams.get('id'), '1AbCdEfGhIjKlMn'); }
  assert.throws(() => direct('https://drive.google.com/drive/folders/1AbCdEfGhIjKlMn'), /folder/);
});
