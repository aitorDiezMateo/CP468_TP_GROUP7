// Generates scheduling CSP instances (timetabling / exam scheduling)
// Maps to graph coloring: each class = region, each timeslot = color, conflicts = edges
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

// DSATUR greedy colouring: returns the number of colours it needs. Any CSP with at least this many
// colours is solvable by construction, so the generated instances are never infeasible.
function dsaturColours(regions, edges) {
  const adj = Object.fromEntries(regions.map(r => [r, new Set()]));
  for (const [a, b] of edges) { adj[a].add(b); adj[b].add(a); }
  const col = {};
  const sat = r => new Set([...adj[r]].filter(n => n in col).map(n => col[n])).size;
  while (Object.keys(col).length < regions.length) {
    const r = regions.filter(x => !(x in col)).sort((a, b) => sat(b) - sat(a) || adj[b].size - adj[a].size)[0];
    const used = new Set([...adj[r]].filter(n => n in col).map(n => col[n]));
    let k = 0; while (used.has(k)) k++;
    col[r] = k;
  }
  return Math.max(...Object.values(col)) + 1;
}

function generateExamScheduling(config) {
  const { nCourses, nStudents, nTimeslots, nRooms, seed, density } = config;
  const rng = makeRng(seed);

  // Generate student enrollments
  const courses = Array.from({ length: nCourses }, (_, i) => `C${String(i + 1).padStart(3, '0')}`);
  const timeslots = Array.from({ length: nTimeslots }, (_, i) => `T${i + 1}`);
  const rooms = Array.from({ length: nRooms }, (_, i) => `R${i + 1}`);

  // Each student takes a random subset of courses
  const studentCourses = Array.from({ length: nStudents }, () => {
    const n = 3 + Math.floor(rng() * 4);   // 3 to 6 exams per student
    const shuffled = [...courses].sort(() => rng() - 0.5);
    return shuffled.slice(0, n);
  });

  // Build conflict graph: two courses conflict if any student takes both
  const conflicts = new Set();
  for (const sc of studentCourses) {
    for (let i = 0; i < sc.length; i++) {
      for (let j = i + 1; j < sc.length; j++) {
        const a = sc[i], b = sc[j];
        conflicts.add([a, b].sort().join('|'));
      }
    }
  }

  // Add some random conflicts based on density
  const allPairs = [];
  for (let i = 0; i < courses.length; i++) {
    for (let j = i + 1; j < courses.length; j++) {
      allPairs.push([courses[i], courses[j]]);
    }
  }
  const totalPairs = allPairs.length;
  const targetEdges = Math.floor(totalPairs * density);
  let added = conflicts.size;
  while (added < targetEdges && allPairs.length > 0) {
    const idx = Math.floor(rng() * allPairs.length);
    const [a, b] = allPairs.splice(idx, 1)[0];
    const k = [a, b].sort().join('|');
    if (!conflicts.has(k)) {
      conflicts.add(k);
      added++;
    }
  }

  const edges = [...conflicts].map(k => k.split('|'));

  // The requested number of timeslots is raised to what DSATUR needs, so the instance is always solvable.
  const needed = dsaturColours(courses, edges);
  const slots = timeslots.length >= needed ? timeslots : Array.from({ length: needed }, (_, i) => `T${i + 1}`);

  return {
    type: "exam-scheduling",
    meta: {
      nCourses, nStudents, nTimeslots: slots.length, nRooms,
      density: conflicts.size / totalPairs,
      seed,
      note: "Binary model only: two exams conflict if a student takes both. roomCapacity is informational and NOT enforced by the solver."
    },
    regions: courses,
    edges,
    colors: slots,
    roomCapacity: nRooms,
    // Some courses may have fixed timeslots (e.g., constrained by professor)
    fixed: {},
    // Some timeslots may be forbidden for certain courses
    forbidden: {},
    seed: 42,
    budget: 500,
    maxAttempts: 10,
    solver: "optimized"
  };
}

