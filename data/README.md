# Data

| Folder | Contents |
|---|---|
| `instances/` | CSP inputs `{ regions, edges, colors }` named `<Map>_<N>colours.json`. Send one to the webhook as is. |
| `instances/synthetic/` | Random planar triangulations (`Planar40/80/160`) from `tools/build/build-synthetic.js`, plus 5 scheduling CSPs and 5 3D polyhedra face-colouring graphs from `tools/build/build-scheduling.js` |
| `geo/` | Simplified polygons per map (`*.geo.json`), embedded in the HTML visualization |
| `text/` | Plain-text map descriptions (`<case>.txt`) and the CSP they encode (`<case>.truth.json`), used by `tools/bench/eval-parsing.js` |

Notes:
- `*_3colours` on Europe, Africa, South America, and USA are **unsolvable** on purpose (they exercise constraint relaxation).
- `USA_3colours.json` has no polygons in `geo/` yet, so the HTML page lists the regions as not drawn.
