import { $, esc, call, day, clock, govName, size } from '/js/common.js';
const SRC = { phone: 'phone', drone: 'drone', lidar: 'LiDAR', cctv: 'fixed camera', sensor: 'sensor' };
let now = -1, viewer = null, items = [], span = [0, 1];
try {
  const p = await call(`/api/places/${location.pathname.split('/').pop()}`);
  document.title = `${p.name} | Capture`; $('name').textContent = p.name;
  const src = [...new Set(p.captures.flatMap((c) => c.sources))].map((s) => SRC[s]);
  $('where').textContent = `${govName(p.localGov) || 'Outside Nepal'}. ${p.captures.length} ${p.captures.length === 1 ? 'capture' : 'captures'} from ${src.join(', ')}.${p.approximate ? ' Position shown roughly.' : ''}`;
  // Every 3D model and picture on one line of time
  for (const c of p.captures) {
    for (const m of c.models) items.push({ at: c.takenAt, type: 'model', m, c });
    for (const x of c.pictures) items.push({ at: x.at, type: 'pic', x, c });
  }
  items.sort((a, b) => a.at - b.at);
  const charts = p.captures.flatMap((c) => c.readings.filter((r) => r.points.length > 1)), times = [...items.map((i) => i.at), ...charts.flatMap((r) => [r.points[0][0], r.points.at(-1)[0]])];
  span = [Math.min(...times), Math.max(...times)];
  const single = p.captures.flatMap((c) => c.readings.filter((r) => r.points.length === 1));
  if (items.length) {
    $('stage').hidden = false; $('rail').hidden = items.length < 2;
    const w = span[1] - span[0] || 1;
    $('rail').innerHTML = items.map((i, n) => `<button type="button" class="${i.type}" data-n="${n}" style="left:${((i.at - span[0]) / w) * 100}%" aria-label="${esc(i.type === 'model' ? '3D' : 'Photo')}, ${esc(clock(i.at))}" title="${esc(clock(i.at))}"></button>`).join('') + `<span>${esc(day(span[0]))}</span><span>${esc(day(span[1]))}</span>`;
    for (const b of $('rail').querySelectorAll('button')) b.onclick = () => select(+b.dataset.n);
    $('rail').onkeydown = (e) => { const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (!d) return; const n = Math.max(0, Math.min(items.length - 1, now + d)); select(n); $('rail').querySelector(`[data-n="${n}"]`).focus(); };
  }
  $('charts').innerHTML = charts.map((r, n) => chart(r, n)).join('') + single.map((r) => `<p><b>${esc(r.metric)}</b>: ${r.points[0][1]} ${esc(r.unit)}, ${esc(clock(r.points[0][0]))}</p>`).join('');
  const last = items.findLastIndex((i) => i.type === 'model');
  if (items.length) select(last >= 0 ? last : items.length - 1);
} catch (e) { $('name').textContent = 'Not on the map'; $('where').textContent = e.message; }
async function select(n) {
  now = n; const i = items[n];
  for (const b of $('rail').querySelectorAll('button')) b.setAttribute('aria-pressed', +b.dataset.n === n);
  const x = ((i.at - span[0]) / (span[1] - span[0] || 1)) * 1000; for (const c of document.querySelectorAll('.cursor')) { c.setAttribute('x1', x); c.setAttribute('x2', x); }
  const by = i.c.sources.filter((s) => (i.type === 'pic' && i.x.still ? s === 'cctv' : i.m?.recipe === 'pointcloud' ? s === 'lidar' : ['phone', 'drone'].includes(s))).map((s) => SRC[s]).join(' and ');
  $('cap').textContent = `${i.type === 'pic' ? clock(i.at) : day(i.at)}, from ${by || 'photos'}`;
  $('gl').hidden = i.type !== 'model'; $('pic').hidden = i.type !== 'pic';
  if (i.type === 'pic') { $('pic').src = i.x.url; $('pic').alt = `${$('name').textContent}, ${clock(i.at)}`; return; }
  const text = $('cap').textContent; $('cap').textContent = `Loading 3D (${size(i.m.size)})…`;
  try { const { openModel } = await import('/js/model.js'); viewer ||= openModel($('gl')); await viewer.load(i.m.url, i.m.type, i.m.stats); if (now === n) { $('cap').textContent = text; document.body.dataset.ready = '1'; } }
  catch (e) { console.error(e); if (now === n) $('cap').textContent = 'This device could not open the 3D view. Try a newer browser.'; }
}
function chart(r) {
  const v = r.points.map((p) => p[1]), lo = Math.min(...v), hi = Math.max(...v), pad = (hi - lo || Math.abs(hi) || 1) * 0.08, w = span[1] - span[0] || 1, y = (a) => 190 - ((a - lo + pad) / (hi - lo + 2 * pad)) * 190;
  const f = (a) => +a.toPrecision(4);
  return `<div class="sheet chart"><h3>${esc(r.metric)}${r.unit ? ` (${esc(r.unit)})` : ''}, now ${f(v.at(-1))}</h3><div class="ax"><span>${f(hi)}</span><span>${f(lo)}</span></div><svg viewBox="0 0 1000 190" preserveAspectRatio="none" role="img" aria-label="${esc(r.metric)} from ${f(lo)} to ${f(hi)} ${esc(r.unit)}"><path d="M${r.points.map((p) => `${(((p[0] - span[0]) / w) * 1000).toFixed(1)} ${y(p[1]).toFixed(1)}`).join('L')}"/><line class="cursor" x1="-9" x2="-9" y1="0" y2="190"/></svg></div>`;
}