function generateJobShop(config) {
  const { nJobs, nMachines, nOperations, nTimeslots, seed, density } = config;
  const rng = makeRng(seed);

  // Each job has a sequence of operations on specific machines
  const jobs = Array.from({ length: nJobs }, (_, i) => `J${String(i + 1).padStart(3, '0')}`);
  const machines = Array.from({ length: nMachines }, (_, i) => `M${i + 1}`);
  const timeslots = Array.from({ length: nTimeslots }, (_, i) => `T${i + 1}`);

  // Build operations: each job has a chain of operations
  const operations = [];
  const opId = (job, idx) => `${job}_op${idx}`;
  for (const job of jobs) {
    const nOps = Math.max(1, Math.floor(rng() * nOperations) + 1);
    for (let i = 0; i < nOps; i++) {
      const machine = machines[Math.floor(rng() * machines.length)];
      operations.push({ id: opId(job, i), job, machine, duration: 1 });
    }
  }

  // Conflicts: two operations conflict if:
  // 1. They belong to the same job (sequential constraint)
  // 2. They use the same machine (resource constraint)
  const conflicts = new Set();
  const byJob = {};
  const byMachine = {};
  for (const op of operations) {
    (byJob[op.job] = byJob[op.job] || []).push(op.id);
    (byMachine[op.machine] = byMachine[op.machine] || []).push(op.id);
  }

  // Job sequence conflicts
  for (const [job, ops] of Object.entries(byJob)) {
    for (let i = 0; i < ops.length; i++) {
      for (let j = i + 1; j < ops.length; j++) {
        conflicts.add([ops[i], ops[j]].sort().join('|'));
      }
    }
  }

  // Machine conflicts
  for (const [machine, ops] of Object.entries(byMachine)) {
    for (let i = 0; i < ops.length; i++) {
      for (let j = i + 1; j < ops.length; j++) {
        conflicts.add([ops[i], ops[j]].sort().join('|'));
      }
    }
  }

  const edges = [...conflicts].map(k => k.split('|'));

  // Same-job and same-machine operations form cliques: raise the timeslots to what DSATUR needs so it is solvable.
  const needed = dsaturColours(operations.map(o => o.id), edges);
  const slots = timeslots.length >= needed ? timeslots : Array.from({ length: needed }, (_, i) => `T${i + 1}`);

  return {
    type: "job-shop",
    meta: {
      nJobs, nMachines, nOperations, nTimeslots: slots.length, seed,
      density: conflicts.size / (operations.length * (operations.length - 1) / 2),
      note: "Binary model only: operations of the same job or on the same machine need different timeslots. Precedence order inside a job is not modelled."
    },
    regions: operations.map(o => o.id),
    edges,
    colors: slots,
    // Each operation has a machine attribute for visualization
    machine: Object.fromEntries(operations.map(o => [o.id, o.machine])),
    job: Object.fromEntries(operations.map(o => [o.id, o.job])),
    seed: 42,
    budget: 500,
    maxAttempts: 10,
    solver: "optimized"
  };
}

fs.mkdirSync(OUT_DIR, { recursive: true });

// Exam scheduling instances
for (const [name, config] of [
  ['ExamSmall', { nCourses: 30, nStudents: 100, nTimeslots: 6, nRooms: 6, seed: 1001, density: 0.10 }],
  ['ExamMedium', { nCourses: 60, nStudents: 200, nTimeslots: 8, nRooms: 8, seed: 1002, density: 0.08 }],
  ['ExamLarge', { nCourses: 120, nStudents: 500, nTimeslots: 10, nRooms: 12, seed: 1003, density: 0.05 }],
]) {
  const instance = generateExamScheduling(config);
  const file = path.join(OUT_DIR, `Scheduling_${name}.json`);
  fs.writeFileSync(file, JSON.stringify(instance, null, 2) + '\n');
  console.log('wrote', path.relative(ROOT, file), instance.regions.length, 'courses,', instance.edges.length, 'conflicts');
}

