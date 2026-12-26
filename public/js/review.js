import { $, esc, call, day, clock, size, govName, pinMap } from '/js/common.js';
const S = { get key() { return sessionStorage.getItem('rk') || ''; }, get who() { return sessionStorage.getItem('rw') || ''; } };
const H = () => ({ authorization: `Bearer ${S.key}` });
const TABS = [['todo', 'To check', (c) => ['in_review', 'final_check'].includes(c.status) || (c.status === 'published' && c.held)], ['work', 'In progress', (c) => ['queued', 'processing', 'needs_info', 'failed'].includes(c.status)], ['live', 'On the map', (c) => c.status === 'published'], ['no', 'Rejected', (c) => c.status === 'rejected']];
const NAME = { in_review: 'First check', final_check: 'Last check', queued: 'Waiting for a helper', processing: 'Processing', needs_info: 'Waiting for the sender', failed: 'Processing failed', published: 'On the map', rejected: 'Rejected' };
let tab = 'todo', caps = [], open = null, urls = [], viewer = null;
$('login').onsubmit = (e) => { e.preventDefault(); if (!$('who').value.trim()) { $('login-err').textContent = 'Give your name, so the record shows who decided.'; return; } sessionStorage.setItem('rk', $('key').value.trim()); sessionStorage.setItem('rw', $('who').value.trim()); load(); };
$('out').onclick = () => { sessionStorage.clear(); location.reload(); };
async function load() {
  try {
    const q = await call('/api/review/queue', { headers: H() }); caps = q.captures;
    $('login').hidden = true; $('desk').hidden = false; $('out').hidden = false;
    $('helper').textContent = q.helperSeen ? `Processing helper last seen ${clock(q.helperSeen)}` : 'No processing helper has connected yet';
    list();
  } catch (e) { $('login').hidden = false; $('desk').hidden = true; if (S.key) $('login-err').textContent = e.message; }
}
function list() {
  $('tabs').innerHTML = TABS.map(([id, n, f]) => `<button class="btn" data-t="${id}" aria-pressed="${id === tab}">${n} (${caps.filter(f).length})</button>`).join('');
  for (const b of $('tabs').children) b.onclick = () => { tab = b.dataset.t; list(); };
  const rows = caps.filter(TABS.find((x) => x[0] === tab)[2]);
  $('list').innerHTML = rows.map((c) => `<li><button data-id="${c.id}" aria-current="${c.id === open}"><b>${esc(c.title || 'Untitled')}</b><span class="soft">${esc(NAME[c.status])}${c.held ? `, ${c.held} stills to check` : ''}<br>${esc(govName(c.localGov) || 'No local government')}<br>${esc(c.sources.join(', '))}</span></button></li>`).join('') || '<li style="padding:14px 8px">Nothing here.</li>';
  for (const b of $('list').querySelectorAll('button')) b.onclick = () => pick(b.dataset.id);
}
const blob = async (path) => { const r = await fetch(path, { headers: H() }); if (!r.ok) throw new Error('Could not load it.'); const u = URL.createObjectURL(await r.blob()); urls.push(u); return u; };
async function pick(id) {
  open = id; list(); urls.splice(0).forEach(URL.revokeObjectURL); viewer?.stop(); viewer = null;
  let c; try { c = await call(`/api/review/captures/${id}`, { headers: H() }); } catch (e) { $('panel').innerHTML = `<p class="err">${esc(e.message)}</p>`; return; }
  const held = c.files.filter((f) => f.status === 'held'), pics = (c.status === 'published' && held.length ? held : c.files).filter((f) => f.status !== 'excluded' && (f.kind === 'image' || f.kind === 'frame')).slice(0, 48), vids = c.files.filter((f) => f.kind === 'video'), out = c.files.filter((f) => f.status === 'excluded');
  const first = c.status === 'in_review', last = c.status === 'final_check';
  $('panel').innerHTML = `<div class="sheet"><div><h2>${esc(c.title || 'Untitled')}</h2><p class="soft">${esc(NAME[c.status])}</p></div>
    <dl class="facts"><dt>Local government</dt><dd>${esc(govName(c.localGov) || 'Outside Nepal')}</dd><dt>Recorded</dt><dd>${esc(day(c.takenAt))}</dd><dt>Position from</dt><dd>${esc({ file: 'the files', device: 'the phone, while recording', person: 'the sender’s pin', reviewer: 'a reviewer' }[c.locatedBy] || 'unknown')}${c.privatePlace ? ' (shown roughly)' : ''}</dd><dt>Source</dt><dd>${esc(c.sources.join(', '))}</dd><dt>Contact</dt><dd>${esc(c.contact)}</dd><dt>Files</dt><dd>${c.files.length}, ${size(c.files.reduce((a, f) => a + f.size, 0))}${out.length ? `, ${out.length} left out by the sender` : ''}</dd><dt>Will become</dt><dd>${esc(c.makes.map((m) => ({ splat: '3D scene', pointcloud: '3D scan', frames: 'stills' }[m])).join(', ') || 'published as it is')}</dd></dl>
    ${c.note ? `<p>${esc(c.note)}</p>` : ''}${c.reviewNote ? `<p class="err">${esc(c.reviewNote)}</p>` : ''}
    ${c.jobs.some((j) => j.status === 'done' && j.output_size) ? `<div><div class="row" id="models" style="margin-bottom:8px">${c.jobs.filter((j) => j.status === 'done' && j.output_size).map((j) => `<button class="btn" data-m="${j.id}">Open ${j.recipe === 'splat' ? '3D scene' : '3D scan'} (${size(j.output_size)})</button>`).join('')}</div><canvas id="view3d" hidden></canvas></div>` : ''}
    ${c.jobs.length ? `<p class="soft">${c.jobs.map((j) => `${esc(j.recipe)}: ${esc(j.status)} ${esc(j.step || j.error || '')}`).join('<br>')}</p>` : ''}
    <div class="media" id="media"></div>
    ${c.readings.map((s) => `<p><b>${esc(s.metric)}</b>: ${s.points.length} readings, ${esc(clock(s.points[0][0]))} to ${esc(clock(s.points.at(-1)[0]))}, last ${s.points.at(-1)[1]} ${esc(s.unit)}</p>`).join('')}
    <div class="map" id="rmap"></div>${first || last ? '<button class="btn" id="move" disabled>Move the pin here</button>' : ''}
    ${first ? `<label class="field"><span>Place</span><select id="place"><option value="">New place</option>${c.nearby.map((p) => `<option value="${p.id}"${p.id === c.placeId ? ' selected' : ''}>Same as ${esc(p.name)} (${p.metres} m)</option>`).join('')}</select><small>“Same as” adds this as a new date. That is what makes 4D.</small></label><label class="field"><span>Name on the map</span><input type="text" id="ttl" maxlength="120" value="${esc(c.title)}"></label><label class="tick"><input type="checkbox" id="prv"${c.privatePlace ? ' checked' : ''}><span>Private home or sensitive place: show only its rough position</span></label>` : ''}
    ${['in_review', 'final_check', 'failed', 'needs_info'].includes(c.status) ? '<label class="field"><span>Note to the sender (needed to reject)</span><input type="text" id="note" maxlength="500"></label>' : ''}
    <div class="row">${first ? `<button class="btn main" data-a="approve">${c.makes.length ? 'Approve and process' : 'Approve and publish'}</button>` : ''}${last ? '<button class="btn main" data-a="publish">Publish</button>' : ''}${c.status === 'failed' || (last && c.jobs.some((j) => j.status === 'failed')) ? '<button class="btn" data-a="retry">Process again</button>' : ''}${c.status === 'published' && held.length ? `<button class="btn main" data-a="stills">Publish the ticked stills, delete the rest</button>` : ''}${c.status === 'published' ? `<a class="btn" href="/place/${c.placeId}" target="_blank" rel="noopener">Open the public page</a><button class="btn stop" data-a="unpublish">Take off the map</button>` : ''}${['in_review', 'final_check', 'failed', 'needs_info'].includes(c.status) ? '<button class="btn stop" data-a="reject">Reject</button>' : ''}<p class="err" id="act-err" role="alert"></p></div>
    <details><summary>History</summary>${c.events.map((e) => `<p class="soft">${esc(clock(e.at))}: ${esc(e.actor)} ${esc(e.action)} ${esc(e.detail)}</p>`).join('')}</details></div>`;
  let moved = null;
  if (c.lat != null || first) pinMap($('rmap'), c.lat != null ? c : null, (p) => { moved = p; if ($('move')) $('move').disabled = false; });
  if ($('move')) $('move').onclick = () => act('move', { position: moved });
  const act = async (action, extra = {}) => { $('act-err').textContent = ''; try { await call(`/api/review/captures/${id}`, { method: 'POST', headers: H(), body: { action, reviewer: S.who, note: $('note')?.value || '', ...extra } }); await load(); await pick(id); } catch (e) { $('act-err').textContent = e.message; } };
  for (const b of $('panel').querySelectorAll('[data-a]')) b.onclick = () => act(b.dataset.a, b.dataset.a === 'approve' ? { placeId: $('place').value, title: $('ttl').value, privatePlace: $('prv').checked } : b.dataset.a === 'stills' ? { seen: [...loaded], keep: [...$('media').querySelectorAll('input:checked')].map((i) => i.value) } : {});
  for (const b of $('panel').querySelectorAll('[data-m]')) b.onclick = async () => { b.disabled = true; try { const { openModel } = await import('/js/model.js'); $('view3d').hidden = false; viewer?.stop(); viewer = openModel($('view3d')); await viewer.load(await blob(`/api/review/model/${b.dataset.m}`), 'ply'); } catch (e) { $('act-err').textContent = e.message; } b.disabled = false; };
  const loaded = new Set();
  for (const f of [...vids.slice(0, 4), ...pics]) {
    const g = document.createElement('figure'), big = f.kind === 'video' && f.size > 300e6;
    g.innerHTML = big ? `<p>${esc(f.name)}: ${size(f.size)}, too large to preview</p>` : `<${f.kind === 'video' ? 'video controls muted' : 'img alt=""'}>${f.kind === 'video' ? '</video>' : ''}<figcaption>${f.status === 'held' ? `<label><input type="checkbox" value="${f.id}" checked> ${esc(clock(f.taken_at))}</label>` : esc(f.name)}</figcaption>`;
    $('media').append(g);
    if (!big) blob(`/api/review/file/${f.id}`).then((u) => { if (open !== id) return; const el = g.querySelector('img,video'); el.onload = () => loaded.add(f.id); el.src = u; }).catch(() => {});
  }
}
if (S.key) load();
