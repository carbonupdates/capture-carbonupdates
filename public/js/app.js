import { $, esc, store, call, size, day, govName, pinMap, here } from '/js/common.js';
import { t, lang, setLang, translatePage } from '/js/words.js';

translatePage();
{ const h = document.querySelector('.hero h1'); h.innerHTML = h.textContent.split(/(?<=[.।])\s+/).map((s) => `<span>${esc(s)}</span>`).join(' '); }
$('lang').textContent = lang === 'ne' ? 'English' : 'नेपाली';
$('lang').onclick = () => setLang(lang === 'ne' ? 'en' : 'ne');
const KIND = { phone: 'Phone', drone: 'Drone', lidar: 'LiDAR', cctv: 'Fixed camera', sensor: 'Sensor' };
const show = (...ids) => { for (const s of ['start', 'details', 'ask', 'state']) $(s).hidden = !ids.includes(s); $('flow').hidden = !ids.length || ids.includes('start'); document.body.classList.toggle('home', ids.includes('start')); };
let cfg = { minPhotos: 30, types: [] }, cap = null, items = [], view = null;
const auth = () => ({ 'x-capture-token': cap.token });

// ── Places already captured (left out while there are none) ──
call('/api/places').then(({ places }) => {
  $('seen-band').hidden = !places.length;
  $('seen').innerHTML = places.slice(0, 6).map((p) => `<a href="/place/${p.id}"><b>${esc(p.name)}</b>${esc(govName(p.localGov, lang))}<br><span class="soft">${p.captures > 1 ? esc(t('{n} dates', { n: p.captures })) : esc(day(p.last, lang))}</span></a>`).join('');
}).catch(() => {});
call('/api/config').then((c) => { cfg = c; if (!matchMedia('(pointer: coarse)').matches) $('pick').accept = c.types.map((x) => `.${x}`).join(','); }).catch(() => {});

let depth = 0;
const canDrop = () => !$('start').hidden || !$('details').hidden;
addEventListener('dragenter', (e) => { if (canDrop() && [...e.dataTransfer.types].includes('Files')) { e.preventDefault(); depth++; $('dropping').hidden = false; } });
addEventListener('dragover', (e) => e.preventDefault());
addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; $('dropping').hidden = true; } });
addEventListener('drop', async (e) => { e.preventDefault(); depth = 0; $('dropping').hidden = true; if (canDrop()) add(await fromDrop(e.dataTransfer)); });
async function fromDrop(dt) { // folders too
  const roots = [...dt.items].map((i) => i.webkitGetAsEntry?.()).filter(Boolean);
  if (!roots.length) return [...dt.files];
  const out = [];
  const walk = async (en) => {
    if (en.isFile) out.push(await new Promise((ok, no) => en.file(ok, no)));
    else { const rd = en.createReader(); for (;;) { const b = await new Promise((ok, no) => rd.readEntries(ok, no)); if (!b.length) break; for (const x of b) await walk(x); } }
  };
  for (const r of roots) await walk(r);
  return out;
}
$('more').onclick = () => $('pick').click();
// One main button everywhere: choose a video. The page never opens the camera itself: on many Android phones the camera
// needs so much memory that the browser is closed behind it, and the new video is lost.
const phone = matchMedia('(pointer: coarse)').matches;
let subject = '';
const choose = () => { if (phone) { store.set('picking', Date.now()); dispatchEvent(new Event('scene:rest')); $('gallery').click(); } else $('pick').click(); };
const back = () => store.del('picking');
{ // Still set when the page loads: the phone closed the browser while the picker was open.
  const at = store.get('picking'); back();
  if (phone && at && Date.now() - at < 30 * 60e3) $('start-err').textContent = t('Your phone closed this page to free memory. Your video is still in your gallery. Close other apps, then choose it again.');
}
function wire(root) {
  for (const b of root.querySelectorAll('[data-start]')) b.onclick = choose;
}
wire(document);
$('first').hidden = !phone;
new IntersectionObserver(([e]) => $('stick').classList.toggle('on', !e.isIntersecting && phone)).observe($('cta'));
const ADVICE = {
  temple: 'Circle it once at eye level. If there is space, add a second circle with the phone held high to catch the roof.',
  nature: 'Choose one tree or one corner of a field, on a day without wind. Leaves that move come out blurred.',
  damage: 'Only film from safe ground, and never go closer for a better picture. A slow walk past the damage is enough.',
  build: 'Film from the same spot each month. The dates line up and show the progress.',
  river: 'Film the banks, bridge or stones, not only the water: moving water does not become 3D. Stay well back from the edge.',
  else: 'If you can walk around it and it stands still, it will probably work.',
};
$('subjects').onclick = (e) => {
  const b = e.target.closest('[data-s]'); if (!b) return;
  const was = b.getAttribute('aria-expanded') === 'true';
  $('subjects').querySelector('.advice')?.remove(); for (const x of $('subjects').querySelectorAll('[data-s]')) x.setAttribute('aria-expanded', 'false');
  if (was) { subject = ''; return; }
  subject = b.dataset.s; b.setAttribute('aria-expanded', 'true');
  const d = document.createElement('div'); d.className = 'advice';
  d.innerHTML = `<p>${esc(t(ADVICE[subject]))}</p><div class="row"><button class="btn go" type="button" data-start>${esc(t('Upload a video'))}</button></div>`;
  const list = [...$('subjects').querySelectorAll('[data-s]')], n = list.indexOf(b), two = getComputedStyle($('subjects')).gridTemplateColumns.split(' ').length > 1;
  list[two ? n | 1 : n].after(d); wire(d);
};
$('pick').onchange = () => { add([...$('pick').files]); $('pick').value = ''; };
$('gallery').onchange = () => { back(); add([...$('gallery').files]); $('gallery').value = ''; };
$('gallery').addEventListener('cancel', back);

