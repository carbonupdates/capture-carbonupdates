// Fetches a file that another platform points to. Only ordinary public https addresses, never our own sites or a private network.
import { ALLOWED, extOf } from './meta.js';
const MAX_LINK = 2 * 1024 ** 3, NO_LENGTH = 25 * 1024 * 1024, HOPS = 6;
const BY_TYPE = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic', 'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/3gpp': '3gp', 'video/webm': 'webm', 'text/csv': 'csv' };
class Refused extends Error {}
const no = (m) => { throw new Refused(m); };
export { Refused };

/** A Google Drive sharing link opens a page. This is the address of the file behind it. */
export function direct(link) {
  let u; try { u = new URL(String(link || '').trim()); } catch { return no('That is not a full link.'); }
  if (!/^(drive|docs)\.google\.com$/.test(u.hostname)) return u;
  if (/\/folders\//.test(u.pathname)) no('That is a Google Drive folder. Share each file and send its own link.');
  const id = u.pathname.match(/\/file\/(?:u\/\d+\/)?d\/([\w-]{10,})/)?.[1] || u.searchParams.get('id');
  if (!id || !/^[\w-]{10,}$/.test(id)) no('That Google Drive link does not point to a file.');
  const d = new URL('https://drive.usercontent.google.com/download');
  d.searchParams.set('id', id); d.searchParams.set('export', 'download'); d.searchParams.set('confirm', 't');
  const key = u.searchParams.get('resourcekey'); if (key) d.searchParams.set('resourcekey', key);
  return d;
}
export function allowedUrl(u, dev = false) {
  if (dev && u.hostname === '127.0.0.1') return u; // tests only
  const h = u.hostname.toLowerCase();
  if (u.protocol !== 'https:') no('The link must start with https://.');
  if (u.port || u.username || u.password) no('The link must not carry a port or a password.');
  if (/^[\d.]+$/.test(h) || h.includes(':') || !h.includes('.') || /(^|\.)(localhost|local|internal|lan|home|arpa)\.?$/.test(h) || /(^|\.)carbonupdates\.com\.?$/.test(h)) no('Files cannot be fetched from that address.');
  return u;
}
const nameIn = (r) => {
  const d = r.headers.get('content-disposition') || '', star = d.match(/filename\*=(?:UTF-8'')?([^;]+)/i)?.[1];
  if (star) try { return decodeURIComponent(star.replace(/"/g, '')); } catch { /* use the plain one */ }
  return d.match(/filename="?([^";]+)"?/i)?.[1] || '';
};
/** Returns { name, size, body } with a type we accept, or throws Refused with a reason a person can act on. */
export async function open(link, wanted, dev) {
  let u = direct(link), r;
  for (let i = 0; ; i++) { // each step of a redirect is checked too
    allowedUrl(u, dev);
    r = await fetch(u, { redirect: 'manual', headers: { 'accept-encoding': 'identity', 'user-agent': 'CarbonUpdates/1.0' } }).catch(() => no('That link did not answer.'));
    if (![301, 302, 303, 307, 308].includes(r.status)) break;
    if (i >= HOPS) no('That link redirects too many times.');
    await r.body?.cancel(); u = new URL(r.headers.get('location') || '', u);
  }
  const bad = async (m) => { await r.body?.cancel(); no(m); };
  if (!r.ok) await bad(`That link answered with an error (${r.status}). Check that anyone with the link can open it.`);
  const type = (r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (type === 'text/html') await bad('That link opens a web page, not a file. Share it so that anyone with the link can view it.');
  let name = String(wanted || nameIn(r) || decodeURIComponentSafe(u.pathname.split('/').pop()) || 'file').slice(0, 170);
  if (!ALLOWED.includes(extOf(name)) && BY_TYPE[type]) name += `.${BY_TYPE[type]}`;
  if (!ALLOWED.includes(extOf(name))) await bad(`${name}: this type can't be used. Send photos, videos, .las/.laz/.ply scans, or .csv/.json readings.`);
  const len = Number(r.headers.get('content-length'));
  if (len > MAX_LINK) await bad(`${name}: files from a link can be up to 2 GB.`);
  if (len > 0) return { name, size: len, body: r.body };
  const parts = []; let n = 0; // the other side did not say how big it is, so only a small file is accepted
  for await (const c of r.body) { n += c.length; if (n > NO_LENGTH) no(`${name}: the link does not say how big the file is. Send the file itself instead.`); parts.push(c); }
  if (!n) no(`${name} is empty.`);
  return { name, size: n, body: new Blob(parts).stream() };
}
const decodeURIComponentSafe = (s) => { try { return decodeURIComponent(s || ''); } catch { return s; } };