// Job shop instances
for (const [name, config] of [
  ['JobShopSmall', { nJobs: 10, nMachines: 4, nOperations: 4, nTimeslots: 8, seed: 2001, density: 0.2 }],
  ['JobShopMedium', { nJobs: 20, nMachines: 6, nOperations: 5, nTimeslots: 12, seed: 2002, density: 0.18 }],
]) {
  const instance = generateJobShop(config);
  const file = path.join(OUT_DIR, `Scheduling_${name}.json`);
  fs.writeFileSync(file, JSON.stringify(instance, null, 2) + '\n');
  console.log('wrote', path.relative(ROOT, file), instance.regions.length, 'operations,', instance.edges.length, 'conflicts');
}

// 3D Graph Coloring: Face coloring of convex polyhedra
// Each face = region, adjacent faces = edges, colors = colors
// Face lists of the octahedron and icosahedron (vertex indices). The other two solids come from duality:
// faces of the cube = vertices of the octahedron, faces of the dodecahedron = vertices of the icosahedron.
const OCTA_FACES = [[0,2,4],[0,2,5],[0,3,4],[0,3,5],[1,2,4],[1,2,5],[1,3,4],[1,3,5]];
const ICOSA_FACES = [[0,11,5],[0,5,1],[0,1,7],[0,7,10],[0,10,11],[1,5,9],[5,11,4],[11,10,2],[10,7,6],[7,1,8],
  [3,9,4],[3,4,2],[3,2,6],[3,6,8],[3,8,9],[4,9,5],[2,4,11],[6,2,10],[8,6,7],[9,8,1]];

// Faces are adjacent when they share an edge (two vertices).
function faceGraph(faces) {
  const edges = [];
  for (let i = 0; i < faces.length; i++)
    for (let j = i + 1; j < faces.length; j++)
      if (faces[i].filter(v => faces[j].includes(v)).length === 2) edges.push([`F${i}`, `F${j}`]);
  return { faces: faces.map((_, i) => `F${i}`), edges };
}
// Vertices are adjacent when they lie on a common face edge.
function vertexGraph(faces) {
  const n = Math.max(...faces.flat()) + 1, seen = new Set();
  for (const f of faces) for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) seen.add([f[i], f[j]].sort((a, b) => a - b).join('|'));
  return { faces: Array.from({ length: n }, (_, i) => `F${i}`), edges: [...seen].map(k => k.split('|').map(x => `F${x}`)) };
}

function generate3DGraph(config) {
  const { polyhedron, nColors, seed } = config;
  const polyhedra = {
    cube: vertexGraph(OCTA_FACES),            // 6 faces, 12 adjacencies
    octahedron: faceGraph(OCTA_FACES),        // 8 faces, 12 adjacencies
    icosahedron: faceGraph(ICOSA_FACES),      // 20 faces, 30 adjacencies
    dodecahedron: vertexGraph(ICOSA_FACES)    // 12 faces, 30 adjacencies
  };

  const poly = polyhedra[polyhedron];
  if (!poly) throw new Error(`Unknown polyhedron: ${polyhedron}`);

  return {
    type: "3d-graph-coloring",
    meta: { polyhedron, nColors, seed },
    regions: poly.faces,
    edges: poly.edges,
    colors: Array.from({ length: nColors }, (_, i) => ['Red','Green','Blue','Yellow','Orange','Purple'][i] || `Color${i+1}`),
    seed: 42,
    budget: 200,
    maxAttempts: 10,
    solver: "optimized"
  };
}

// 3D polyhedra
for (const [name, config] of [
  ['Cube3Color', { polyhedron: 'cube', nColors: 3, seed: 3001 }],
  ['Cube4Color', { polyhedron: 'cube', nColors: 4, seed: 3002 }],
  ['Octahedron4Color', { polyhedron: 'octahedron', nColors: 4, seed: 3003 }],
  ['Icosahedron4Color', { polyhedron: 'icosahedron', nColors: 4, seed: 3004 }],
  ['Dodecahedron4Color', { polyhedron: 'dodecahedron', nColors: 4, seed: 3005 }],
]) {
  const instance = generate3DGraph(config);
  const file = path.join(OUT_DIR, `3DGraph_${name}.json`);
  fs.writeFileSync(file, JSON.stringify(instance, null, 2) + '\n');
  console.log('wrote', path.relative(ROOT, file), instance.regions.length, 'faces,', instance.edges.length, 'edges');
}