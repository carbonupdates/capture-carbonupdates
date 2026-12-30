import { WorkerEntrypoint } from 'cloudflare:workers';
import { ensureSchema, parse } from './db.js';
import * as M from './meta.js';
import { open, Refused } from './fetchin.js';
import { label, localGov, unitById, metres, recipes, MIN_PHOTOS } from './label.js';

const PART = 10 * 1024 * 1024;               // upload piece size (must stay equal for all but the last piece)
const MAX_FILE = 4 * 1024 ** 3, MAX_CAPTURE = 12 * 1024 ** 3, MAX_FILES = 1500;
const MAX_TABLE = 5 * 1024 * 1024, MAX_FRAME = 8 * 1024 * 1024, HEAD = 512 * 1024;
const PER_HOUR = 30;                         // new captures per connection per hour
const FRAME_GAP = 55e3, READING_GAP = 4e3;
const LEASE = 45 * 60e3, TRIES = 3;          // a helper that stops reporting loses its job after 45 min
const CONSENT = '2026-12-25';

const now = () => Date.now();
const uid = () => crypto.randomUUID();
const token = () => [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, '0')).join('');
const sha = async (s) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, '0')).join('');
const json = (d, status = 200, h = {}) => new Response(JSON.stringify(d), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...h } });
class Stop extends Error { constructor(msg, status = 400) { super(msg); this.status = status; } }
const stop = (msg, status) => { throw new Stop(msg, status); };
const str = (v, n) => String(v ?? '').replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim().slice(0, n);
const pos = (o) => (o && M.okLat(o.lat) && M.okLng(o.lng) ? { lat: o.lat, lng: o.lng } : null);
const bearer = (r) => (r.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
async function hasKey(request, secret) {
  const given = bearer(request);
  if (!secret || !given) return false;
  return (await sha(given)) === (await sha(secret)); // comparing digests leaks nothing useful about the key
}
const q = (env, sql, ...a) => env.DB.prepare(sql).bind(...a);
const one = (env, sql, ...a) => q(env, sql, ...a).first();
const all = async (env, sql, ...a) => (await q(env, sql, ...a).all()).results;
const run = (env, sql, ...a) => q(env, sql, ...a).run();
const log = (env, id, actor, action, detail = '') => run(env, 'INSERT INTO events (capture_id, actor, action, detail, at) VALUES (?,?,?,?,?)', id, actor, action, str(detail, 500), now());
async function body(request, max = 200000) {
  if (Number(request.headers.get('content-length') || 0) > max) stop('Too much data in one request.', 413);
  const t = await request.text();
  if (t.length > max) stop('Too much data in one request.', 413);
  try { return t ? JSON.parse(t) : {}; } catch { return stop('The request was not valid JSON.'); }
}

const ANYWHERE = { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'content-length, content-range, accept-ranges, etag' };
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url), path = url.pathname;
    try {
      if (path.startsWith('/api/') || path.startsWith('/media/')) {
        await ensureSchema(env);
        // Published places and their 3D may be shown inside other sites. Nothing else may be read by another site's page.
        const open = /^\/media\/(file|model)\/|^\/api\/places(\/|$)/.test(path);
        if (open && request.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...ANYWHERE, 'access-control-allow-methods': 'GET, HEAD', 'access-control-allow-headers': 'range', 'access-control-max-age': '86400' } });
        const res = secure(await api(request, env, ctx, url, path));
        if (open) for (const [k, v] of Object.entries(ANYWHERE)) res.headers.set(k, v);
        return res;
      }
      if (path === '/review') return Response.redirect(`${env.TAGS_URL}/#uploads`, 302); // checking moved to Tags
      const page = path === '/' ? '/index.html' : /^\/c\/[\w-]+$/.test(path) ? '/index.html' : /^\/place\/[\w-]+$/.test(path) ? '/place.html'
        : path === '/connect' ? '/connect.html' : path;
      const res = secure(await env.ASSETS.fetch(new Request(new URL(page, url), request)), page.endsWith('.html'));
      if (env.TEST_COPY) res.headers.set('x-robots-tag', 'noindex, nofollow');
      return res;
    } catch (e) {
      if (e instanceof Stop) return secure(json({ error: e.message }, e.status));
      console.error(path, e?.stack || e);
      return secure(json({ error: 'Something went wrong on our side. Try again.' }, 500));
    }
  },
  // Daily: remove captures that were started but never sent.
  async scheduled(_event, env) {
    await ensureSchema(env);
    for (const c of await all(env, `SELECT id FROM captures WHERE status = 'uploading' AND created_at < ? LIMIT 200`, now() - 2 * 86400e3)) {
      await wipe(env, c.id);
      await run(env, 'DELETE FROM captures WHERE id = ?', c.id);
    }
  },
};
// The door for reviewing. It has no web address: only a Worker in this account that is bound to it (tags.carbonupdates.com)
// can knock. Tags signs people in, decides who may see what, and says here who is deciding.
export class Review extends WorkerEntrypoint {
  async fetch(request) {
    const url = new URL(request.url);
    try {
      if (url.pathname === '/ping') return json({ ok: true });
      await ensureSchema(this.env);
      return await review(request, this.env, url, url.pathname.slice(1), str(request.headers.get('x-reviewer'), 200));
    } catch (e) {
      if (e instanceof Stop) return json({ error: e.message }, e.status);
      console.error('review', url.pathname, e?.stack || e);
      return json({ error: 'Something went wrong on our side. Try again.' }, 500);
    }
  }
}
function secure(res, html = false) {
  const r = new Response(res.body, res);
  r.headers.set('x-content-type-options', 'nosniff');
  r.headers.set('referrer-policy', 'no-referrer');
  if (html) {
    r.headers.set('x-frame-options', 'DENY');
    r.headers.set('permissions-policy', 'geolocation=(self), camera=(self)');
    r.headers.set('content-security-policy', "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' blob:; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://server.arcgisonline.com https://*.tile.openstreetmap.org; media-src 'self' blob:; connect-src 'self' blob: data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  }
  return r;
}

async function api(request, env, ctx, url, path) {
  const method = request.method, is = (m, p) => method === m && path === p;
  let m;
  if (is('GET', '/api/config')) return json({ partSize: PART, maxFile: MAX_FILE, minPhotos: MIN_PHOTOS, consent: CONSENT, types: M.ALLOWED });
  if (is('GET', '/api/local')) {
    const p = pos({ lat: Number(url.searchParams.get('lat')), lng: Number(url.searchParams.get('lng')) }) || stop('Give lat and lng.');
    return json(localGov(p.lat, p.lng));
  }
  if (is('POST', '/api/captures')) return create(request, env);
  if (is('POST', '/api/devices')) return addDevice(request, env);
  if (is('POST', '/api/feed/readings')) return feedReadings(request, env);
  if (is('POST', '/api/feed/frame')) return feedFrame(request, env);
  if (is('GET', '/api/places')) return json({ places: await places(env) });
  if (is('GET', '/api/feed.geojson')) return geojson(env);
  if ((m = path.match(/^\/api\/places\/([\w-]{36})$/)) && method === 'GET') return placeView(env, m[1]);
  if ((m = path.match(/^\/media\/(file|model)\/([\w-]{36})$/)) && ['GET', 'HEAD'].includes(method)) return publicMedia(request, env, m[1], m[2]);
  if ((m = path.match(/^\/api\/captures\/([\w-]{36})(?:\/(.*))?$/))) return owner(request, env, m[1], m[2] || '');
  if (path.startsWith('/api/jobs/')) {
    if (!(await hasKey(request, env.PROCESSOR_KEY))) stop('Helper key needed.', 401);
    return jobs(request, env, url, path.slice(10));
  }
  return stop('Not found.', 404);
}

// ── A person drops files ─────────────────────────────────────────────────────
async function limitNew(request, env) {
  const ip = await sha(`${request.headers.get('cf-connecting-ip') || 'local'}|${env.PROCESSOR_KEY || ''}|${new Date().toISOString().slice(0, 10)}`);
  const n = await one(env, 'SELECT COUNT(*) n FROM captures WHERE ip_hash = ? AND created_at > ?', ip, now() - 3600e3);
  if (n.n >= PER_HOUR) stop('Too many uploads from this connection in the last hour. Try again later.', 429);
  return ip;
}
async function create(request, env) {
  const ip = await limitNew(request, env), id = uid(), t = token();
  await run(env, 'INSERT INTO captures (id, token_hash, ip_hash, created_at, updated_at) VALUES (?,?,?,?,?)', id, await sha(t), ip, now(), now());
  return json({ id, token: t }, 201);
}
async function owner(request, env, id, rest) {
  const c = await one(env, 'SELECT * FROM captures WHERE id = ?', id);
  if (!c || (await sha(request.headers.get('x-capture-token') || '')) !== c.token_hash) stop('This link is not valid. Open the full link you were given.', 404);
  const method = request.method;
  let m;
  if (!rest && method === 'GET') return json(await ownerView(env, c));
  if (!rest && method === 'DELETE') return withdraw(env, c);
  if (rest === 'files' && method === 'POST') {
    if (!['uploading', 'needs_info'].includes(c.status) || c.mode === 'feed') stop('This capture is already sent. Start a new one to add more.', 409);
    const b = await body(request), name = str(b.name, 180), size = Number(b.size), e = M.extOf(name);
    if (!M.ALLOWED.includes(e)) stop(`${name || 'That file'}: this type can't be used. Drop photos, videos, .las/.laz/.ply scans, or .csv/.json readings.`);
    if (!(size > 0) || size > MAX_FILE) stop(`${name}: files can be up to 4 GB.`, 413);
    if (M.SENSOR.includes(e) && size > MAX_TABLE) stop(`${name}: reading tables can be up to 5 MB.`, 413);
    const s = await one(env, 'SELECT COUNT(*) n, COALESCE(SUM(size),0) s FROM files WHERE capture_id = ?', id);
    if (s.n >= MAX_FILES || s.s + size > MAX_CAPTURE) stop('One capture can hold 1,500 files or 12 GB. Split it into two.', 413);
    const fid = uid(), key = `raw/${id}/${fid}.${e}`;
    const up = await env.FILES.createMultipartUpload(key);
    await run(env, 'INSERT INTO files (id, capture_id, key, upload_id, name, size, created_at) VALUES (?,?,?,?,?,?,?)', fid, id, key, up.uploadId, name, size, now());
    return json({ id: fid, partSize: PART }, 201);
  }
  if ((m = rest.match(/^files\/([\w-]{36})(?:\/(part|complete))?$/))) {
    const f = (await one(env, 'SELECT * FROM files WHERE id = ? AND capture_id = ?', m[1], id)) || stop('That file is not part of this capture.', 404);
    if (m[2] === 'part' && method === 'PUT') return json(await putPart(request, env, f.key, f.upload_id, f.size));
    if (m[2] === 'complete' && method === 'POST') return json(await finishFile(env, f, (await body(request)).parts));
    if (!m[2] && method === 'DELETE') {
      if (!['uploading', 'needs_info'].includes(c.status)) stop('This capture is already sent.', 409);
      await dropFile(env, f);
      return json({ ok: true });
    }
  }
  if (rest === 'submit' && method === 'POST') return submit(request, env, c);
  if (rest === 'answer' && method === 'POST') return answer(request, env, c);
  return stop('Not found.', 404);
}
async function putPart(request, env, key, uploadId, size, given) { // given: the length, when a private door carried the piece here
  const n = Number(new URL(request.url).searchParams.get('n')), len = given ?? Number(request.headers.get('content-length') || 0);
  if (!uploadId) stop('This upload is already finished.', 409);
  if (!(n >= 1 && n <= Math.ceil(size / PART))) stop('Unexpected piece of the file.');
  if (!len || len > PART) stop('That piece is too large.', 413);
  const up = env.FILES.resumeMultipartUpload(key, uploadId);
  if (given == null) { const p = await up.uploadPart(n, request.body); return { partNumber: p.partNumber, etag: p.etag }; }
  const { readable, writable } = new FixedLengthStream(len);
  const [p] = await Promise.all([up.uploadPart(n, readable), request.body.pipeTo(writable)]).catch(() => stop('That piece did not arrive completely. Send it again.'));
  return { partNumber: p.partNumber, etag: p.etag };
}
const partsOf = (list) => (Array.isArray(list) ? list : []).map((p) => ({ partNumber: Number(p.partNumber), etag: String(p.etag) }));
async function readRange(env, key, offset, length) {
  const o = await env.FILES.get(key, { range: { offset, length } });
  return o ? new Uint8Array(await o.arrayBuffer()) : new Uint8Array();
}
async function finishFile(env, f, parts) {
  if (f.upload_id) {
    const o = await env.FILES.resumeMultipartUpload(f.key, f.upload_id).complete(partsOf(parts)).catch(() => stop(`${f.name} did not arrive completely. Drop it again.`));
    if (o.size !== f.size) { await dropFile(env, { ...f, upload_id: null }); stop(`${f.name} did not arrive completely. Drop it again.`); }
  }
  const e = M.extOf(f.name), head = await readRange(env, f.key, 0, Math.min(HEAD, f.size));
  let meta = {}, problem = '';
  if (M.IMAGE.includes(e)) meta = M.readExif(head);
  else if (M.VIDEO.includes(e)) meta = M.readVideo(head, f.size > HEAD ? await readRange(env, f.key, Math.max(0, f.size - 2 * 1024 * 1024), Math.min(f.size, 2 * 1024 * 1024)) : null);
  else if (e === 'las' || e === 'laz') meta = M.readLas(head);
  else if (e === 'srt') meta = M.readSrt(new TextDecoder().decode(head));
  else if (M.SENSOR.includes(e)) {
    const t = M.readTable(new TextDecoder().decode(await readRange(env, f.key, 0, f.size)), e);
    if (!t.rows.length) problem = `${f.name}: ${t.error === 'no time column' ? 'it needs a column with the date and time' : 'no readings found'}.`;
    else {
      await saveReadings(env, f.capture_id, t.rows);
      const ats = t.rows.map((r) => r.at);
      meta = { lat: t.lat, lng: t.lng, takenAt: Math.max(...ats), readings: t.rows.length, total: t.total };
    }
  }
  if (problem) { await dropFile(env, { ...f, upload_id: null }); stop(problem); }
  const c = M.classify(f.name, meta);
  await run(env, `UPDATE files SET upload_id = NULL, status = 'ok', kind = ?, source = ?, lat = ?, lng = ?, taken_at = ?, meta = ? WHERE id = ?`,
    c.kind, c.source, meta.lat ?? null, meta.lng ?? null, meta.takenAt ?? null, JSON.stringify(meta), f.id);
  return { id: f.id, name: f.name, ...c, hasPlace: meta.lat != null, hasDate: !!meta.takenAt };
}
async function dropFile(env, f) {
  if (f.upload_id) await env.FILES.resumeMultipartUpload(f.key, f.upload_id).abort().catch(() => {});
  await env.FILES.delete(f.key);
  await run(env, 'DELETE FROM files WHERE id = ?', f.id);
}
const saveReadings = (env, captureId, rows) => run(env,
  `INSERT OR REPLACE INTO readings (capture_id, metric, at, value, unit)
   SELECT ?1, json_extract(value,'$.metric'), json_extract(value,'$.at'), json_extract(value,'$.value'), json_extract(value,'$.unit') FROM json_each(?2)`,
  captureId, JSON.stringify(rows));

const checkContact = (v) => { const c = str(v, 120); return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c) || /^\+?[\d\s-]{7,20}$/.test(c) ? c : stop('Give a phone number or email so we can reach you about this capture.'); };
async function submit(request, env, c) {
  if (!['uploading', 'needs_info'].includes(c.status)) stop('This capture is already sent.', 409);
  const b = await body(request);
  if (b.consent !== true) stop('Tick the permission box to send this.');
  const contact = checkContact(b.contact);
  if (b.what && !WHAT.includes(b.what)) stop('Choose what you filmed.');
  const files = await all(env, 'SELECT id, status FROM files WHERE capture_id = ?', c.id);
  if (!files.some((f) => f.status === 'ok')) stop('Add at least one file first.');
  if (files.some((f) => f.status === 'uploading')) stop('Some files are still uploading.', 409);
  const g = pos(b.position);
  await run(env, `UPDATE captures SET title = ?, note = ?, contact = ?, consent_version = ?, consent_at = ?, private_place = ?, given = ?, what = ?, submitted_at = ?, updated_at = ? WHERE id = ?`,
    str(b.title, 120), str(b.note, 1000), contact, CONSENT, now(), b.privatePlace ? 1 : 0, JSON.stringify(g ? { ...g, live: !!b.position.live } : {}), b.what || '', now(), now(), c.id); // the sender's word decides who checks it; the reviewer can correct it
  await log(env, c.id, 'sender', 'sent');
  return json(await relabel(env, c.id));
}
async function answer(request, env, c) {
  return json(await settleAnswer(env, c, await body(request), 'sender'));
}
/** One answer to one open question, from the sender or from someone checking uploads. */
async function settleAnswer(env, c, b, by) {
  if (c.status !== 'needs_info') stop('There is nothing left to answer.', 409);
  const a = parse(c.answers, {}), asked = parse(c.issues, []);
  const issue = asked.find((i) => i.id === b.id) || stop('That question is already answered.', 409);
  const v = b.value;
  if (issue.id === 'location' || (issue.id === 'outside' && v !== 'yes') || (issue.id === 'conflict' && pos(v))) {
    a.location = pos(v) || stop('Tap the map to place the pin.');
    delete a.outside; delete a.border; delete a.place;
  } else if (issue.id === 'date') a.date = M.parseTime(v) || stop('Give a date that is not in the future.');
  else if (issue.options?.some((o) => (o.id || o) === v)) a[issue.id] = v;
  else stop('Choose one of the answers.');
  await run(env, 'UPDATE captures SET answers = ? WHERE id = ?', JSON.stringify(a), c.id);
  await log(env, c.id, by, `answered ${issue.id}`, typeof v === 'string' ? v : JSON.stringify(v));
  return relabel(env, c.id);
}
/** Recomputes the labels. Stops at needs_info while a question is open; otherwise goes to review. */
async function relabel(env, id) {
  const c = await one(env, 'SELECT * FROM captures WHERE id = ?', id);
  const files = await all(env, 'SELECT id, name, kind, source, lat, lng, taken_at, status FROM files WHERE capture_id = ?', id);
  const answers = parse(c.answers, {}), given = parse(c.given, {});
  const L = label({ files, given: pos(given) ? given : null, answers });
  if (L.point && !L.issues.length && c.mode === 'files') {
    const near = (await places(env)).filter((p) => !p.approximate).map((p) => ({ id: p.id, name: p.name, metres: Math.round(metres(p, L.point)) })).filter((p) => p.metres <= 20).sort((x, y) => x.metres - y.metres).slice(0, 3);
    if (near.length && !answers.place) L.issues.push({ id: 'place', options: [...near, { id: 'new' }] });
  }
  const done = !L.issues.length, batch = [];
  if (done) {
    if (answers.source) batch.push(q(env, 'UPDATE files SET source = ? WHERE capture_id = ? AND source IS NULL', answers.source, id));
    for (const x of L.exclude) batch.push(q(env, `UPDATE files SET status = 'excluded' WHERE id = ?`, x));
  }
  const ts = now(), status = done ? 'in_review' : 'needs_info';
  batch.push(q(env, `UPDATE captures SET status = ?, issues = ?, lat = ?, lng = ?, located_by = ?, lg_id = ?, taken_at = ?, taken_by = ?, sources = ?, place_id = ?, updated_at = ? WHERE id = ?`,
    status, JSON.stringify(L.issues), L.point?.lat ?? null, L.point?.lng ?? null, L.by, L.unit?.id ?? null, L.takenAt, L.takenBy, c.mode === 'feed' ? c.sources : JSON.stringify(L.sources),
    done && answers.place && answers.place !== 'new' ? answers.place : null, ts, id));
  await env.DB.batch(batch);
  return ownerView(env, await one(env, 'SELECT * FROM captures WHERE id = ?', id));
}
async function ownerView(env, c) {
  const files = await all(env, 'SELECT id, name, size, kind, source, status, lat IS NOT NULL AS hasPlace, taken_at IS NOT NULL AS hasDate FROM files WHERE capture_id = ? ORDER BY created_at LIMIT 200', c.id);
  const js = await all(env, 'SELECT recipe, status, step, error FROM jobs WHERE capture_id = ?', c.id);
  return { id: c.id, status: c.status, mode: c.mode, title: c.title, issues: parse(c.issues, []), lat: c.lat, lng: c.lng, locatedBy: c.located_by, localGov: c.lg_id ? unitById(c.lg_id) : null,
    takenAt: c.taken_at, sources: parse(c.sources, []), placeId: c.status === 'published' ? c.place_id : null, note: c.review_note, files, jobs: js, makes: recipes(files) };
}
async function wipe(env, id) {
  let cursor;
  for (const prefix of [`raw/${id}/`, `out/${id}/`]) do {
    const l = await env.FILES.list({ prefix, cursor });
    if (l.objects.length) await env.FILES.delete(l.objects.map((o) => o.key));
    cursor = l.truncated ? l.cursor : undefined;
  } while (cursor);
  await env.DB.batch(['files', 'jobs', 'readings', 'devices'].map((t) => q(env, `DELETE FROM ${t} WHERE capture_id = ?`, id)));
}
async function withdraw(env, c) {
  await run(env, `UPDATE captures SET status = 'withdrawn', contact = '', title = '', note = '', given = '{}', answers = '{}', issues = '[]', lat = NULL, lng = NULL, place_id = NULL, updated_at = ? WHERE id = ?`, now(), c.id);
  await wipe(env, c.id);
  if (c.place_id) await run(env, 'DELETE FROM places WHERE id = ?1 AND NOT EXISTS (SELECT 1 FROM captures WHERE place_id = ?1)', c.place_id);
  await log(env, c.id, 'sender', 'withdrawn');
  return json({ ok: true, status: 'withdrawn' });
}

// ── Sensors and fixed cameras that send by themselves ────────────────────────
async function addDevice(request, env) {
  const b = await body(request), kind = ['sensor', 'cctv'].includes(b.kind) ? b.kind : stop('Choose sensor or camera.');
  if (b.consent !== true) stop('Tick the permission box to connect this device.');
  const name = str(b.name, 120) || stop('Give the device a name.'), own = str(b.owner, 120) || stop('Say who is responsible for this device.');
  const contact = checkContact(b.contact), p = pos(b.position) || stop('Place the device on the map.');
  const ip = await limitNew(request, env), id = uid(), t = token(), key = `cap_${token()}`, did = uid();
  await env.DB.batch([
    q(env, `INSERT INTO captures (id, token_hash, status, mode, title, contact, consent_version, consent_at, given, answers, sources, device_id, ip_hash, submitted_at, created_at, updated_at)
      VALUES (?,?,'needs_info','feed',?,?,?,?,?,?,?,?,?,?,?,?)`, id, await sha(t), name, contact, CONSENT, now(), '{}', JSON.stringify({ location: p, date: now(), source: kind }), JSON.stringify([kind]), did, ip, now(), now(), now()),
    q(env, 'INSERT INTO devices (id, key_hash, kind, name, owner, capture_id, created_at) VALUES (?,?,?,?,?,?,?)', did, await sha(key), kind, name, own, id, now()),
  ]);
  const view = await relabel(env, id);
  await log(env, id, 'sender', 'device connected', kind);
  return json({ id, token: t, key, capture: view }, 201);
}
async function deviceOf(request, env, kind, gap) {
  const d = await one(env, `SELECT d.*, c.status FROM devices d JOIN captures c ON c.id = d.capture_id WHERE d.key_hash = ?`, await sha(bearer(request)));
  if (!d) stop('Unknown device key.', 401);
  if (d.kind !== kind) stop(`This key belongs to a ${d.kind === 'cctv' ? 'camera' : 'sensor'}.`, 403);
  if (['rejected', 'withdrawn'].includes(d.status)) stop('This device was not accepted.', 403);
  // One statement claims the slot, so two requests at once cannot both pass.
  const r = await run(env, 'UPDATE devices SET last_seen = ?1 WHERE id = ?2 AND (last_seen IS NULL OR last_seen <= ?1 - ?3)', now(), d.id, gap);
  if (!r.meta.changes) stop(`Sending too often. Wait ${Math.round(gap / 1000)} seconds between sends.`, 429);
  return d;
}
async function feedReadings(request, env) {
  const d = await deviceOf(request, env, 'sensor', READING_GAP);
  if (Number(request.headers.get('content-length') || 0) > 256 * 1024) stop('Send at most 256 KB at a time.', 413);
  const text = await request.text(), type = request.headers.get('content-type') || '';
  let t = type.includes('csv') ? M.readTable(text, 'csv', 2000) : M.readTable(text, 'json', 2000);
  if (!t.rows.length && t.error === 'no time column') { // a bare { "water level (m)": 2.1 } means "now"
    let j; try { j = JSON.parse(text); } catch { stop('Send readings as JSON or CSV.'); }
    t = M.readTable(JSON.stringify((Array.isArray(j) ? j : [j]).slice(0, 1).map((r) => ({ time: now(), ...r }))), 'json');
  }
  if (!t.rows.length) stop('No readings found. Send for example {"water level (m)": 2.14}.');
  await saveReadings(env, d.capture_id, t.rows);
  await run(env, 'UPDATE captures SET taken_at = MAX(COALESCE(taken_at,0), ?) WHERE id = ?', Math.max(...t.rows.map((r) => r.at)), d.capture_id);
  return json({ saved: t.rows.length });
}
const isJpeg = (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
async function saveFrame(env, captureId, bytes, at, status, name) {
  const clean = isJpeg(bytes) ? M.cleanJpeg(bytes) : stop('Send stills as JPEG.');
  const id = uid(), key = `raw/${captureId}/${id}.jpg`;
  await env.FILES.put(key, clean, { httpMetadata: { contentType: 'image/jpeg' } });
  await run(env, `INSERT INTO files (id, capture_id, key, name, size, kind, source, taken_at, status, created_at) VALUES (?,?,?,?,?,'frame','cctv',?,?,?)`, id, captureId, key, name, clean.length, at, status, now());
  return id;
}
async function feedFrame(request, env) {
  if (Number(request.headers.get('content-length') || 0) > MAX_FRAME) stop('A still can be up to 8 MB.', 413);
  const d = await deviceOf(request, env, 'cctv', FRAME_GAP);
  const at = M.parseTime(request.headers.get('x-captured-at') || now()) || now();
  await saveFrame(env, d.capture_id, new Uint8Array(await request.arrayBuffer()), at, 'held', `still ${new Date(at).toISOString()}`);
  return json({ saved: 1, note: 'Stills appear after a person has checked them.' });
}

// ── Review (only through the Review door above) ─────────────────────────────
async function review(request, env, url, rest, by) {
  const method = request.method; let m;
  if (rest === 'intake' || rest.startsWith('intake/')) return intake(request, env, url, rest.slice(7));
  if (rest === 'out' && method === 'GET') return json(await outgoing(env, url));
  if (rest === 'queue' && method === 'GET') {
    const rows = await all(env, `SELECT c.*, d.owner, d.last_seen,
      (SELECT COUNT(*) FROM files f WHERE f.capture_id = c.id AND f.status = 'ok') files, (SELECT COALESCE(SUM(size),0) FROM files f WHERE f.capture_id = c.id) bytes,
      (SELECT COUNT(*) FROM files f WHERE f.capture_id = c.id AND f.status = 'held') held, (SELECT COUNT(*) FROM readings r WHERE r.capture_id = c.id) readings
      FROM captures c LEFT JOIN devices d ON d.id = c.device_id WHERE c.status NOT IN ('uploading','withdrawn') ORDER BY c.updated_at DESC LIMIT 200`);
    const js = await all(env, `SELECT capture_id, recipe, status, step, error, stats, output_size FROM jobs`);
    const helper = await one(env, 'SELECT MAX(beat_at) t FROM jobs');
    return json({ helperSeen: helper.t, captures: rows.map((r) => ({ ...adminOut(r), jobs: js.filter((j) => j.capture_id === r.id).map((j) => ({ ...j, stats: parse(j.stats, {}) })) })) });
  }
  if ((m = rest.match(/^captures\/([\w-]{36})\/brief$/)) && method === 'GET') return json(adminOut((await one(env, 'SELECT * FROM captures WHERE id = ?', m[1])) || stop('Not found.', 404)));
  if ((m = rest.match(/^captures\/([\w-]{36})\/file\/([\w-]{36})$/)) && method === 'GET') { // the file must belong to that capture
    const f = (await one(env, 'SELECT * FROM files WHERE id = ? AND capture_id = ?', m[2], m[1])) || stop('Not found.', 404);
    return stream(request, env, f.key, f.name, true);
  }
  if ((m = rest.match(/^captures\/([\w-]{36})\/model\/([\w-]{36})$/)) && method === 'GET') {
    const j = await one(env, `SELECT * FROM jobs WHERE id = ? AND capture_id = ? AND status = 'done'`, m[2], m[1]);
    if (!j?.output_key) stop('Not found.', 404);
    return stream(request, env, j.output_key, 'model.ply', true);
  }
  if ((m = rest.match(/^captures\/([\w-]{36})$/)) && method === 'GET') {
    const c = (await one(env, 'SELECT * FROM captures WHERE id = ?', m[1])) || stop('Not found.', 404);
    const files = await all(env, 'SELECT id, name, size, kind, source, status, lat, lng, taken_at, meta FROM files WHERE capture_id = ? ORDER BY status, taken_at DESC LIMIT 300', c.id);
    const pl = await all(env, 'SELECT * FROM places');
    return json({ ...adminOut(c), files, makes: recipes(files), readings: await series(env, c.id, 200),
      jobs: await all(env, `SELECT id, recipe, status, step, error, stats, output_size, CASE WHEN output_key LIKE '%.spz' THEN 'spz' ELSE 'ply' END ext FROM jobs WHERE capture_id = ?`, c.id),
      events: await all(env, 'SELECT actor, action, detail, at FROM events WHERE capture_id = ? ORDER BY at', c.id),
      nearby: c.lat == null ? [] : pl.map((p) => ({ id: p.id, name: p.name, metres: Math.round(metres(p, c)) })).filter((p) => p.metres < 300).sort((a, b) => a.metres - b.metres).slice(0, 8) });
  }
  if ((m = rest.match(/^captures\/([\w-]{36})$/)) && method === 'POST') return decide(request, env, m[1], by);
  return stop('Not found.', 404);
}
const WHAT = ['place', 'tree'];
const adminOut = (c) => ({ id: c.id, status: c.status, via: c.via || '', what: c.what || '', publishedAt: c.published_at, mode: c.mode, title: c.title, note: c.note, contact: c.contact, owner: c.owner, lastSeen: c.last_seen, lat: c.lat, lng: c.lng, locatedBy: c.located_by,
  localGov: c.lg_id ? unitById(c.lg_id) : null, takenAt: c.taken_at, takenBy: c.taken_by, sources: parse(c.sources, []), issues: parse(c.issues, []), placeId: c.place_id, privatePlace: !!c.private_place,
  reviewNote: c.review_note, submittedAt: c.submitted_at, updatedAt: c.updated_at, fileCount: c.files, bytes: c.bytes, held: c.held, readingCount: c.readings });
async function decide(request, env, id, by) {
  const b = await body(request), c = (await one(env, 'SELECT * FROM captures WHERE id = ?', id)) || stop('Not found.', 404);
  const who = by || stop('The record must show who decided.'), ts = now();
  const set = async (status, extra = '') => { await run(env, 'UPDATE captures SET status = ?, reviewer = ?, review_note = ?, updated_at = ? WHERE id = ?', status, who, str(b.note, 500), ts, id); await log(env, id, who, `${b.action}${extra}`, b.note); };
  const need = (...s) => s.includes(c.status) || stop(`This capture is now "${c.status.replace('_', ' ')}", so that is no longer possible. Reload the list.`, 409);
  if (b.what != null && !WHAT.includes(b.what)) stop('Choose what this shows.');
  switch (b.action) {
    case 'answer': // files from WhatsApp and similar often lose their place and date, and nobody is at the other end to ask
      await settleAnswer(env, c, { id: b.question, value: b.value }, who);
      break;
    case 'sort':
      if (!b.what) stop('Choose what this shows.');
      await run(env, 'UPDATE captures SET what = ?, updated_at = ? WHERE id = ?', b.what, ts, id);
      await log(env, id, who, 'sorted', b.what);
      break;
    case 'move': {
      need('in_review', 'final_check');
      const p = pos(b.position) || stop('Place the pin first.'), g = localGov(p.lat, p.lng);
      await run(env, `UPDATE captures SET lat = ?, lng = ?, lg_id = ?, located_by = 'reviewer', updated_at = ? WHERE id = ?`, p.lat, p.lng, g.unit?.id ?? null, ts, id);
      await log(env, id, who, 'moved pin', `${p.lat}, ${p.lng}`);
      break;
    }
    case 'approve': {
      need('in_review');
      if (c.lat == null) stop('Place the pin first.');
      const files = await all(env, 'SELECT kind, source, status FROM files WHERE capture_id = ?', id);
      const want = recipes(files);
      let place = b.placeId || c.place_id;
      if (place && !(await one(env, 'SELECT id FROM places WHERE id = ?', place))) stop('That place no longer exists.');
      const batch = [];
      if (!place) {
        place = uid();
        const u = c.lg_id ? unitById(c.lg_id) : null;
        batch.push(q(env, 'INSERT INTO places (id, name, lat, lng, lg_id, private_place, created_at) VALUES (?,?,?,?,?,?,?)', place, str(b.title, 120) || c.title || (u ? `A place in ${u.name}` : 'A place'), c.lat, c.lng, c.lg_id, b.privatePlace ?? c.private_place ? 1 : 0, ts));
      } else if (b.privatePlace ?? c.private_place) batch.push(q(env, 'UPDATE places SET private_place = 1 WHERE id = ?', place));
      for (const r of want) batch.push(q(env, 'INSERT INTO jobs (id, capture_id, recipe, created_at) VALUES (?,?,?,?)', uid(), id, r, ts));
      batch.push(q(env, `UPDATE captures SET place_id = ?, what = COALESCE(?, NULLIF(what, ''), 'place') WHERE id = ?`, place, b.what ?? null, id));
      if (!want.length) batch.push(q(env, 'UPDATE captures SET published_at = ? WHERE id = ?', ts, id));
      await env.DB.batch(batch);
      await set(want.length ? 'queued' : 'published');
      break;
    }
    case 'publish':
      need('final_check');
      await run(env, 'UPDATE captures SET published_at = ? WHERE id = ?', ts, id);
      await set('published');
      break;
    case 'unpublish': need('published'); await set('final_check'); break;
    case 'reject': need('in_review', 'final_check', 'needs_info', 'failed'); if (!str(b.note, 500)) stop('Say why, so the sender knows what to change.'); await set('rejected'); break;
    case 'retry':
      need('failed', 'final_check');
      await run(env, `UPDATE jobs SET status = 'waiting', attempts = 0, error = '', step = '' WHERE capture_id = ? AND status = 'failed'`, id);
      await set('queued');
      break;
    case 'stills': {
      need('published');
      const ids = JSON.stringify((Array.isArray(b.keep) ? b.keep : []).slice(0, 300));
      const seen = JSON.stringify((Array.isArray(b.seen) ? b.seen : []).slice(0, 300)); // only stills the reviewer actually looked at
      const drop = await all(env, `SELECT id, key FROM files WHERE capture_id = ?1 AND status = 'held' AND id IN (SELECT value FROM json_each(?2)) AND id NOT IN (SELECT value FROM json_each(?3))`, id, seen, ids);
      if (drop.length) await env.FILES.delete(drop.map((d) => d.key));
      await env.DB.batch([
        q(env, `DELETE FROM files WHERE capture_id = ?1 AND id IN (SELECT value FROM json_each(?2))`, id, JSON.stringify(drop.map((d) => d.id))),
        q(env, `UPDATE files SET status = 'ok' WHERE capture_id = ?1 AND status = 'held' AND id IN (SELECT value FROM json_each(?2)) AND id IN (SELECT value FROM json_each(?3))`, id, seen, ids)]);
      await log(env, id, who, 'checked stills', `${drop.length} removed`);
      break;
    }
    default: stop('Unknown decision.');
  }
  return json(adminOut(await one(env, 'SELECT * FROM captures WHERE id = ?', id)));
}

// ── Other platforms (only through the Review door; Tags holds their keys) ───
const DEVICES = ['phone', 'drone', 'cctv'];
async function intake(request, env, url, rest) {
  const method = request.method, viaId = str(request.headers.get('x-via-id'), 60) || stop('Not found.', 404); let m;
  if (!rest && method === 'POST') {
    const b = await body(request), via = str(b.via, 80), ref = str(b.ref, 120), had = ref && (await one(env, 'SELECT * FROM captures WHERE via_id = ? AND ref = ?', viaId, ref));
    if (had) return json({ ...sentView(env, had), existing: true });
    if (b.consent !== true) stop('Send "consent": true once the person who made the recording has agreed.');
    if (b.what && !WHAT.includes(b.what)) stop('"what" must be "place" or "tree".');
    if (b.source && !DEVICES.includes(b.source)) stop('"source" must be "phone", "drone" or "cctv".');
    const contact = b.contact ? checkContact(b.contact) : '', g = b.position == null ? null : pos({ lat: Number(b.position.lat), lng: Number(b.position.lng) }) || stop('"position" needs lat and lng as numbers.');
    const date = b.takenAt == null || b.takenAt === '' ? null : M.parseTime(b.takenAt) || stop('"takenAt" must be a real date that is not in the future.');
    const n = await one(env, 'SELECT COUNT(*) n FROM captures WHERE via_id = ? AND created_at > ?', viaId, now() - 3600e3);
    if (n.n >= PER_HOUR_VIA) stop(`At most ${PER_HOUR_VIA} uploads an hour from one connection.`, 429);
    const id = uid(), t = token();
    // "place: new": the person checking decides whether it is a known place, so nobody needs to be asked.
    const r = await run(env, `INSERT INTO captures (id, token_hash, title, note, contact, consent_version, consent_at, private_place, given, answers, what, via, via_id, ref, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`,
      id, await sha(t), str(b.title, 120), str(b.note, 1000), contact, CONSENT, now(), b.privatePlace ? 1 : 0, JSON.stringify(g || {}), JSON.stringify({ place: 'new', hint: { source: b.source || null, date } }), b.what || '', via, viaId, ref, now(), now());
    if (!r.meta.changes) return json({ ...sentView(env, await one(env, 'SELECT * FROM captures WHERE via_id = ? AND ref = ?', viaId, ref)), existing: true });
    return json({ id, status: 'uploading', questionsUrl: `${env.SITE_URL}/c/${id}#${t}` }, 201);
  }
  if (rest === 'changes' && method === 'GET') { // what became of the uploads this connection sent
    const n = Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || 100));
    const rows = await all(env, `SELECT * FROM captures WHERE via_id = ?1 AND submitted_at IS NOT NULL AND updated_at <= ?2 AND (updated_at > ?3 OR (updated_at = ?3 AND id > ?4)) ORDER BY updated_at, id LIMIT ?5`, viaId, now() - 2000, Number(url.searchParams.get('t')) || 0, str(url.searchParams.get('id'), 40), n);
    return json({ more: rows.length === n, sent: rows.map((c) => ({ ...sentView(env, c), updatedAt: c.updated_at })) });
  }
  m = rest.match(/^([\w-]{36})(?:\/(link|file|send|big)(?:\/([\w-]{36})\/(part|done))?)?$/) || stop('Not found.', 404);
  const c = (await one(env, 'SELECT * FROM captures WHERE id = ? AND via_id = ?', m[1], viaId)) || stop('There is no such upload from this connection.', 404);
  if (!m[2] && method === 'GET') return json({ ...sentView(env, c), files: await all(env, `SELECT name, size, kind FROM files WHERE capture_id = ? AND status <> 'uploading' ORDER BY created_at LIMIT 200`, c.id) });
  if (c.status !== 'uploading') stop('This upload is already sent. Start a new one to add more.', 409);
  if (m[2] === 'link' && method === 'POST') { const b = await body(request); try { const f = await open(b.url, str(b.name, 170), env.DEV === '1'), had = await one(env, `SELECT id, name FROM files WHERE capture_id = ? AND name = ? AND size = ? AND status = 'ok'`, c.id, f.name, f.size); if (had) { await f.body.cancel().catch(() => {}); return json(had); } return json(await keep(env, c, f), 201); } catch (e) { if (e instanceof Refused) stop(e.message); throw e; } }
  if (m[2] === 'file' && method === 'PUT') return json(await keep(env, c, { name: str(url.searchParams.get('name'), 170), size: Number(request.headers.get('x-size')), body: request.body }), 201);
  if (m[2] === 'big' && !m[3] && method === 'POST') { // a large file, in pieces
    const b = await body(request), f = { id: uid(), name: str(b.name, 170), size: Number(b.size) }, e = await fits(env, c, f.name, f.size); f.key = `raw/${c.id}/${f.id}.${e}`;
    const up = await env.FILES.createMultipartUpload(f.key);
    await run(env, 'INSERT INTO files (id, capture_id, key, upload_id, name, size, created_at) VALUES (?,?,?,?,?,?,?)', f.id, c.id, f.key, up.uploadId, f.name, f.size, now());
    return json({ fileId: f.id, partSize: PART, parts: Math.ceil(f.size / PART) }, 201);
  }
  if (m[2] === 'big' && m[3]) {
    const f = (await one(env, 'SELECT * FROM files WHERE id = ? AND capture_id = ?', m[3], c.id)) || stop('That file is not part of this upload.', 404);
    if (m[4] === 'part' && method === 'PUT') return json(await putPart(request, env, f.key, f.upload_id, f.size, Number(request.headers.get('x-size')) || 0));
    if (m[4] === 'done' && method === 'POST') return json(await finishFile(env, f, (await body(request)).parts));
  }
  if (m[2] === 'send' && method === 'POST') {
    const f = await one(env, `SELECT SUM(status = 'ok') n, SUM(status = 'uploading') open FROM files WHERE capture_id = ?`, c.id);
    if (f.open) stop('Some files have not arrived completely. Finish them first.', 409);
    if (!f.n) stop('Add at least one file first.');
    const won = await run(env, `UPDATE captures SET status = 'needs_info', submitted_at = ?, updated_at = ? WHERE id = ? AND status = 'uploading'`, now(), now(), c.id);
    if (!won.meta.changes) stop('This upload is already sent.', 409);
    await log(env, c.id, c.via, 'sent');
    let v = await relabel(env, c.id); const a = parse(c.answers, {}), asks = (id) => v.issues.some((i) => i.id === id);
    if ((asks('source') && a.hint?.source) || (asks('date') && a.hint?.date)) { // what the platform told us, only where the files say nothing
      if (asks('source') && a.hint.source) a.source = a.hint.source;
      if (asks('date') && a.hint.date) a.date = a.hint.date;
      await run(env, 'UPDATE captures SET answers = ? WHERE id = ?', JSON.stringify(a), c.id); v = await relabel(env, c.id);
    }
    return json(sentView(env, await one(env, 'SELECT * FROM captures WHERE id = ?', c.id)));
  }
  return stop('Not found.', 404);
}
const PER_HOUR_VIA = 200; // new uploads per connection per hour
const sentView = (env, c) => ({ id: c.id, ref: c.ref || null, status: c.status, questions: c.status === 'needs_info' ? parse(c.issues, []).map((i) => i.id) : [], reason: ['rejected', 'failed'].includes(c.status) ? c.review_note : '', page: c.status === 'published' ? `${env.SITE_URL}/place/${c.place_id}` : null });
/** The rules every incoming file must pass. Returns its ending. */
async function fits(env, c, name, size) {
  const e = M.extOf(name);
  if (!M.ALLOWED.includes(e)) stop(`${name || 'That file'}: this type can't be used. Send photos, videos, .las/.laz/.ply scans, or .csv/.json readings, with the right ending in the name.`);
  if (!(Number.isInteger(size) && size > 0)) stop(`${name} is empty, or its size is missing.`);
  if (size > MAX_FILE) stop(`${name}: files can be up to 4 GB.`, 413);
  if (M.SENSOR.includes(e) && size > MAX_TABLE) stop(`${name}: reading tables can be up to 5 MB.`, 413);
  const s = await one(env, 'SELECT COUNT(*) n, COALESCE(SUM(size),0) s FROM files WHERE capture_id = ?', c.id);
  if (s.n >= MAX_FILES || s.s + size > MAX_CAPTURE) stop('One upload can hold 1,500 files or 12 GB. Split it into two.', 413);
  return e;
}
/** Stores one whole file and reads what it says about itself. */
async function keep(env, c, { name, size, body: stream }) {
  const e = await fits(env, c, name, stream ? size : 0).catch(async (x) => { await stream?.cancel().catch(() => {}); throw x; });
  const f = { id: uid(), capture_id: c.id, name, size, upload_id: null }; f.key = `raw/${c.id}/${f.id}.${e}`;
  await run(env, 'INSERT INTO files (id, capture_id, key, name, size, created_at) VALUES (?,?,?,?,?,?)', f.id, c.id, f.key, name, size, now());
  try {
    const { readable, writable } = new FixedLengthStream(size), sent = stream.pipeTo(writable), put = env.FILES.put(f.key, readable);
    const [o] = await Promise.all([put, sent]); if (o.size !== size) throw new Error('size');
  } catch (x) { console.error('keep', x?.message); await dropFile(env, f); stop(`${name} did not arrive completely. Send it again.`); }
  return finishFile(env, f);
}
/** What may leave: published uploads, oldest change first, so a reader can carry on from where it stopped. Never the sender. */
async function outgoing(env, url) {
  const [t, id] = [Number(url.searchParams.get('t')) || 0, str(url.searchParams.get('id'), 40)], n = Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || 100));
  const rows = await all(env, `SELECT c.id, c.status, c.what, c.title, c.taken_at, c.published_at, c.sources, c.updated_at, c.place_id, p.name pname, p.lat, p.lng, p.lg_id, p.private_place FROM captures c LEFT JOIN places p ON p.id = c.place_id
    WHERE c.published_at IS NOT NULL AND c.updated_at <= ?1 AND (c.updated_at > ?2 OR (c.updated_at = ?2 AND c.id > ?3)) ORDER BY c.updated_at, c.id LIMIT ?4`, now() - 2000, t, id, n);
  const js = await all(env, `SELECT id, capture_id, recipe, output_key, output_size FROM jobs WHERE status = 'done' AND output_key IS NOT NULL AND capture_id IN (SELECT value FROM json_each(?))`, JSON.stringify(rows.map((r) => r.id)));
  return { more: rows.length === n, uploads: rows.map((c) => (c.status !== 'published' || c.lat == null ? { id: c.id, state: 'removed', updatedAt: c.updated_at } : { id: c.id, state: 'published', updatedAt: c.updated_at, type: c.what || 'place', placeId: c.place_id, name: c.pname, ...shown(c), lgId: c.lg_id, takenAt: c.taken_at, publishedAt: c.published_at, sources: parse(c.sources, []),
    page: `${env.SITE_URL}/place/${c.place_id}`, models: js.filter((j) => j.capture_id === c.id).map((j) => ({ url: `${env.SITE_URL}/media/model/${j.id}`, format: M.extOf(j.output_key), bytes: j.output_size, kind: j.recipe === 'pointcloud' ? 'scan' : 'scene' })) })) };
}

