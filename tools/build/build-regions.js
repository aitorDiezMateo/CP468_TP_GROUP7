// Builds the data for the map regions:
//   data/instances/<Name>_<N>colours.json CSP input (regions, edges, colours) sent to the webhook
//   data/geo/<name>.geo.json             simplified polygons used by the HTML visualization
//
// Usage: node tools/build/build-regions.js
// Sources: mledoze/countries (land borders), datasets/geo-countries (polygons),
//          rowanhogan/australian-states (Australian states).
const fs = require('fs');
const path = require('path');

const { ROOT, INSTANCES_DIR, GEO_DIR } = require('../lib/paths');

async function getJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(url + ' -> HTTP ' + res.status);
  return res.json();
}

// ---- geometry helpers -------------------------------------------------------

function shoelace(ring) {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const [x0, y0] = ring[i];
    const [x1, y1] = ring[i + 1];
    const f = x0 * y1 - x1 * y0;
    a += f;
    cx += (x0 + x1) * f;
    cy += (y0 + y1) * f;
  }
  a /= 2;
  return a === 0 ? { area: 0, centroid: ring[0] } : { area: Math.abs(a), centroid: [cx / (6 * a), cy / (6 * a)] };
}

function bbox(ring) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of ring) {
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  }
  return [x0, y0, x1, y1];
}

const round2 = (v) => Math.round(v * 100) / 100;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// Radial-distance decimation. Falls back to the plain ring when too little is left.
function simplifyRing(ring, tol) {
  const out = [ring[0]];
  for (let i = 1; i < ring.length - 1; i++) {
    const p = out[out.length - 1];
    if (Math.hypot(ring[i][0] - p[0], ring[i][1] - p[1]) >= tol) out.push(ring[i]);
  }
  out.push(ring[0]);
  const result = out.length >= 4 ? out : ring;
  return result.map(([x, y]) => [round2(x), round2(y)]);
}

// features: [{ code, name, rings: [[lon,lat]...] (outer rings only) }]
// Returns the compact dataset the visualization reads.
function buildDataset({ title, lat0, view, fontDiv, tol, features }) {
  const K = Math.cos(lat0 * Math.PI / 180);
  const [vx0, vy0, vx1, vy1] = view;
  const margin = 3;
  const viewArea = (vx1 - vx0) * K * (vy1 - vy0);
  const minLabelArea = viewArea * 0.0007;

  const out = [];
  for (const f of features) {
    const kept = [];
    for (const ring of f.rings) {
      const [x0, y0, x1, y1] = bbox(ring);
      if (x1 < vx0 || x0 > vx1 || y1 < vy0 || y0 > vy1) continue; // entirely outside the view
      kept.push(ring);
    }
    if (!kept.length) continue;

    kept.sort((a, b) => shoelace(b).area - shoelace(a).area);
    const rings = kept
      .filter((r, i) => i === 0 || shoelace(r).area >= 0.02) // always keep the main ring, drop specks
      .map(r => simplifyRing(r, tol))
      .map(r => r.map(([x, y]) => [round2(clamp(x, vx0 - margin, vx1 + margin)), round2(clamp(y, vy0 - margin, vy1 + margin))]));

    // label position: centroid of the main ring clipped to the view
    let label = null;
    if (f.code) {
      const clipped = rings[0].map(([x, y]) => [clamp(x, vx0, vx1), clamp(y, vy0, vy1)]);
      const { area, centroid } = shoelace(clipped);
      if (area * K >= minLabelArea) label = [round2(centroid[0]), round2(centroid[1])];
    }
    out.push({ code: f.code, name: f.name, rings, label });
  }
  return { title, lat0, view, fontDiv, features: out };
}

function writeJson(file, obj, pretty) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, pretty ? JSON.stringify(obj, null, 2) + '\n' : JSON.stringify(obj));
  console.log('wrote', path.relative(ROOT, file), fs.statSync(file).size + ' bytes');
}

function outerRings(geometry) {
  const polys = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
  return polys.map(p => p[0]);
}

// ---- Australia --------------------------------------------------------------

