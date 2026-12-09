// Generates synthetic planar CSP instances: Delaunay triangulations of random points.
// A triangulation is planar, so it is always 4-colourable, and it is dense (about 3n edges),
// which makes it a hard-but-solvable test for naive backtracking. They are NOT real maps.
//
// Usage: node tools/build/build-synthetic.js
const fs = require('fs');
const path = require('path');

const { ROOT, SYNTHETIC_DIR: OUT_DIR } = require('../lib/paths');

function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) | 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Bowyer-Watson Delaunay triangulation, O(n^2): fine for a few hundred points.
function delaunayEdges(points) {
  const n = points.length;
  const pts = [...points, [-1e4, -1e4], [1e4, -1e4], [0, 1e4]]; // super triangle
  let tris = [[n, n + 1, n + 2]];

  const circum = (a, b, c) => {
    const [ax, ay] = pts[a], [bx, by] = pts[b], [cx, cy] = pts[c];
    const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
    const ux = ((ax * ax + ay * ay) * (by - cy) + (bx * bx + by * by) * (cy - ay) + (cx * cx + cy * cy) * (ay - by)) / d;
    const uy = ((ax * ax + ay * ay) * (cx - bx) + (bx * bx + by * by) * (ax - cx) + (cx * cx + cy * cy) * (bx - ax)) / d;
    return { ux, uy, r2: (ax - ux) ** 2 + (ay - uy) ** 2 };
  };

  for (let i = 0; i < n; i++) {
    const [px, py] = pts[i];
    const bad = [];
    const keep = [];
    for (const t of tris) {
      const c = circum(...t);
      ((px - c.ux) ** 2 + (py - c.uy) ** 2 < c.r2 ? bad : keep).push(t);
    }
    const count = new Map();
    for (const [a, b, c] of bad) {
      for (const [u, v] of [[a, b], [b, c], [c, a]]) {
        const k = Math.min(u, v) + '|' + Math.max(u, v);
        count.set(k, (count.get(k) ?? 0) + 1);
      }
    }
    tris = keep;
    for (const [k, c] of count) {
      if (c !== 1) continue; // shared edges are interior to the hole
      const [u, v] = k.split('|').map(Number);
      tris.push([u, v, i]);
    }
  }

  const edges = new Set();
  for (const [a, b, c] of tris) {
    for (const [u, v] of [[a, b], [b, c], [c, a]]) {
      if (u < n && v < n) edges.add(Math.min(u, v) + '|' + Math.max(u, v));
    }
  }
  return [...edges].map(e => e.split('|').map(Number));
}

fs.mkdirSync(OUT_DIR, { recursive: true });
for (const n of [40, 80, 160]) {
  const rng = makeRng(1000 + n);
  const points = Array.from({ length: n }, () => [rng(), rng()]);
  const code = i => 'P' + String(i + 1).padStart(3, '0');
  const edges = delaunayEdges(points).map(([u, v]) => [code(u), code(v)]).sort();
  const file = path.join(OUT_DIR, 'Planar' + n + '_4colours.json');
  fs.writeFileSync(file, JSON.stringify({
    regions: Array.from({ length: n }, (_, i) => code(i)),
    edges,
    colors: ['Red', 'Green', 'Blue', 'Yellow'],
    seed: 42, budget: 200, maxAttempts: 5
  }, null, 2) + '\n');
  console.log('wrote', path.relative(ROOT, file), n, 'regions,', edges.length, 'edges');
}