// ── The processing helper (GPU machine or notebook) asks for work ────────────
async function jobs(request, env, url, rest) {
  const method = request.method, ts = now(); let m;
  if (rest === 'claim' && method === 'POST') {
    const b = await body(request), can = (Array.isArray(b.recipes) ? b.recipes : []).filter((r) => ['splat', 'pointcloud', 'frames'].includes(r));
    if (!can.length) stop('Say which recipes this helper can run.');
    await run(env, `UPDATE jobs SET status = 'failed', error = 'The helper stopped before finishing.' WHERE status = 'running' AND beat_at < ? AND attempts >= ?`, ts - LEASE, TRIES);
    for (const x of await all(env, `SELECT DISTINCT capture_id FROM jobs j WHERE status = 'failed' AND EXISTS (SELECT 1 FROM captures c WHERE c.id = j.capture_id AND c.status IN ('queued','processing'))`)) await settle(env, x.capture_id);
    const j = await one(env, `UPDATE jobs SET status = 'running', attempts = attempts + 1, worker = ?1, beat_at = ?2, step = 'starting', output_key = NULL, output_upload = NULL
      WHERE id = (SELECT id FROM jobs WHERE recipe IN (SELECT value FROM json_each(?3)) AND (status = 'waiting' OR (status = 'running' AND beat_at < ?4)) ORDER BY created_at LIMIT 1) RETURNING *`,
      str(b.worker, 60) || 'helper', ts, JSON.stringify(can), ts - LEASE);
    if (!j) return json({ job: null });
    await run(env, `UPDATE captures SET status = 'processing', updated_at = ? WHERE id = ? AND status = 'queued'`, ts, j.capture_id);
    const files = (await all(env, `SELECT id, name, size, kind, source, lat, lng, taken_at FROM files WHERE capture_id = ? AND status = 'ok'`, j.capture_id)).filter((f) =>
      j.recipe === 'pointcloud' ? f.kind === 'lidar' : j.recipe === 'frames' ? f.source === 'cctv' && f.kind === 'video' : ['phone', 'drone'].includes(f.source) && ['image', 'video'].includes(f.kind));
    const c = await one(env, 'SELECT taken_at FROM captures WHERE id = ?', j.capture_id);
    return json({ job: { id: j.id, recipe: j.recipe, attempt: j.attempts, files: files.map((f) => ({ ...f, taken_at: f.taken_at ?? c.taken_at })) } });
  }
  m = rest.match(/^([\w-]{36})\/(file\/([\w-]{36})|step|frame|output|part|done|fail)$/) || stop('Not found.', 404);
  const j = (await one(env, `SELECT * FROM jobs WHERE id = ?`, m[1])) || stop('This job no longer exists.', 410);
  if (j.status !== 'running') stop('This job is no longer yours.', 410);
  if (m[3] && method === 'GET') {
    const f = (await one(env, 'SELECT * FROM files WHERE id = ? AND capture_id = ?', m[3], j.capture_id)) || stop('Not found.', 404);
    return stream(request, env, f.key, f.name, true);
  }
  if (m[2] === 'part' && method === 'PUT') return json(await putPart(request, env, j.output_key, j.output_upload, MAX_FILE));
  if (method !== 'POST') stop('Not found.', 404);
  if (m[2] === 'frame') {
    const at = M.parseTime(Number(request.headers.get('x-captured-at'))) || ts;
    return json({ id: await saveFrame(env, j.capture_id, new Uint8Array(await request.arrayBuffer()), at, 'ok', `still from video ${new Date(at).toISOString()}`) });
  }
  const b = await body(request);
  if (m[2] === 'step') { await run(env, 'UPDATE jobs SET step = ?, beat_at = ? WHERE id = ?', str(b.step, 120), ts, j.id); return json({ ok: true }); }
  if (m[2] === 'output') {
    const ext = ['ply', 'spz'].includes(b.ext) ? b.ext : stop('Send the model as .ply or .spz.'), key = `out/${j.capture_id}/${j.id}.${ext}`;
    const up = await env.FILES.createMultipartUpload(key);
    await run(env, 'UPDATE jobs SET output_key = ?, output_upload = ?, beat_at = ? WHERE id = ?', key, up.uploadId, ts, j.id);
    return json({ partSize: PART });
  }
  if (m[2] === 'done') {
    let size = null;
    if (j.output_upload) size = (await env.FILES.resumeMultipartUpload(j.output_key, j.output_upload).complete(partsOf(b.parts))).size;
    else if (j.recipe !== 'frames') stop('Upload the model before finishing.');
    await run(env, `UPDATE jobs SET status = 'done', step = '', output_upload = NULL, output_size = ?, stats = ?, done_at = ? WHERE id = ?`, size, JSON.stringify(b.stats || {}).slice(0, 4000), ts, j.id);
  } else {
    // "final" means trying again cannot help (for example blurred footage).
    const over = b.final || j.attempts >= TRIES;
    if (j.output_upload) await env.FILES.resumeMultipartUpload(j.output_key, j.output_upload).abort().catch(() => {});
    await run(env, `UPDATE jobs SET status = ?, error = ?, output_upload = NULL, output_key = NULL WHERE id = ?`, over ? 'failed' : 'waiting', str(b.error, 500), j.id);
  }
  await settle(env, j.capture_id);
  return json({ ok: true });
}
/** When every job of a capture has ended: at least one result → final check; none → failed (the sender sees why). */
async function settle(env, id) {
  const s = await one(env, `SELECT SUM(status IN ('waiting','running')) open, SUM(status = 'done') done FROM jobs WHERE capture_id = ?`, id);
  if (s.open) return;
  const rest = await one(env, `SELECT 1 x FROM files WHERE capture_id = ?1 AND status = 'ok' AND kind IN ('image','frame','table') LIMIT 1`, id);
  const err = await one(env, `SELECT error FROM jobs WHERE capture_id = ? AND status = 'failed' LIMIT 1`, id);
  await run(env, `UPDATE captures SET status = ?, review_note = ?, updated_at = ? WHERE id = ? AND status IN ('queued','processing')`, s.done || rest ? 'final_check' : 'failed', err?.error || '', now(), id);
}