// ── Uploading ──
async function add(list) {
  $('start-err').textContent = '';
  list = list.filter((f) => f.size && !/^(\.|Thumbs\.db$|desktop\.ini$)/i.test(f.name));
  const known = list.filter((f) => !cfg.types.length || cfg.types.includes((f.name.toLowerCase().match(/\.([a-z0-9]+)$/) || [])[1]));
  const odd = list.length - known.length;
  if (!known.length) { if (list.length) $('start-err').textContent = 'These file types can’t be used. Drop photos, videos, .las/.laz/.ply scans, or .csv/.json readings.'; return; }
  try { if (!cap) cap = await call('/api/captures', { method: 'POST' }); } catch (e) { $('start-err').textContent = e.message; return; }
  items.push(...known.map((file) => ({ file, name: file.name, size: file.size, sent: 0, state: 'waiting' })));
  $('send-err').textContent = odd ? `${odd} file${odd > 1 ? 's were' : ' was'} skipped: that type can’t be used.` : '';
  const first = $('details').hidden; show('details'); if (first) scrollTo(0, 0); draw(); pump();
}
let busy = 0, awake = null;
/** Phones stop uploads when the screen locks, so keep it on while files are going. */
async function stayAwake() {
  const going = items.some((i) => ['up', 'waiting'].includes(i.state));
  if (going && !awake && document.visibilityState === 'visible') { awake = 'asking'; awake = (await navigator.wakeLock?.request('screen').catch(() => null)) || null; awake?.addEventListener('release', () => { awake = null; }); } else if (!going && awake?.release) awake.release();
}
document.addEventListener('visibilitychange', stayAwake);
function pump() {
  while (busy < (phone ? 2 : 3)) { // each holds one 10 MB piece
    const it = items.find((i) => i.state === 'waiting');
    if (!it) break;
    it.state = 'up'; busy++;
    upload(it).catch((e) => { it.state = 'bad'; it.error = e.message; }).finally(() => { busy--; draw(); pump(); });
  }
  draw();
}
const nap = (ms) => new Promise((r) => setTimeout(r, ms));
async function upload(it) {
  const base = `/api/captures/${cap.id}/files`, f = await call(base, { method: 'POST', headers: auth(), body: { name: it.name, size: it.size } });
  it.id = f.id; const parts = [];
  for (let n = 1, at = 0; at < it.size; n++, at += f.partSize) {
    const piece = it.file.slice(at, at + f.partSize);
    for (let go = 0; ; go++) {
      if (it.gone) return;
      try { parts.push(await call(`${base}/${f.id}/part?n=${n}`, { method: 'PUT', headers: auth(), body: piece, raw: true })); break; }
      catch (e) { if (go >= 6 || (e.status && e.status < 500 && e.status !== 429)) throw e; await nap(1000 * 2 ** go); }
    }
    it.sent = Math.min(it.size, at + piece.size); draw();
  }
  Object.assign(it, await call(`${base}/${f.id}/complete`, { method: 'POST', headers: auth(), body: { parts } }), { state: 'ok' });
}
async function remove(it) {
  it.gone = true; items = items.filter((x) => x !== it); draw();
  if (it.id) await call(`/api/captures/${cap.id}/files/${it.id}`, { method: 'DELETE', headers: auth() }).catch(() => {});
}
let queued = false;
function draw() { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; paint(); }); } }
function paint() {
  const ul = $('files');
  ul.innerHTML = items.map((i, n) => `<li><span class="n">${esc(i.name)}</span><span class="${i.state === 'bad' ? 'err' : 'soft'}">${i.state === 'bad' ? '' : i.state === 'ok' ? esc(t(KIND[i.source] || 'source unclear')) : i.state === 'up' ? `${Math.floor((100 * i.sent) / i.size)}%` : esc(t('waiting'))} ${size(i.size)}</span>
    <button type="button" data-n="${n}" aria-label="${esc(t('Remove'))} ${esc(i.name)}">×</button>${i.state === 'up' ? `<progress max="${i.size}" value="${i.sent}"></progress>` : ''}${i.state === 'bad' ? `<span class="err" style="grid-column:1/-1">${esc(i.error)}</span>` : ''}</li>`).join('');
  for (const b of ul.querySelectorAll('button')) b.onclick = () => remove(items[+b.dataset.n]);
  const going = items.some((i) => ['up', 'waiting'].includes(i.state)), ok = items.filter((i) => i.state === 'ok');
  stayAwake();
  $('send').disabled = going || !ok.length || sending;
  $('stay').hidden = !going;
  $('send').textContent = going ? t('Uploading…') : t('Send');
  const pics = ok.filter((i) => i.kind === 'image').length;
  $('tip').hidden = going || !pics || pics >= cfg.minPhotos || ok.some((i) => i.kind === 'video' || i.kind === 'lidar');
  $('tip').textContent = t('For 3D, film for 30 to 60 seconds or add at least {n} overlapping photos.', { n: cfg.minPhotos });
}
addEventListener('beforeunload', (e) => { if (items.some((i) => ['up', 'waiting'].includes(i.state))) e.preventDefault(); });
$('contact').value = store.get('contact') || '';
let sending = false;
$('send').onclick = async () => {
  $('send-err').textContent = '';
  if (!$('what').value) { $('send-err').textContent = t('Choose what you filmed.'); $('what').focus(); return; }
  for (const i of items.filter((x) => x.state === 'bad' && x.id)) await remove(i);
  sending = true; draw();
  try {
    const v = await call(`/api/captures/${cap.id}/submit`, { method: 'POST', headers: auth(), body: { what: $('what').value, title: $('title').value, note: subject ? `Subject: ${subject}` : '', contact: $('contact').value, consent: $('consent').checked, privatePlace: $('private').checked, position: null } });
    store.set('contact', $('contact').value); store.set(`cap:${cap.id}`, cap.token);
    history.replaceState(null, '', `/c/${cap.id}#${cap.token}`);
    render(v);
  } catch (e) { $('send-err').textContent = e.message; }
  sending = false; draw();
};