async function buildAustralia() {
  const geo = await getJson('https://raw.githubusercontent.com/rowanhogan/australian-states/master/states.min.geojson');
  const CODE = {
    'New South Wales': 'NSW', 'Victoria': 'V', 'Queensland': 'Q', 'South Australia': 'SA',
    'Western Australia': 'WA', 'Tasmania': 'T', 'Northern Territory': 'NT'
  };
  const features = geo.features.map(f => ({
    code: CODE[f.properties.STATE_NAME] || null, // ACT is drawn but is not part of the CSP
    name: f.properties.STATE_NAME,
    rings: outerRings(f.geometry)
  }));
  const dataset = buildDataset({
    title: 'Australia', lat0: -26, view: [112, -44.5, 154.5, -9.5], fontDiv: 45, tol: 0.04, features
  });
  writeJson(path.join(GEO_DIR, 'australia.geo.json'), dataset);
}

// ---- Countries (Europe, Africa, South America) -------------------------------

let worldCache = null;
let countriesCache = null;

async function sources() {
  if (!countriesCache) {
    countriesCache = await getJson('https://raw.githubusercontent.com/mledoze/countries/master/countries.json');
    worldCache = await getJson('https://raw.githubusercontent.com/datasets/geo-countries/main/data/countries.geojson');
  }
  return { countries: countriesCache, world: worldCache };
}

// pieces: polygons that Natural Earth lists separately but belong to a CSP region ({ name: code })
async function buildCountries({ name, file, filter, pieces, view, lat0, fontDiv, tol, colourVariants }) {
  const { countries, world } = await sources();

  const members = countries.filter(filter);
  const codes = new Set(members.map(c => c.cca3));

  // Land borders between two member states only (neighbours outside the set are dropped)
  const edgeSet = new Set();
  for (const c of members) {
    for (const b of c.borders || []) {
      if (!codes.has(b)) continue;
      edgeSet.add([c.cca3, b].sort().join('|'));
    }
  }
  const edges = [...edgeSet].sort().map(e => e.split('|'));
  const regions = [...codes].sort();

  const features = world.features.map(f => {
    const iso = f.properties['ISO3166-1-Alpha-3'];
    const pname = f.properties.name;
    let code = null;
    if (codes.has(iso)) code = iso;
    else if (pieces[pname]) code = pieces[pname];
    return { code, name: pname, rings: outerRings(f.geometry) };
  });

  const dataset = buildDataset({ title: name, lat0, view, fontDiv, tol, features });
  writeJson(path.join(GEO_DIR, file + '.geo.json'), dataset);

  const missing = regions.filter(r => !dataset.features.some(f => f.code === r));
  if (missing.length) console.warn('WARNING: no polygon for', missing.join(', '));

  const base = { regions, edges, seed: 42, budget: 200, maxAttempts: 5 };
  const palette = ['Red', 'Green', 'Blue', 'Yellow'];
  for (const n of colourVariants) {
    writeJson(path.join(INSTANCES_DIR, name.replace(/\s/g, '') + '_' + n + 'colours.json'),
      { ...base, colors: palette.slice(0, n) }, true);
  }
  console.log(name + ':', regions.length, 'regions,', edges.length, 'borders');
}

async function buildEurope() {
  await buildCountries({
    name: 'Europe', file: 'europe',
    // Independent European states plus Kosovo (listed as UNK, independent = null)
    filter: c => c.region === 'Europe' && (c.independent || c.cca3 === 'UNK'),
    // Natural Earth splits Cyprus and lists Kosovo without an ISO code
    pieces: {
      'Kosovo': 'UNK', 'Northern Cyprus': 'CYP', 'Cyprus No Mans Area': 'CYP',
      'Akrotiri Sovereign Base Area': 'CYP', 'Dhekelia Sovereign Base Area': 'CYP'
    },
    view: [-25, 33.5, 45, 72], lat0: 52, fontDiv: 75, tol: 0.1, colourVariants: [4, 3]
  });
}

async function buildAfrica() {
  await buildCountries({
    name: 'Africa', file: 'africa',
    filter: c => c.region === 'Africa' && c.independent,
    pieces: { 'Somaliland': 'SOM' },
    view: [-26, -36, 58, 38], lat0: 0, fontDiv: 80, tol: 0.15, colourVariants: [4, 3]
  });
}

async function buildSouthAmerica() {
  await buildCountries({
    name: 'South America', file: 'south-america',
    filter: c => c.subregion === 'South America' && c.independent,
    pieces: {},
    view: [-83, -57, -33, 14], lat0: -22, fontDiv: 40, tol: 0.15, colourVariants: [4, 3]
  });
}

(async () => {
  await buildAustralia();
  await buildEurope();
  await buildAfrica();
  await buildSouthAmerica();
})().catch(e => { console.error(e); process.exit(1); });
