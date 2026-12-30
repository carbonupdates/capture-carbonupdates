import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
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
const V = { 'x-via-id': 'link-1' };
const later = () => new Promise((r) => setTimeout(r, 2300));
test('another platform sends a file, the missing details are filled in here, and only published work goes out', async () => {
  assert.equal((await http('POST', '/api/intake', { h: V, body: { consent: true } })).s, 404, 'not reachable from the web');
  const go = (m, p, x = {}) => http(m, `/desk/intake${p}`, { ...x, h: { ...V, ...x.h } });
  assert.equal((await go('POST', '', { body: { title: 'x' } })).s, 400, 'needs consent'); for (const bad of [{ what: 'castle' }, { source: 'x' }, { position: { lat: 'a' } }, { takenAt: '2999-01-01' }, { contact: '!' }]) assert.equal((await go('POST', '', { body: { consent: true, ...bad } })).s, 400, JSON.stringify(bad));
  const body = { via: 'WhatsApp', ref: 'm1', consent: true, title: 'From WhatsApp', what: 'tree', contact: '9811111111' };
  const c = (await go('POST', '', { body })).j; assert.match(c.questionsUrl, new RegExp(`/c/${c.id}#[0-9a-f]{48}$`));
  const again = (await go('POST', '', { body })).j; assert.equal(again.id, c.id); assert.equal(again.existing, true); assert.equal(again.questionsUrl, undefined, 'the private link is given once');
  const bare = photo({}), up = (id, name, data, size = data.length) => go('PUT', `/${id}/file?name=${name}`, { raw: data, h: { 'x-size': String(size) } });
  assert.equal((await go('POST', `/${c.id}/send`)).s, 400, 'no files yet'); assert.equal((await up(c.id, 'a.exe', bare)).s, 400); assert.equal((await up(c.id, 'a.jpg', bare, bare.length + 9)).s, 400, 'cut short');
  assert.equal((await up(c.id, 'a.jpg', bare)).s, 201); assert.equal((await http('GET', `/desk/intake/${c.id}`, { h: { 'x-via-id': 'link-2' } })).s, 404, 'another connection cannot see it');
  const s = (await go('POST', `/${c.id}/send`)).j; assert.equal(s.status, 'needs_info'); assert.ok(s.questions.includes('location') && s.questions.includes('date')); assert.equal((await go('POST', `/${c.id}/send`)).s, 409);
  const seen = (await http('GET', '/desk/queue', { h: R })).j.captures.find((x) => x.id === c.id); assert.equal(seen.via, 'WhatsApp');
  const known = { location: { lat: 27.95, lng: 85.15 }, date: '2026-12-02', source: 'phone' }; let v = seen;
  while (v.status === 'needs_info') { const k = v.issues[0].id, r = await decide(c.id, 'answer', { question: k, value: known[k] }); assert.equal(r.s, 200, k); v = r.j; }
  assert.equal(v.status, 'in_review'); assert.equal((await http('GET', `/desk/captures/${c.id}`, { h: R })).j.events.find((e) => e.action === 'answered location').actor, 'ram@example.org');
  const out = async (q = '') => (await http('GET', `/desk/out${q}`)).j.uploads; await later(); assert.equal((await out()).some((u) => u.id === c.id), false, 'not before approval');
  await decide(c.id, 'approve', { privatePlace: true }); await later();
  const o = (await out()).find((u) => u.id === c.id); assert.equal(o.state, 'published'); assert.equal(o.type, 'tree'); assert.equal(o.approximate, true); assert.equal(JSON.stringify(o).includes('9811111111'), false); assert.equal(o.via, undefined);
  assert.equal((await go('GET', `/${c.id}`)).j.page.endsWith(`/place/${o.placeId}`), true);
  assert.equal((await out(`?t=${o.updatedAt}&id=${o.id}`)).some((u) => u.id === c.id), false, 'carries on after the last one');
  const mine = async (h = V, q = '') => (await http('GET', `/desk/intake/changes${q}`, { h })).j.sent, told = (await mine()).find((x) => x.id === c.id); assert.equal(told.status, 'published'); assert.equal(told.ref, 'm1'); assert.equal((await mine({ 'x-via-id': 'link-2' })).length, 0, 'only their own'); assert.equal((await mine(V, `?t=${told.updatedAt}&id=${told.id}`)).some((x) => x.id === c.id), false);
  await decide(c.id, 'unpublish'); await later(); assert.deepEqual(Object.keys((await out(`?t=${o.updatedAt}&id=${o.id}`)).find((u) => u.id === c.id)).sort(), ['id', 'state', 'updatedAt']);
});
test('a file is fetched from a link, and what the platform says fills only the gaps', async () => {
  const data = photo({ date: '2026:12:03 10:00:00' }), host = createServer((q, r) => { if (q.url === '/hop') return r.writeHead(302, { location: '/a' }).end(); if (q.url === '/out') return r.writeHead(302, { location: 'http://10.0.0.1/x.jpg' }).end(); if (q.url === '/page') return r.writeHead(200, { 'content-type': 'text/html' }).end('<p>Sign in'); if (q.url === '/gone') return r.writeHead(404).end(); r.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': data.length, 'content-disposition': 'attachment; filename="tree one.jpg"' }).end(data); });
  await new Promise((r) => host.listen(8796, '127.0.0.1', r)); const U = 'http://127.0.0.1:8796';
  try {
    const go = (m, p, x = {}) => http(m, `/desk/intake${p}`, { ...x, h: V }), c = (await go('POST', '', { body: { via: 'Drive', consent: true, position: { lat: 27.96, lng: 85.15 }, takenAt: '2020-01-01', source: 'phone' } })).j;
    for (const [p, why] of [['/page', /web page/], ['/gone', /404/], ['/out', /https/]]) { const r = await go('POST', `/${c.id}/link`, { body: { url: U + p } }); assert.equal(r.s, 400, p); assert.match(r.j.error, why); }
    const f = await go('POST', `/${c.id}/link`, { body: { url: `${U}/hop` } }); assert.equal(f.s, 201); assert.equal(f.j.name, 'tree one.jpg'); assert.equal((await go('POST', `/${c.id}/link`, { body: { url: `${U}/a` } })).j.id, f.j.id, 'the same file twice is kept once');
    const s = (await go('POST', `/${c.id}/send`)).j; assert.equal(s.status, 'in_review'); const d = (await http('GET', `/desk/captures/${c.id}`, { h: R })).j; assert.equal(d.files.length, 1); assert.equal(new Date(d.takenAt).getUTCFullYear(), 2026, 'the date in the file wins'); assert.equal(d.lat, 27.96);
  } finally { host.close(); }
});
test('another platform sends a large file in pieces', async () => {
  const go = (m, p, x = {}) => http(m, `/desk/intake${p}`, { ...x, h: { ...V, ...x.h } }), c = (await go('POST', '', { body: { via: 'P', consent: true } })).j;
  const data = photo({ lat: 27.97, lng: 85.15, date: '2026:12:04 10:00:00', pad: 11 * 1024 * 1024 }), f = (await go('POST', `/${c.id}/big`, { body: { name: 'big.jpg', size: data.length } })).j; assert.equal(f.parts, 2);
  for (const b of [{ name: 'a.exe', size: 5 }, { name: 'a.mp4' }]) assert.equal((await go('POST', `/${c.id}/big`, { body: b })).s, 400); assert.equal((await go('POST', `/${c.id}/big`, { body: { name: 'a.mp4', size: 5 * 1024 ** 3 } })).s, 413);
  const piece = (n) => { const d = data.subarray((n - 1) * f.partSize, n * f.partSize); return go('PUT', `/${c.id}/big/${f.fileId}/part?n=${n}`, { raw: d, h: { 'x-size': String(d.length) } }); };
  const parts = [(await piece(1)).j]; assert.equal((await go('POST', `/${c.id}/send`)).s, 409, 'not while a piece is missing'); assert.equal((await go('PUT', `/${c.id}/big/${f.fileId}/part?n=9`, { raw: Buffer.alloc(4), h: { 'x-size': '4' } })).s, 400);
  parts.push((await piece(2)).j); const d = await go('POST', `/${c.id}/big/${f.fileId}/done`, { body: { parts } }); assert.equal(d.s, 200); assert.equal(d.j.hasPlace, true); assert.equal((await go('POST', `/${c.id}/send`)).j.status, 'in_review');
});
test('other sites may show what is published, and nothing else', async () => {
  const O = { origin: 'https://treesphere.example' }, p = (await http('GET', '/api/places', { h: O })); assert.equal(p.r.headers.get('access-control-allow-origin'), '*');
  const v = (await http('GET', `/api/places/${p.j.places[0].id}`, { h: O })); assert.equal(v.r.headers.get('access-control-allow-origin'), '*');
  const pre = await http('OPTIONS', '/media/model/00000000-0000-0000-0000-000000000000', { h: { ...O, 'access-control-request-method': 'GET', 'access-control-request-headers': 'range' } }); assert.equal(pre.s, 204); assert.equal(pre.r.headers.get('access-control-allow-headers'), 'range');
  const c = await start(), own = await http('GET', `/api/captures/${c.id}`, { h: { ...c.h, ...O } }); assert.equal(own.s, 200); assert.equal(own.r.headers.get('access-control-allow-origin'), null);
  for (const x of ['/api/captures', '/api/jobs/claim', '/api/devices']) assert.equal((await http('OPTIONS', x, { h: O })).r.headers.get('access-control-allow-origin'), null, x);
});
test('abuse: wrong types, oversized pieces, too many starts', async () => {
  const c = await start(); assert.equal((await put(c, 'virus.exe', Buffer.from('x'))).s, 400); assert.equal((await http('POST', `/api/captures/${c.id}/files`, { h: c.h, body: { name: 'a.mp4', size: 9e12 } })).s, 413);
  const f = (await http('POST', `/api/captures/${c.id}/files`, { h: c.h, body: { name: 'a.jpg', size: 100 } })).j; assert.equal((await http('PUT', `/api/captures/${c.id}/files/${f.id}/part?n=2`, { h: c.h, raw: Buffer.alloc(10) })).s, 400);
  const p = (await http('PUT', `/api/captures/${c.id}/files/${f.id}/part?n=1`, { h: c.h, raw: Buffer.alloc(5000) })).j; assert.equal((await http('POST', `/api/captures/${c.id}/files/${f.id}/complete`, { h: c.h, body: { parts: [p] } })).s, 400, 'size must match');
  let s; for (let i = 0; i < 32; i++) s = (await http('POST', '/api/captures')).s; assert.equal(s, 429);
  for (const x of ['/', '/connect', '/place/00000000-0000-0000-0000-000000000000', '/js/app.js']) assert.equal((await fetch(S.base + x)).status, 200, x);
});