// ── Questions, one at a time ──
function render(v) {
  view = v;
  if (v.status === 'uploading') { show('start'); return; }
  if (v.status === 'needs_info' && v.issues.length) { show('ask'); question(v); } else { show('state'); progress(v); }
  scrollTo(0, 0);
}
async function reply(id, value) {
  const err = $('ask').querySelector('.err');
  for (const b of $('ask').querySelectorAll('button')) b.disabled = true;
  try { render(await call(`/api/captures/${cap.id}/answer`, { method: 'POST', headers: auth(), body: { id, value } })); }
  catch (e) { err.textContent = e.message; for (const b of $('ask').querySelectorAll('button')) b.disabled = false; }
}
function question(v) {
  const i = v.issues[0], el = $('ask'), many = v.issues.length;
  const head = (h, p = '') => `<p class="soft">${esc(many > 1 ? t('{n} questions', { n: many }) : t('One question'))}</p><h2 style="margin-top:2px">${esc(h)}</h2>${p ? `<p>${esc(p)}</p>` : ''}`;
  const pick = (opts) => `<div class="choices">${opts.map(([val, text]) => `<button class="btn" type="button" data-v="${esc(val)}"><span>${text}</span></button>`).join('')}</div>`;
  const map = `<div class="map" id="qmap"></div><div class="row"><button class="btn main" type="button" id="spot" disabled>${esc(t('Use this spot'))}</button><button class="btn" type="button" id="gps">${esc(t("I'm there now"))}</button></div>`;
  const fail = '<p class="err" role="alert"></p>';
  if (i.id === 'location') el.innerHTML = head(t('Where was this recorded?'), t('The files do not say. Tap the exact spot, or use your location if you are there now.')) + map + fail;
  if (i.id === 'outside') el.innerHTML = head(t('This spot is outside Nepal. Is that right?')) + pick([['yes', esc(t('Yes, it is outside Nepal'))]]) + `<p>${esc(t('Or tap the right spot on the map.'))}</p>` + map + fail;
  if (i.id === 'source') el.innerHTML = head(t('What recorded this?'), t('We could not tell from {f}.', { f: i.files.join(', ') })) + pick(i.options.map((o) => [o, esc(t(KIND[o]))])) + fail;
  if (i.id === 'spread') el.innerHTML = head(t('Is this all one place?'), t('{n} of your files were recorded up to {d} away from the rest.', { n: i.count, d: i.distance })) + pick([['one', esc(t('Yes, keep everything together'))], ['trim', esc(t('No, leave out the far ones'))]]) + fail;
  if (i.id === 'conflict') el.innerHTML = head(t('Which position is right?'), t('The files and your pin are {d} apart.', { d: i.distance })) + pick([['file', esc(t('The one in the files'))], ['pin', esc(t('My pin'))]]) + fail;
  if (i.id === 'border') el.innerHTML = head(t('Which local government is this in?'), t('The spot is very close to a boundary.')) + pick(i.options.map((o) => [o.id, esc(govName(o, lang))])) + fail;
  if (i.id === 'place') el.innerHTML = head(t('Is this the same thing as before?'), t('If it is, we add yours as a new date, so people can see how it changed.')) + pick(i.options.map((o) => (o.id === 'new' ? ['new', esc(t('No, this is something new'))] : [o.id, `${esc(o.name)} <span class="soft">${esc(t('{m} m away', { m: o.metres }))}</span>`]))) + fail;
  if (i.id === 'date') { const today = new Date(Date.now() + 5.75 * 3600e3).toISOString().slice(0, 10);
    el.innerHTML = head(t('When was this recorded?')) + `<label class="field"><input type="date" id="when" max="${today}" aria-label="${esc(t('When was this recorded?'))}"></label><div class="row"><button class="btn main" type="button" id="usedate">${esc(t('Use this date'))}</button><button class="btn" type="button" id="today">${esc(t('Today'))}</button></div>` + fail;
    $('usedate').onclick = () => ($('when').value ? reply('date', $('when').value) : $('when').focus()); $('today').onclick = () => reply('date', today); }
  for (const b of el.querySelectorAll('[data-v]')) b.onclick = () => reply(i.id, b.dataset.v);
  if ($('qmap')) {
    let p = null; const m = pinMap($('qmap'), i.id === 'outside' ? { lat: v.lat, lng: v.lng } : null, (q) => { p = q; $('spot').disabled = false; });
    $('spot').onclick = () => reply(i.id, p);
    $('gps').onclick = () => here().then((q) => m.set(q)).catch((e) => { el.querySelector('.err').textContent = e.message; });
  }
}

