// Baseline Relax: the non-LLM references the LLM has to beat, fed with the same obstructions.
//   greedy    repeatedly ignore the border that fixes the most remaining obstructions
//   random    for each obstruction not yet fixed, ignore a random border of it
//   addcolor  do not ignore anything: add one colour to the palette
const s = $input.first().json;
const advisor = s.relax.advisor;
const key = ([a, b]) => [a, b].sort().join("|");

let seed = s.seed;
const random = () => {
  seed = (seed + 0x6D2B79F5) | 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

let drop = [];
let addColors = 0;

if (advisor === "addcolor") {
  addColors = 1;
} else if (advisor === "greedy") {
  let left = s.obstructions.map(o => new Set(o.edges.map(key)));
  const edgeOf = new Map(s.obstructions.flatMap(o => o.edges.map(e => [key(e), e])));
  while (left.length && drop.length < s.relax.maxDrop) {
    const count = new Map();
    for (const set of left) for (const e of set) count.set(e, (count.get(e) ?? 0) + 1);
    const best = [...count.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0][0];
    drop.push(edgeOf.get(best));
    left = left.filter(set => !set.has(best));
  }
} else if (advisor === "random") {
  const chosen = new Set();
  const edgeOf = new Map();
  for (const o of s.obstructions) {
    const keys = o.edges.map(e => { edgeOf.set(key(e), e); return key(e); });
    if (keys.some(k => chosen.has(k))) continue;
    chosen.add(keys[Math.floor(random() * keys.length)]);
  }
  drop = [...chosen].map(k => edgeOf.get(k)).slice(0, s.relax.maxDrop);
}

return [{json: {
  ...s,
  relaxDrop: drop,
  relaxAddColors: addColors,
  relax: {
    ...s.relax,
    log: [...s.relax.log, { round: s.relax.rounds + 1, advisor, obstructions: s.obstructions.length, proposed: drop.length, addedColors: addColors }]
  }
}}];
