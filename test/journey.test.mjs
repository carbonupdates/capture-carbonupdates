import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { photo, server } from './helpers.mjs';
let S;
before(async () => { S = await server(8791); }); after(() => S?.stop());
const http = async (m, p, { body, raw, h = {} } = {}) => { const r = await fetch(S.base + p, { method: m, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...h }, body: raw ?? (body ? JSON.stringify(body) : undefined) }); const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; } return { s: r.status, j, r }; };
const R = { 'x-reviewer': 'ram@example.org' }, P = { authorization: 'Bearer pk' };
const start = async () => { const c = (await http('POST', '/api/captures')).j; c.h = { 'x-capture-token': c.token }; return c; };
async function put(c, name, data) {
  const f = await http('POST', `/api/captures/${c.id}/files`, { h: c.h, body: { name, size: data.length } }); if (f.s !== 201) return f;
  const parts = []; for (let n = 1, a = 0; a < data.length; n++, a += f.j.partSize) parts.push((await http('PUT', `/api/captures/${c.id}/files/${f.j.id}/part?n=${n}`, { h: c.h, raw: data.subarray(a, a + f.j.partSize) })).j);
  return http('POST', `/api/captures/${c.id}/files/${f.j.id}/complete`, { h: c.h, body: { parts } });
}
const send = (c, x = {}) => http('POST', `/api/captures/${c.id}/submit`, { h: c.h, body: { contact: '9800000000', consent: true, ...x } });
const decide = (id, action, x = {}) => http('POST', `/desk/captures/${id}`, { h: R, body: { action, ...x } });
const now = Date.now();

test('photo with GPS: no questions, one check, on the map without its GPS; second date joins the same place', async () => {
  const c = await start(); const up = await put(c, 'IMG_1.jpg', photo({ lat: 27.92, lng: 85.15, date: '2026:12:01 10:00:00', pad: 11 * 1024 * 1024 })); // two pieces
  assert.equal(up.s, 200); assert.equal(up.j.source, 'phone');
  assert.equal((await send(c, { consent: false })).s, 400); assert.equal((await send(c, { contact: 'x' })).s, 400);
  const v = (await send(c, { title: 'Chautari' })).j; assert.equal(v.status, 'in_review'); assert.equal(v.localGov.name, 'Bidur');
  assert.equal((await http('GET', '/api/places')).j.places.length, 0);
  assert.equal((await http('GET', `/media/file/${v.files[0].id}`)).s, 404, 'private before approval');
  for (const h of [{}, { authorization: 'Bearer rk' }, { 'x-reviewer': 'ram@example.org' }]) assert.equal((await http('GET', '/api/review/queue', { h })).s, 404, 'no way in from the web'); assert.equal((await decide(c.id, 'reject')).s, 400);
  assert.equal((await decide(c.id, 'approve')).j.status, 'published'); assert.equal((await decide(c.id, 'approve')).s, 409);
  const pl = (await http('GET', '/api/places')).j.places; assert.equal(pl.length, 1); assert.equal(pl[0].name, 'Chautari');
  const pic = await fetch(`${S.base}/media/file/${v.files[0].id}`), bytes = Buffer.from(await pic.arrayBuffer()); assert.equal(pic.status, 200); assert.equal(bytes.includes('Apple'), false);

  const d = await start(); await put(d, 'IMG_2.jpg', photo({ lat: 27.92005, lng: 85.15, date: '2026:12:20 10:00:00' }));
  const q = (await send(d)).j; assert.equal(q.status, 'needs_info'); assert.equal(q.issues[0].id, 'place'); assert.equal(q.issues[0].options[0].name, 'Chautari');
  const a = await http('POST', `/api/captures/${d.id}/answer`, { h: d.h, body: { id: 'place', value: pl[0].id } }); assert.equal(a.j.status, 'in_review');
  await decide(d.id, 'approve');
  const both = (await http('GET', `/api/places/${pl[0].id}`)).j; assert.equal(both.captures.length, 2); assert.ok(both.captures[0].takenAt < both.captures[1].takenAt);
  const g = (await http('GET', '/api/feed.geojson')).j; assert.equal(g.features[0].properties.captures, 2); assert.equal(JSON.stringify([g, both]).includes('9800000000'), false);

  assert.equal((await http('DELETE', `/api/captures/${d.id}`, { h: d.h })).s, 200);
  assert.equal((await http('GET', `/api/places/${pl[0].id}`)).j.captures.length, 1);
  assert.equal((await http('DELETE', `/api/captures/${c.id}`, { h: { 'x-capture-token': 'wrong' } })).s, 404);
});
test('reviewing: only through the private door, under the signed-in name, and a file only with its own capture', async () => {
  assert.deepEqual((await http('GET', '/desk/ping')).j, { ok: true });
  const c = await start(); await put(c, 'IMG_9.jpg', photo({ lat: 27.95, lng: 85.2, date: '2026:12:05 10:00:00' })); const v = (await send(c, { title: 'Pipal' })).j; assert.ok(v.files, JSON.stringify(v));
  const w = await start(); await put(w, 'IMG_7.jpg', photo({ lat: 27.97, lng: 85.22, date: '2026:12:05 10:00:00' })); assert.equal((await send(w, { what: 'castle' })).s, 400); await send(w, { title: 'Sent as a tree', what: 'tree' }); assert.equal((await http('GET', `/desk/captures/${w.id}/brief`)).j.what, 'tree');
  const d = await start(); await put(d, 'IMG_8.jpg', photo({ lat: 27.96, lng: 85.21, date: '2026:12:05 10:00:00' })); await send(d, { title: 'Other' });
  assert.equal((await http('GET', `/desk/captures/${c.id}/file/${v.files[0].id}`)).s, 200); assert.equal((await http('GET', `/desk/captures/${d.id}/file/${v.files[0].id}`)).s, 404);
  const part = await fetch(`${S.base}/desk/captures/${c.id}/file/${v.files[0].id}`, { headers: { range: 'bytes=0-9' } }); assert.equal(part.status, 206); assert.equal((await part.arrayBuffer()).byteLength, 10);
  assert.equal((await http('POST', `/desk/captures/${c.id}`, { body: { action: 'reject', note: 'x' } })).s, 400, 'no name, no decision');
  assert.equal((await decide(c.id, 'sort', { what: 'castle' })).s, 400); assert.equal((await decide(c.id, 'sort', { what: 'tree' })).j.what, 'tree');
  assert.equal((await decide(c.id, 'approve', { reviewer: 'Somebody else' })).j.what, 'tree'); await decide(d.id, 'approve');
  const ev = (await http('GET', `/desk/captures/${c.id}`)).j.events.find((e) => e.action === 'approve'); assert.equal(ev.actor, 'ram@example.org', 'the signed-in person, whatever the request says');
  const g = (await http('GET', '/api/feed.geojson')).j.features, type = (t) => g.find((f) => f.properties.title === t).properties.type; assert.equal(type('Pipal'), 'tree'); assert.equal(type('Other'), 'place');
  assert.equal(JSON.stringify(g).includes('ram@example.org'), false);
});

