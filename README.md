# Adaptive Map-Colouring CSP Solver with LLM-Aided Fallback

**CP468 — Artificial Intelligence (Wilfrid Laurier University, Group 7)**  
**Authors:** Aitor Díez & Ignacio Arjona

A Constraint Satisfaction Problem (CSP) solver built as a self-contained 26-node **[n8n](https://n8n.io)** workflow with optional Large Language Model (LLM) fallback reasoning. The core solver logic is implemented in 15 modular JavaScript Code nodes (`src/nodes/`), accompanied by a local Node.js runner, an interactive live SSE web dashboard, and reproducible 30-seed benchmark scripts.

---

## Key Capabilities

- **Classical & Hybrid CSP Solving:**
  - `basic`: Randomized chronological backtracking with step budget and retry loop.
  - `optimized`: Node Consistency (`fixed` / `forbidden`) + **MRV** (Minimum Remaining Values) with dynamic degree tie-breaking + **LCV** (Least Constraining Value, toggleable via `"lcv": false`) + **Forward Checking** (or full **AC-3 / MAC** arc consistency via `"ac3": true`).
- **LLM-Aided Fallback Modes (Optional, via OpenRouter / Anthropic / Gemini):**
  - **Search Hints (`llm`, `llm-optimized`):** When search stalls, sends a bounded dead-end neighbourhood (≤ 45 regions) to the LLM to suggest variable-ordering priorities (includes a deterministic `mock` degree-rule control).
  - **Constraint Relaxation (`relax`):** On unsolvable maps, DSATUR backtracking extracts minimal unsatisfiable obstructions and asks an advisor (`openrouter`, `greedy`, `random`, or `addcolor`) which borders to drop or colours to add.
  - **Text-to-CSP Parsing:** Converts a plain-text `description` field into a validated CSP graph.
- **Extensions:**
  - **Dynamic Map Updates:** Apply live `dynamicOps` (add/remove regions or borders, pin regions, modify domains) mid-search.
  - **Additional CSP Domains:** Exam timetabling, job-shop scheduling, and 3D polyhedra face colouring (`data/instances/synthetic/`).
  - **Live Web Dashboard:** Interactive HTTP + Server-Sent Events (SSE) replay UI (`npm run dashboard`).
  - **Animated HTML Map Output:** Self-contained HTML5 map replay (`"format": "html"`) or compact benchmark JSON (`"format": "json"`).

---

## Repository Structure

```text
src/nodes/            15 JavaScript Code nodes (core CSP solver, LLM prompts/parsers, relax, format)
workflow/             Compiled 26-node n8n workflow (map-colouring-csp.json), ready to import
data/
  instances/          21 CSP benchmark instances (geographic maps + synthetic/ planar, scheduling, 3D)
  geo/                GeoJSON polygons embedded into the HTML map visualization
  text/               Natural-language map descriptions & ground truths for parsing evaluation
tools/
  build/              Workflow compiler (build-workflow.js), HTML templates, & live SSE dashboard
  bench/              Local runner (local-run.js), local webhook server, & 30-seed benchmark suite
  lib/                Shared utilities (paths, instance loader, CSV, stats, LLM & webhook clients)
scripts/              PowerShell helpers for n8n (run.ps1, deploy.ps1, setup-credentials.ps1)
package.json          Zero-dependency npm scripts (Node.js 20+)
.env.example          Environment variable template for optional LLM API keys
```

---

## Requirements

- **Node.js 20+** (zero runtime npm dependencies required to run the solver, dashboard, or benchmarks)
- **Docker** + **PowerShell** (only if running the full n8n workflow container)
- **Optional:** An OpenRouter, Anthropic, or Google Gemini API key in `.env` for LLM modes (classical CSP modes and `mock` / `greedy` / `addcolor` work with **no API keys**).

---

## Quick Start (Without Docker / n8n)

You can run the exact workflow Code nodes locally using Node.js:

```powershell
# 1. Solve Australia with the optimized hybrid solver (JSON output)
node tools/bench/local-run.js data/instances/Australia_3colours.json '{\"solver\":\"optimized\"}'

# 2. Launch the interactive live web dashboard (http://localhost:8080)
npm run dashboard

# 3. Start a local webhook server on port 5678 (same API contract as n8n)
npm run local-server
```

With `local-server` running (or with n8n running), you can send any map and open the animated HTML replay in your browser:

```powershell
.\scripts\run.ps1 -MapFile data\instances\Europe_4colours.json -Output europe.output.html
```

---

## Setup & Deployment with n8n (Docker)

1. **Start n8n:**
   ```powershell
   docker run -d --name n8n -p 5678:5678 n8nio/n8n
   ```
   Open `http://localhost:5678` and finish initial n8n setup, or import `workflow/map-colouring-csp.json` directly via **Import from File** and publish/activate it.

2. **Configure optional LLM credentials:**
   ```powershell
   Copy-Item .env.example .env   # add OPENROUTER_API_KEY (or ANTHROPIC_API_KEY / GEMINI_API_KEY)
   .\scripts\setup-credentials.ps1
   ```

3. **Rebuild & deploy after editing `src/nodes/`, `tools/build/template.html`, or `data/geo/`:**
   ```powershell
   npm run build                 # compiles workflow/map-colouring-csp.json
   .\scripts\deploy.ps1          # adjust -WorkflowId if imported into a fresh n8n instance
   ```

4. **Run via webhook (`POST http://localhost:5678/webhook/map-colouring`):**
   ```powershell
   .\scripts\run.ps1 -MapFile data\instances\Europe_4colours.json -Output europe.output.html
   ```

---

## Reproducing Benchmarks

```powershell
# Classical baselines & ablations (30 paired seeds)
node tools/bench/benchmark.js --solvers basic,optimized --seeds 30
node tools/bench/benchmark.js --solvers optimized --lcv false --out no-lcv
node tools/bench/benchmark.js --solvers optimized --ac3 true --out baseline-ac3

# Search hints with deterministic mock advisor (zero API cost)
node tools/bench/benchmark.js --solvers basic,llm --instances Europe_4colours --advisor mock

# Constraint relaxation baselines on unsolvable 3-colour maps
node tools/bench/relax-benchmark.js --advisors greedy,random,addcolor --seeds 30

# Text-to-CSP parsing & standalone LLM-as-whole-solver (requires .env API key)
node tools/bench/eval-parsing.js
node tools/bench/llm-solver.js --variants A,B,C,D --instances Australia_3colours --replicas 1
```

Pass `--allow-llm --provider openrouter|anthropic|gemini` to run LLM benchmarks directly through the local runner using keys from `.env`.

---

## Security

- `.env` is excluded by `.gitignore`. Never commit API keys; use `.env.example` as a template.
