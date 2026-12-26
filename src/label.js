// Turns what the files say into labels (where, which local government, when, what device),
// and lists the questions a person must answer when the files disagree or say nothing.
import UNITS from './geo/localgov.json' with { type: 'json' };

const R = 6371000, rad = Math.PI / 180;
export function metres(a, b) {
  const s = Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}
const inRing = (x, y, r) => {
  let c = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [a, b] = r[i], [p, q] = r[j];
    if ((b > y) !== (q > y) && x < ((p - a) * (y - b)) / (q - b) + a) c = !c;
  }
  return c;
};
const inUnit = (u, lat, lng) => u.p.some((poly) => inRing(lng, lat, poly[0]) && !poly.slice(1).some((h) => inRing(lng, lat, h)));
function edgeDistance(u, lat, lng) {
  const kx = 111320 * Math.cos(lat * rad), ky = 110574;
  let best = Infinity;
  for (const poly of u.p) for (const r of poly) for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const ax = (r[j][0] - lng) * kx, ay = (r[j][1] - lat) * ky, dx = (r[i][0] - lng) * kx - ax, dy = (r[i][1] - lat) * ky - ay;
    const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
  }
  return best;
}
const brief = (u) => (u ? { id: u.id, name: u.name, ne: u.ne, type: u.type, district: u.district, province: u.province } : null);
export const unitById = (id) => brief(UNITS.find((u) => u.id === id));
/** The local government at a point, plus any other within `near` metres (the boundary lines are simplified). */
export function localGov(lat, lng, near = 150) {
  const pad = 0.003;
  const c = UNITS.filter((u) => lng >= u.b[0] - pad && lng <= u.b[2] + pad && lat >= u.b[1] - pad && lat <= u.b[3] + pad);
  const at = c.find((u) => inUnit(u, lat, lng)) || null;
  return { unit: brief(at), neighbours: c.filter((u) => u !== at && edgeDistance(u, lat, lng) < near).map(brief) };
}

const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
const km = (m) => (m < 950 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(m < 9500 ? 1 : 0)} km`);

/**
 * files:   [{ id, name, kind, source, lat, lng, taken_at }]
 * given:   { lat, lng, live }  position the person's device or pin gave; live = recorded just now
 * answers: { source, spread, conflict, location:{lat,lng}, border, outside, date, place }
 * nearby:  published places near the final point → [{ id, name, metres }]
 */
export function label({ files, given, answers = {}, now = Date.now() }) {
  const issues = [];
  const use = files.filter((f) => f.status !== 'excluded');
  const sourceOf = (f) => f.source || answers.source || null;

  const unsure = use.filter((f) => !f.source);
  if (unsure.length && !answers.source) {
    issues.push({ id: 'source', files: unsure.map((f) => f.name).slice(0, 3), options: ['phone', 'drone', 'cctv'] });
  }

  // Where
  const pts = use.filter((f) => f.lat != null);
  let point = null, by = null, exclude = [];
  if (answers.location) { point = answers.location; by = 'person'; }
  else {
    let main = null;
    if (pts.length) {
      main = { lat: median(pts.map((f) => f.lat)), lng: median(pts.map((f) => f.lng)) };
      const far = pts.filter((f) => metres(main, f) > 1000);
      if (far.length) {
        if (!answers.spread) issues.push({ id: 'spread', distance: km(Math.max(...far.map((f) => metres(main, f)))), count: far.length, options: ['one', 'trim'] });
        if (answers.spread === 'trim') exclude = far.map((f) => f.id);
      }
    }
    if (main && given && metres(main, given) > 500 && !given.live) {
      if (!answers.conflict) issues.push({ id: 'conflict', distance: km(metres(main, given)), file: main, pin: { lat: given.lat, lng: given.lng }, options: ['file', 'pin'] });
      [point, by] = answers.conflict === 'pin' ? [given, 'person'] : [main, 'file'];
    } else if (main) [point, by] = [main, 'file'];
    else if (given) [point, by] = [given, given.live ? 'device' : 'person'];
  }
  if (!point) issues.push({ id: 'location' });

  // Which local government
  let unit = null;
  if (point) {
    const g = localGov(point.lat, point.lng);
    unit = g.unit;
    if (!unit && !g.neighbours.length) {
      if (answers.outside !== 'yes') issues.push({ id: 'outside', options: ['yes', 'move'] });
    } else if (g.neighbours.length) {
      const opts = [unit, ...g.neighbours].filter(Boolean);
      const pick = opts.find((o) => o.id === answers.border);
      if (pick) unit = pick;
      else issues.push({ id: 'border', options: opts });
    }
  }

  // When
  // A sensor table runs to its last reading, so it only dates a capture that has nothing else.
  const seen = use.filter((f) => f.kind !== 'table' && f.taken_at);
  const times = (seen.length ? seen : use).map((f) => f.taken_at).filter(Boolean);
  let takenAt = answers.date || (times.length ? median(times) : null), takenBy = answers.date ? 'person' : 'file';
  if (!takenAt && given?.live) [takenAt, takenBy] = [now, 'device'];
  if (!takenAt) issues.push({ id: 'date' });

  return { point: point && { lat: point.lat, lng: point.lng }, by, unit, takenAt, takenBy, issues, exclude,
    sources: [...new Set(use.map(sourceOf).filter(Boolean))].sort() };
}

export const MIN_PHOTOS = 30;
/** Which backend work these files need. Photos too few for 3D stay as dated photos; sensor tables need no job. */
export function recipes(files) {
  const seen = files.filter((f) => ['phone', 'drone'].includes(f.source) && f.status !== 'excluded');
  const out = [];
  if (seen.some((f) => f.kind === 'video') || seen.filter((f) => f.kind === 'image').length >= MIN_PHOTOS) out.push('splat');
  if (files.some((f) => f.kind === 'lidar' && f.status !== 'excluded')) out.push('pointcloud');
  if (files.some((f) => f.source === 'cctv' && f.kind === 'video' && f.status !== 'excluded')) out.push('frames');
  return out;
}