test('video that says nothing: asked for device, place and date; then processing', async () => {
  const c = await start(); await put(c, 'clip.mp4', Buffer.alloc(5000, 1));
  let v = (await send(c)).j; assert.deepEqual(v.issues.map((i) => i.id), ['source', 'location', 'date']);
  const ans = async (id, value) => (await http('POST', `/api/captures/${c.id}/answer`, { h: c.h, body: { id, value } }));
  assert.equal((await ans('source', 'spoon')).s, 400); assert.equal((await ans('date', '2090-01-01')).s, 400);
  await ans('source', 'phone'); await ans('location', { lat: 27.7045, lng: 85.3075 }); v = (await ans('date', '2026-12-10')).j;
  assert.equal(v.status, 'in_review'); assert.equal(v.localGov.name, 'Kathmandu'); assert.deepEqual(v.makes, ['splat']);
  assert.equal((await decide(c.id, 'approve', { privatePlace: true })).j.status, 'queued');
  assert.equal((await http('POST', '/api/jobs/claim', { body: { recipes: ['splat'] } })).s, 401);
  assert.equal((await http('POST', '/api/jobs/claim', { h: P, body: { recipes: ['pointcloud'] } })).j.job, null);
  const job = (await http('POST', '/api/jobs/claim', { h: P, body: { recipes: ['splat'] } })).j.job; assert.equal(job.files.length, 1);
  assert.equal((await http('POST', '/api/jobs/claim', { h: P, body: { recipes: ['splat'] } })).j.job, null, 'given out once');
  assert.equal((await http('POST', `/api/jobs/${job.id}/done`, { h: P, body: {} })).s, 400);
  await http('POST', `/api/jobs/${job.id}/output`, { h: P, body: { ext: 'ply' } }); const part = (await http('PUT', `/api/jobs/${job.id}/part?n=1`, { h: P, raw: Buffer.from('ply model') })).j;
  assert.equal((await http('POST', `/api/jobs/${job.id}/done`, { h: P, body: { parts: [part], stats: { up: '-y' } } })).s, 200);
  assert.equal((await http('GET', `/api/captures/${c.id}`, { h: c.h })).j.status, 'final_check'); assert.equal((await http('GET', `/media/model/${job.id}`)).s, 404);
  assert.equal((await decide(c.id, 'publish')).j.status, 'published');
  const m = await fetch(`${S.base}/media/model/${job.id}`, { headers: { range: 'bytes=0-2' } }); assert.equal(m.status, 206); assert.equal(await m.text(), 'ply');
  const p = (await http('GET', '/api/places')).j.places.find((x) => x.approximate); assert.equal(p.lat, 27.705); assert.equal(p.lng, 85.308);
  await decide(c.id, 'unpublish'); assert.equal((await http('GET', `/media/model/${job.id}`)).s, 404);
});
test('footage that cannot be used: the sender is told why; technical failures are retried', async () => {
  const c = await start(); await put(c, 'DJI_0001.MP4', Buffer.alloc(100, 1)); await send(c, { position: { lat: 27.7045, lng: 85.3075, live: true } }); await decide(c.id, 'approve');
  const claim = async () => (await http('POST', '/api/jobs/claim', { h: P, body: { recipes: ['splat'] } })).j.job;
  let j = await claim(); await http('POST', `/api/jobs/${j.id}/fail`, { h: P, body: { error: 'technical' } }); j = await claim(); assert.equal(j.attempt, 2);
  await http('POST', `/api/jobs/${j.id}/fail`, { h: P, body: { error: 'Film one slow loop.', final: true } });
  const v = (await http('GET', `/api/captures/${c.id}`, { h: c.h })).j; assert.equal(v.status, 'failed'); assert.equal(v.note, 'Film one slow loop.'); assert.equal(await claim(), null);
});
test('sensor table and live sensor feed', async () => {
  const c = await start(); assert.equal((await put(c, 'bad.csv', Buffer.from('a,b\n1,2'))).s, 400);
  await put(c, 'level.csv', Buffer.from(`time,water level (m),lat,lng\n${new Date(now - 7200e3).toISOString()},2.1,27.92,85.16\n${new Date(now - 3600e3).toISOString()},2.6,27.92,85.16`));
  assert.equal((await send(c)).j.status, 'in_review'); await decide(c.id, 'approve');
  const d = (await http('POST', '/api/devices', { body: { kind: 'sensor', name: 'Gauge', owner: 'Bidur Municipality', contact: 'a@b.np', consent: true, position: { lat: 27.93, lng: 85.14 } } })).j; assert.equal(d.capture.status, 'in_review');
  const K = { authorization: `Bearer ${d.key}` };
  assert.equal((await http('POST', '/api/feed/readings', { h: { authorization: 'Bearer nope' }, body: { a: 1 } })).s, 401);
  assert.equal((await http('POST', '/api/feed/readings', { h: K, body: { 'water level (m)': 3.1 } })).j.saved, 1);
  assert.equal((await http('POST', '/api/feed/readings', { h: K, body: { 'water level (m)': 3.2 } })).s, 429); assert.equal((await http('POST', '/api/feed/frame', { h: K, raw: photo() })).s, 403);
  const pid = (await decide(d.id, 'approve')).j.placeId; const s = (await http('GET', `/api/places/${pid}`)).j.captures[0]; assert.equal(s.live, true); assert.equal(s.readings[0].points[0][1], 3.1); assert.deepEqual(s.sources, ['sensor']);
});
test('camera stills stay hidden until looked at', async () => {
  const d = (await http('POST', '/api/devices', { body: { kind: 'cctv', name: 'Bridge', owner: 'Ward 4', contact: 'a@b.np', consent: true, position: { lat: 27.94, lng: 85.14 } } })).j, K = { authorization: `Bearer ${d.key}` };
  assert.equal((await http('POST', '/api/feed/frame', { h: K, raw: photo({ lat: 1, lng: 1 }) })).s, 200);
  const pid = (await decide(d.id, 'approve')).j.placeId; assert.equal((await http('GET', `/api/places/${pid}`)).j.captures[0].pictures.length, 0);
  const f = (await http('GET', `/desk/captures/${d.id}`, { h: R })).j.files[0]; assert.equal(f.status, 'held');
  await decide(d.id, 'stills', { seen: [f.id], keep: [f.id] }); const p = (await http('GET', `/api/places/${pid}`)).j.captures[0].pictures; assert.equal(p.length, 1); assert.equal((await http('GET', p[0].url)).s, 200);
});
test('abuse: wrong types, oversized pieces, too many starts', async () => {
  const c = await start(); assert.equal((await put(c, 'virus.exe', Buffer.from('x'))).s, 400); assert.equal((await http('POST', `/api/captures/${c.id}/files`, { h: c.h, body: { name: 'a.mp4', size: 9e12 } })).s, 413);
  const f = (await http('POST', `/api/captures/${c.id}/files`, { h: c.h, body: { name: 'a.jpg', size: 100 } })).j; assert.equal((await http('PUT', `/api/captures/${c.id}/files/${f.id}/part?n=2`, { h: c.h, raw: Buffer.alloc(10) })).s, 400);
  const p = (await http('PUT', `/api/captures/${c.id}/files/${f.id}/part?n=1`, { h: c.h, raw: Buffer.alloc(5000) })).j; assert.equal((await http('POST', `/api/captures/${c.id}/files/${f.id}/complete`, { h: c.h, body: { parts: [p] } })).s, 400, 'size must match');
  let s; for (let i = 0; i < 32; i++) s = (await http('POST', '/api/captures')).s; assert.equal(s, 429);
  for (const x of ['/', '/connect', '/place/00000000-0000-0000-0000-000000000000', '/js/app.js']) assert.equal((await fetch(S.base + x)).status, 200, x);
});