// ── Progress ──
const MAKES = { splat: '3D scene', pointcloud: '3D scan', frames: 'time series of stills' };
let timer;
function progress(v) {
  clearTimeout(timer);
  const el = $('state'), link = `${location.origin}/c/${v.id}#${cap.token}`;
  if (v.status === 'withdrawn') { el.innerHTML = `<h2>${esc(t('You withdrew this capture.'))}</h2><p>${esc(t('Everything you sent has been deleted.'))}</p><p><a class="btn" href="/">${esc(t('Send another'))}</a></p>`; return; }
  const bad = ['rejected', 'failed'].includes(v.status), done = v.status === 'published';
  const makes = v.makes.map((m) => t(MAKES[m]));
  if (v.sources.includes('sensor')) makes.push(t('chart'));
  if (!v.makes.includes('splat') && v.files.some((f) => f.kind === 'image')) makes.push(t('dated photos'));
  const steps = [['Received and labelled'], ['A person checks it'], ...(v.makes.length ? [['Turned into 3D'], ['Last check']] : []), ['On the map']].map((s) => s[0]);
  if (v.makes.length && !v.makes.some((m) => m !== 'frames')) steps[2] = 'time series of stills';
  const at = { in_review: 1, queued: 2, processing: 2, final_check: 3, published: steps.length }[v.status] ?? 1;
  const running = v.jobs.find((j) => j.status === 'running');
  el.innerHTML = `<h2>${esc(t(done ? 'It is on the map.' : bad ? 'We could not use this one.' : 'We have it. Thank you.'))}</h2>${bad && v.note ? `<p class="err">${esc(v.note)}</p>` : ''}
    <dl class="facts"><dt>${esc(t('Place'))}</dt><dd>${esc(govName(v.localGov, lang) || `${v.lat?.toFixed(4)}, ${v.lng?.toFixed(4)}`)}</dd><dt>${esc(t('Recorded'))}</dt><dd>${esc(day(v.takenAt, lang))}</dd><dt>${esc(t('Source'))}</dt><dd>${esc(v.sources.map((s) => t(KIND[s])).join(', '))}</dd>${makes.length ? `<dt>${esc(t('Becomes'))}</dt><dd>${esc(makes.join(', '))}</dd>` : ''}</dl>
    ${bad ? '' : `<ol class="track">${steps.map((s, n) => `<li class="${n < at ? 'ok' : n === at ? 'now' : ''}">${esc(t(s))}${n === at && running?.step ? ` <span class="soft">${esc(running.step)}</span>` : ''}</li>`).join('')}</ol>`}
    <p>${esc(t('Keep this link. It shows progress and lets you withdraw.'))}</p>
    <div class="row">${done && v.placeId ? `<a class="btn main" href="/place/${v.placeId}">${esc(t('See it'))}</a>` : ''}${bad ? '' : `<button class="btn" id="invite" type="button">${esc(t('Invite someone'))}</button>`}<button class="btn" id="copy" type="button">${esc(t('Copy link'))}</button><a class="btn" href="/">${esc(t('Send another'))}</a><button class="btn quiet stop" id="undo" type="button">${esc(t('Withdraw and delete'))}</button></div><p class="err" role="alert"></p>`;
  if ($('invite')) $('invite').onclick = async () => { const d = { title: 'Carbon Updates Capture', text: t('I just put a place on the map in 3D. Film yours:'), url: `${location.origin}/` }; try { if (navigator.share) await navigator.share(d); else { await navigator.clipboard.writeText(`${d.text} ${d.url}`); $('invite').textContent = t('Copied'); } } catch { /* closed */ } };
  $('copy').onclick = async () => { try { await navigator.clipboard.writeText(link); $('copy').textContent = t('Copied'); } catch { prompt(t('Copy link'), link); } };
  $('undo').onclick = async () => { if (!confirm(t('Delete everything you sent for this capture? This cannot be undone.'))) return; try { await call(`/api/captures/${v.id}`, { method: 'DELETE', headers: auth() }); render({ ...v, status: 'withdrawn' }); } catch (e) { el.querySelector('.err').textContent = e.message; } };
  if (!done && !bad) timer = setTimeout(async () => { try { const n = await call(`/api/captures/${v.id}`, { headers: auth() }); if (JSON.stringify(n) !== JSON.stringify(view)) { const y = scrollY; render(n); scrollTo(0, y); } else progress(n); } catch { progress(v); } }, 15000);
}
const open = location.pathname.match(/^\/c\/([\w-]+)$/);
if (open) {
  cap = { id: open[1], token: location.hash.slice(1) || store.get(`cap:${open[1]}`) || '' };
  show(); call(`/api/captures/${cap.id}`, { headers: auth() }).then(render).catch((e) => { show('start'); $('start-err').textContent = e.message; cap = null; });
}