// ── Public side: published only ──────────────────────────────────────────────
const TYPES = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', mp4: 'video/mp4', mov: 'video/quicktime', m4v: 'video/mp4', webm: 'video/webm' };
async function stream(request, env, key, name, isPrivate) {
  const range = request.headers.has('range');
  const o = await env.FILES.get(key, range ? { range: request.headers } : {});
  if (!o) stop('Not found.', 404);
  const h = { 'content-type': TYPES[M.extOf(key)] || 'application/octet-stream', 'accept-ranges': 'bytes', etag: o.httpEtag, 'cache-control': isPrivate ? 'private, no-store' : 'public, max-age=300', 'content-length': String(o.size),
    'content-disposition': `inline; filename="${name.replace(/[^\w. -]/g, '_')}"` };
  if (range && o.range && o.range.offset != null) {
    const len = o.range.length ?? o.size - o.range.offset;
    return new Response(o.body, { status: 206, headers: { ...h, 'content-length': String(len), 'content-range': `bytes ${o.range.offset}-${o.range.offset + len - 1}/${o.size}` } });
  }
  return new Response(o.body, { headers: h });
}
async function publicMedia(request, env, what, id) {
  if (what === 'model') {
    const j = await one(env, `SELECT j.output_key k FROM jobs j JOIN captures c ON c.id = j.capture_id WHERE j.id = ? AND j.status = 'done' AND c.status = 'published'`, id);
    if (!j?.k) stop('Not found.', 404);
    return stream(request, env, j.k, `capture.${M.extOf(j.k)}`, false);
  }
  const f = await one(env, `SELECT f.* FROM files f JOIN captures c ON c.id = f.capture_id WHERE f.id = ? AND f.status = 'ok' AND f.kind IN ('image','frame') AND c.status = 'published'`, id);
  if (!f || !['jpg', 'jpeg'].includes(M.extOf(f.key)) || f.size > 40 * 1024 * 1024) stop('Not found.', 404);
  if (f.kind === 'frame') return stream(request, env, f.key, 'still.jpg', false);
  const clean = M.cleanJpeg(await readRange(env, f.key, 0, f.size)) || stop('Not found.', 404); // no GPS or phone details leave with a photo
  return new Response(clean, { headers: { 'content-type': 'image/jpeg', 'cache-control': 'public, max-age=300' } });
}
const shown = (p) => (p.private_place ? { lat: Math.round(p.lat * 1000) / 1000, lng: Math.round(p.lng * 1000) / 1000, approximate: true } : { lat: p.lat, lng: p.lng, approximate: false });
async function places(env) {
  const rows = await all(env, `SELECT p.*, COUNT(c.id) n, MIN(c.taken_at) first, MAX(c.taken_at) last, GROUP_CONCAT(c.sources) src,
    (SELECT what FROM captures w WHERE w.place_id = p.id AND w.status = 'published' AND w.what <> '' ORDER BY w.taken_at DESC LIMIT 1) what FROM places p JOIN captures c ON c.place_id = p.id AND c.status = 'published' GROUP BY p.id ORDER BY last DESC LIMIT 2000`);
  return rows.map((p) => ({ id: p.id, name: p.name, what: p.what || 'place', ...shown(p), localGov: p.lg_id ? unitById(p.lg_id) : null, captures: p.n, first: p.first, last: p.last, sources: [...new Set((p.src || '').match(/[a-z]+/g) || [])].sort() }));
}
async function series(env, captureId, max = 600) {
  const rows = await all(env, 'SELECT metric, unit, at, value FROM readings WHERE capture_id = ? ORDER BY at DESC LIMIT 20000', captureId), by = new Map();
  for (const r of rows.reverse()) { const k = `${r.metric}|${r.unit}`; if (!by.has(k)) by.set(k, { metric: r.metric, unit: r.unit, points: [] }); by.get(k).points.push([r.at, r.value]); }
  return [...by.values()].map((s) => { const step = Math.ceil(s.points.length / max); return { ...s, points: s.points.filter((_, i, a) => i % step === 0 || i === a.length - 1) }; });
}
async function placeView(env, id) {
  const p = (await one(env, 'SELECT * FROM places WHERE id = ?', id)) || stop('This place is not on the map.', 404);
  const caps = await all(env, `SELECT id, title, mode, taken_at, sources FROM captures WHERE place_id = ? AND status = 'published' ORDER BY taken_at`, id);
  if (!caps.length) stop('This place is not on the map.', 404);
  const out = [];
  for (const c of caps) {
    const [js, pics, rd] = [await all(env, `SELECT id, recipe, output_key, output_size, stats FROM jobs WHERE capture_id = ? AND status = 'done' AND output_key IS NOT NULL`, c.id),
      await all(env, `SELECT id, kind, taken_at FROM files WHERE capture_id = ? AND status = 'ok' AND kind IN ('image','frame') AND (key LIKE '%.jpg' OR key LIKE '%.jpeg') ORDER BY taken_at LIMIT 400`, c.id), await series(env, c.id)];
    out.push({ id: c.id, title: c.title, takenAt: c.taken_at, live: c.mode === 'feed', sources: parse(c.sources, []),
      models: js.map((j) => ({ url: `/media/model/${j.id}`, type: M.extOf(j.output_key), size: j.output_size, recipe: j.recipe, stats: parse(j.stats, {}) })),
      pictures: pics.map((f) => ({ url: `/media/file/${f.id}`, at: f.taken_at || c.taken_at, still: f.kind === 'frame' })), readings: rd });
  }
  return json({ id: p.id, name: p.name, ...shown(p), localGov: p.lg_id ? unitById(p.lg_id) : null, captures: out });
}
async function geojson(env) { // what world.carbonupdates.com reads
  const f = (await places(env)).map((p) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [p.lng, p.lat] },
    properties: { kind: 'capture', type: p.what, id: p.id, title: p.name, localGov: p.localGov?.name, localGovId: p.localGov?.id, district: p.localGov?.district, province: p.localGov?.province, approximate: p.approximate, captures: p.captures, sources: p.sources, first: p.first, last: p.last, url: `${env.SITE_URL}/place/${p.id}`, api: `${env.SITE_URL}/api/places/${p.id}` } }));
  return json({ type: 'FeatureCollection', features: f }, 200, { 'access-control-allow-origin': '*', 'cache-control': 'public, max-age=60', 'content-type': 'application/geo+json' });
}
