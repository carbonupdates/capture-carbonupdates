export const $ = (id) => document.getElementById(id);
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const store = { get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } }, del(k) { try { localStorage.removeItem(k); } catch { /* private mode */ } } };
export async function call(path, { method = 'GET', body, headers = {}, raw } = {}) {
  let r;
  try { r = await fetch(path, { method, headers: { ...(body && !raw ? { 'content-type': 'application/json' } : {}), ...headers }, body: raw ? body : body ? JSON.stringify(body) : undefined }); }
  catch { throw Object.assign(new Error('No connection. Check your internet and try again.'), { offline: true }); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || 'That did not work. Try again.'), { status: r.status });
  return j;
}
export const size = (n) => (n > 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n > 1e6 ? `${Math.round(n / 1e6)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);
export const day = (t, lang = 'en') => (t ? new Date(t).toLocaleDateString(lang === 'ne' ? 'ne-NP' : 'en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kathmandu' }) : '');
export const clock = (t) => new Date(t).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kathmandu' });
export const govName = (g, lang) => (g ? (lang === 'ne' ? g.ne : `${g.name} ${g.type}`) + `, ${g.district}` : '');
/** A map with one pin the person can move by tapping. */
export function pinMap(el, start, onMove) {
  const L = window.L, m = L.map(el, { zoomControl: true }).setView(start ? [start.lat, start.lng] : [28.3, 84.1], start ? 17 : 7);
  const sat = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, attribution: 'Imagery © Esri and partners' });
  const osm = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap contributors' });
  (start ? sat : osm).addTo(m);
  L.control.layers({ Satellite: sat, Map: osm }).addTo(m);
  const icon = L.divIcon({ className: '', iconSize: [30, 40], iconAnchor: [15, 39], html: '<svg viewBox="0 0 30 40" width="30" height="40"><path d="M15 39C9 28 2 22 2 14a13 13 0 0 1 26 0c0 8-7 14-13 25Z" fill="#f5ab1b" stroke="#0f2a1d" stroke-width="2"/><circle cx="15" cy="14" r="5" fill="#0f2a1d"/></svg>' });
  let mark = null;
  const put = (p, move) => { if (mark) mark.setLatLng(p); else { mark = L.marker(p, { icon, draggable: true }).addTo(m); mark.on('dragend', () => onMove({ lat: mark.getLatLng().lat, lng: mark.getLatLng().lng })); } if (move) m.setView(p, Math.max(m.getZoom(), 17)); };
  if (start) put([start.lat, start.lng]);
  m.on('click', (e) => { put(e.latlng); onMove({ lat: e.latlng.lat, lng: e.latlng.lng }); });
  setTimeout(() => m.invalidateSize(), 60);
  return { set: (p) => { put([p.lat, p.lng], true); onMove(p); }, map: m };
}
export const here = () => new Promise((ok, no) => (navigator.geolocation ? navigator.geolocation.getCurrentPosition((p) => ok({ lat: p.coords.latitude, lng: p.coords.longitude }), () => no(new Error('This device did not share its location. Tap the map instead.')), { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 }) : no(new Error('This device has no location. Tap the map instead.'))));
