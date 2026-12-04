# Mind Map 3D

Turn any website into an interactive 3D mind map. Paste a URL, the built-in
crawler walks the site (same origin, up to 150 pages), and the app renders it
as an explorable 3D graph — categories, sections, and articles with
hierarchical and cross-reference links.

Local-first: generated maps are stored in your browser's IndexedDB. No
account, no cloud. Export any map as a JSON file and import it back later —
or share the file with someone else.

## Run it

```bash
npm start
```

Then open http://127.0.0.1:8901

No dependencies to install — Node 18+ is enough (the server is plain
`node:http` + global `fetch`, and Three.js is vendored).

## Use it

- **Studio (gear)** — collapsed to a gear; open it for Generate, My maps,
  Export JSON, Import JSON, and Settings (icons from
  [SVG Repo: AI and Public Safety Management](https://www.svgrepo.com/collection/ai-and-public-safety-management-icons/)).
- **Generate** — paste any URL into the top-left box and hit Generate.
  Crawling takes a moment; the map saves automatically and opens when ready.
- **My maps** — every generated or imported map, newest first. Click to open,
  Delete to remove.
- **Export JSON** — downloads the current map as `<name>.mindmap.json`.
- **Import JSON** — load a previously exported file (or the bundled sample
  `data.json`) straight into the map.
- **Settings** — light/dark theme, toggle the matrix background, and a
  **tree spacing** slider. Each node is displaced along the normalized
  parent→child vector (the branch axis). Categories sit on a sphere around
  the root, with sections and leaves on outer shells so the map reads as a
  globe, not a flat ring. Preferences persist in `localStorage`.

## Exploring a map

- Drag to orbit, scroll to zoom.
- **Search** (top center) fuzzy-matches labels, categories, URLs and
  summaries; matching nodes keep their ancestors visible.
- **Areas** legend (bottom right) — click to isolate areas, multi-select
  supported; click the "Areas" title to show everything again.
- **Click a node** for its summary panel; **right-click** to open the page or
  see details; **ctrl/cmd-click** fades a node; **shift-click** an area node
  adds it to the selection (shift-click the root to reset).
- Selecting a node draws dashed cyan links to its cross-referenced pages.

## Project layout

| File | Purpose |
| --- | --- |
| `server.mjs` | Static file server + `POST /api/crawl` site crawler |
| `index.html` | UI shell (studio toolbar, search, panel, legend) |
| `app.js` | Three.js renderer and interactions |
| `library.js` | IndexedDB storage, generate/export/import wiring |
| `data.json` | Bundled sample map (WhatsApp Help Center, 570 nodes) |
| `vendor/three/` | Vendored Three.js + OrbitControls (MIT) |

## How the crawl works

The server does a breadth-first walk from the start URL, staying on the same
origin and skipping assets (images, PDFs, archives…). Depth 1 pages become
**categories**, depth 2 **sections**, deeper pages **articles**; links
between crawled pages that aren't parent/child become dashed **related**
edges (max 8 per node). Labels come from `<title>` (first segment before
`|`, `–` or `—`), summaries from the meta description.
