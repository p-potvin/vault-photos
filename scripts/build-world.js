'use strict';
// Builds renderer/world-110m.js, the Places map's world outline, from Natural Earth's 1:110m countries
// (public domain, naturalearthdata.com; GeoJSON in nvkelso/natural-earth-vector, geojson/ne_110m_admin_0_countries.geojson).
//
//   node scripts/build-world.js <ne_110m_admin_0_countries.geojson>
//
// Equirectangular, so a position maps linearly: x = (lon + 180) * 10, y = (90 - lat) * 10 on a 3600 x 1800 box
// (0.1 degree steps, about 11 km: finer than the 1:110m outline itself). Each country keeps its ISO code (shading the
// countries with photos) and one SVG path with relative moves. Run once; the output is checked in, the app makes no
// network call.

const fs = require('node:fs');
const path = require('node:path');

const SCALE = 10;
const source = process.argv[2];
if (!source) { console.error('usage: node scripts/build-world.js <ne_110m_admin_0_countries.geojson>'); process.exit(2); }
const geo = JSON.parse(fs.readFileSync(source, 'utf8'));

const px = ([lon, lat]) => [Math.round((lon + 180) * SCALE), Math.round((90 - lat) * SCALE)];

function ringPath(ring) {
    const pts = [];
    for (const p of ring.map(px)) {
        const last = pts[pts.length - 1];
        if (!last || last[0] !== p[0] || last[1] !== p[1]) pts.push(p);
    }
    if (pts.length > 1 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1]) pts.pop();
    if (pts.length < 3) return '';
    let d = `M${pts[0][0]} ${pts[0][1]}l`;
    const steps = [];
    for (let i = 1; i < pts.length; i++) steps.push(`${pts[i][0] - pts[i - 1][0]} ${pts[i][1] - pts[i - 1][1]}`);
    d += steps.join(' ').replace(/ -/g, '-');
    return `${d}z`;
}

const countries = [];
for (const f of geo.features) {
    const p = f.properties || {};
    const iso = [p.ISO_A2_EH, p.ISO_A2, p.WB_A2].find(v => v && v !== '-99') || '';
    const polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
    const d = polys.flatMap(poly => poly.map(ringPath)).filter(Boolean).join('');
    if (d) countries.push({ iso, name: p.NAME_EN || p.NAME || p.ADMIN || '', d });
}
countries.sort((a, b) => a.iso.localeCompare(b.iso));

const out = `'use strict';
// Natural Earth 1:110m countries (public domain, naturalearthdata.com), built by scripts/build-world.js.
// Equirectangular: x = (lon + 180) * ${SCALE}, y = (90 - lat) * ${SCALE}, on a ${360 * SCALE} x ${180 * SCALE} box.
window.WORLD_110M = ${JSON.stringify({ scale: SCALE, width: 360 * SCALE, height: 180 * SCALE, countries })};
`;
const target = path.join(__dirname, '..', 'renderer', 'world-110m.js');
fs.writeFileSync(target, out);
console.log(`${countries.length} countries, ${(out.length / 1024).toFixed(0)} KB -> ${target}`);
