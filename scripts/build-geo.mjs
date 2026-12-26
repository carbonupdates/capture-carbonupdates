// Builds src/geo/localgov.json (753 local governments) from the boundary files in the world-carbonupdates repo (OCHA COD-AB Nepal, Survey Department).
//   node scripts/build-geo.mjs ../world-carbonupdates
import { readFileSync, writeFileSync } from 'node:fs';
const dir = `${process.argv[2] || '../world-carbonupdates'}/public/geo/climate-finance-nepal`;
const read = (f) => JSON.parse(readFileSync(`${dir}/${f}.json`));
const units = read('units').units, shapes = new Map(read('local').shapes.map((s) => [s.id, s.p]));
const name = (level) => new Map(units[level].map((u) => [u.id, u.name]));
const prov = name('province'), dist = name('district');
const out = units.local.map((u) => {
  const p = shapes.get(u.id);
  const pts = p.flatMap((poly) => poly[0]);
  const xs = pts.map((q) => q[0]), ys = pts.map((q) => q[1]);
  return { id: u.id, name: u.name, ne: u.name_ne, type: u.type,
    district: dist.get(u.id.slice(0, 6)) || '', province: prov.get(u.id.slice(0, 4)) || '',
    b: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], p };
});
writeFileSync('src/geo/localgov.json', JSON.stringify(out));
console.log(out.length, 'local governments;', out.filter((o) => !o.district || !o.province).length, 'without district/province');
