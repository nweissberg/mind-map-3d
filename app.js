import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

const FOG_COLOR = 0x020604;
const DEFAULT_COLOR = "#25d366";
const SEARCH_THRESHOLD = 0.35;

/* ---------- fuzzy search (same bigram scoring as the Imaginy app) ---------- */

function similarText(sa1, sa2) {
  const s1 = sa1.replace(/\s/g, "").toLowerCase();
  const s2 = sa2.replace(/\s/g, "").toLowerCase();
  const pairs = (s) => {
    const out = [];
    for (let i = 0; i < s.length - 1; i++) out.push(s.slice(i, i + 2));
    return out;
  };
  const set = {};
  for (const p of pairs(s2)) set[p] = true;
  let inter = 0;
  for (const p of pairs(s1)) if (set[p]) inter++;
  const den = pairs(s1).length + pairs(s2).length;
  return den ? (2 * inter) / den : 0;
}

const normalize = (value) =>
  String(value ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\s/g, "")
    .toLowerCase();

function matchScore(query, value) {
  const text = normalize(value);
  if (!text) return 0;
  if (text === query) return 2;
  if (text.includes(query)) return 1;
  if (query.length < 2 || text.length < 2) return 0;
  const score = similarText(query, text);
  return Number.isFinite(score) ? Math.min(score, 1) : 0;
}

/* ---------- matrix rain background ---------- */

const bg = document.getElementById("bg");
const bgCtx = bg.getContext("2d");
let bgCols = [];
function bgResize() {
  bg.width = window.innerWidth;
  bg.height = window.innerHeight;
  const n = Math.floor(bg.width / 18);
  bgCols = Array.from({ length: n }, () => Math.random() * bg.height);
}
bgResize();
const GLYPHS = "01アイウエオカキクケコサシスセソ<>/\\{}[]$#";
setInterval(() => {
  if (bg.style.display === "none") return;
  const light = document.body.classList.contains("light");
  bgCtx.fillStyle = light ? "rgba(238, 244, 240, 0.12)" : "rgba(2, 6, 4, 0.12)";
  bgCtx.fillRect(0, 0, bg.width, bg.height);
  bgCtx.font = "14px monospace";
  for (let i = 0; i < bgCols.length; i++) {
    const ch = GLYPHS[(Math.random() * GLYPHS.length) | 0];
    bgCtx.fillStyle = light
      ? Math.random() > 0.97 ? "#128c4a" : "rgba(11, 61, 46, 0.45)"
      : Math.random() > 0.97 ? "#7dffb0" : "rgba(37, 211, 102, 0.55)";
    bgCtx.fillText(ch, i * 18, bgCols[i]);
    bgCols[i] += 18;
    if (bgCols[i] > bg.height && Math.random() > 0.975) bgCols[i] = 0;
  }
}, 90);

/* ---------- data ---------- */

const statsEl = document.getElementById("stats");
const panel = document.getElementById("panel");
const legendEl = document.getElementById("legend");
const tooltip = document.getElementById("tooltip");
const menu = document.getElementById("menu");
const searchInput = document.getElementById("search");

const initial = await window.MindMapLibrary.resolveInitialGraph();
const data = initial.data;
window.__mindmapCurrent = initial;
document.title = `${initial.name} — Mind Map 3D`;
const nodes = data.nodes;
const nodeById = new Map(nodes.map((n) => [n.id, n]));
const parentById = new Map();
const hierEdges = [];
const relatedByNode = new Map();
for (const e of data.edges) {
  if (e.type === "related") {
    if (!relatedByNode.has(e.source)) relatedByNode.set(e.source, []);
    if (!relatedByNode.has(e.target)) relatedByNode.set(e.target, []);
    relatedByNode.get(e.source).push({ other: e.target, edge: e });
    relatedByNode.get(e.target).push({ other: e.source, edge: e });
  } else {
    parentById.set(e.target, e.source);
    hierEdges.push(e);
  }
}

statsEl.textContent = `${nodes.filter((n) => n.type === "category").length} areas · ` +
  `${nodes.filter((n) => n.type === "section").length} sections · ` +
  `${nodes.filter((n) => n.type === "article").length} articles`;

/* ---------- layout ---------- */

function hashStr(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return h;
}

const positions = new Map();
{
  const sphDir = (i, n) => {
    const phi = Math.acos(Math.min(1, Math.max(-1, 1 - 2 * (i + 0.5) / Math.max(n, 1))));
    const theta = Math.PI * (1 + Math.sqrt(5)) * (i + 0.5);
    return new THREE.Vector3(
      Math.sin(phi) * Math.cos(theta),
      Math.cos(phi),
      Math.sin(phi) * Math.sin(theta),
    );
  };
  const tangentBasis = (n) => {
    const t = new THREE.Vector3();
    if (Math.abs(n.y) < 0.92) t.crossVectors(n, new THREE.Vector3(0, 1, 0));
    else t.crossVectors(n, new THREE.Vector3(1, 0, 0));
    t.normalize();
    const b = new THREE.Vector3().crossVectors(n, t).normalize();
    return { t, b };
  };
  const onSphere = (dir, radius) => dir.clone().normalize().multiplyScalar(radius);
  const around = (axis, i, count, cone) => {
    const { t, b } = tangentBasis(axis);
    const a = (i / Math.max(count, 1)) * Math.PI * 2 + 0.35;
    return axis
      .clone()
      .multiplyScalar(Math.cos(cone))
      .add(t.multiplyScalar(Math.sin(cone) * Math.cos(a)))
      .add(b.multiplyScalar(Math.sin(cone) * Math.sin(a)))
      .normalize();
  };

  const cats = nodes.filter((n) => n.type === "category");
  positions.set("root", new THREE.Vector3(0, 0, 0));
  cats.forEach((cat, ci) => {
    const n = sphDir(ci, cats.length);
    positions.set(cat.id, onSphere(n, 15));
    const secs = nodes.filter((x) => x.type === "section" && parentById.get(x.id) === cat.id);
    const coneSec = Math.min(0.55, 0.16 + secs.length * 0.035);
    secs.forEach((sec, si) => {
      const sdir = around(n, si, secs.length, coneSec);
      positions.set(sec.id, onSphere(sdir, 22));
      const arts = nodes.filter((x) => x.type === "article" && parentById.get(x.id) === sec.id);
      const { t: t2, b: b2 } = tangentBasis(sdir);
      arts.forEach((art, ai) => {
        const ga = ai * 2.399963;
        const u = Math.sqrt((ai + 0.5) / Math.max(arts.length, 1));
        const coneA = 0.06 + u * Math.min(0.42, 0.12 + arts.length * 0.01);
        const adir = sdir
          .clone()
          .multiplyScalar(Math.cos(coneA))
          .add(t2.clone().multiplyScalar(Math.sin(coneA) * Math.cos(ga)))
          .add(b2.clone().multiplyScalar(Math.sin(coneA) * Math.sin(ga)))
          .normalize();
        const r = 27.5 + (hashStr(art.id) % 5) * 0.35 + (art.priority ? 0.8 : 0);
        positions.set(art.id, onSphere(adir, r));
      });
    });
    const loose = nodes.filter((x) => x.type === "article" && parentById.get(x.id) === cat.id);
    const { t: tl, b: bl } = tangentBasis(n);
    loose.forEach((art, ai) => {
      const ga = ai * 2.399963;
      const u = Math.sqrt((ai + 0.5) / Math.max(loose.length, 1));
      const coneA = 0.08 + u * 0.38;
      const adir = n
        .clone()
        .multiplyScalar(Math.cos(coneA))
        .add(tl.clone().multiplyScalar(Math.sin(coneA) * Math.cos(ga)))
        .add(bl.clone().multiplyScalar(Math.sin(coneA) * Math.sin(ga)))
        .normalize();
      positions.set(art.id, onSphere(adir, 26.5 + (hashStr(art.id) % 4) * 0.4));
    });
  });
}

/* Spacing: move each node along normalize(node − parent). Whole subtrees ride with their parent. */
const origin = new THREE.Vector3();
const restLen = new Map();
const axisOf = new Map();
const layoutOrder = [];
for (const type of ["category", "section", "article"]) {
  for (const n of nodes) if (n.type === type) layoutOrder.push(n);
}
for (const n of layoutOrder) {
  const pid = parentById.get(n.id) || "root";
  const from = positions.get(pid) || origin;
  const delta = positions.get(n.id).clone().sub(from);
  const len = delta.length() || 1;
  restLen.set(n.id, len);
  axisOf.set(n.id, delta.multiplyScalar(1 / len));
}

const leafTargets = new Map();
let settling = false;

function rebuildAlongAxes(scale, extra) {
  positions.set("root", origin.clone());
  for (const n of layoutOrder) {
    const pid = parentById.get(n.id) || "root";
    const parent = positions.get(pid) || origin;
    const ax = axisOf.get(n.id);
    const L = restLen.get(n.id) * (scale.get(n.id) || 1);
    const off = extra.get(n.id);
    const p = new THREE.Vector3(
      parent.x + ax.x * L + (off?.x || 0),
      parent.y + ax.y * L + (off?.y || 0),
      parent.z + ax.z * L + (off?.z || 0),
    );
    positions.set(n.id, p);
  }
}

function applySpacing(mult, immediate = false) {
  const m = Math.max(0.5, Number(mult) || 1);
  const prefer = 0.82 + 0.22 * m;
  const minSep = 1.05 * m;
  const scale = new Map(layoutOrder.map((n) => [n.id, prefer]));
  const extra = new Map(layoutOrder.map((n) => [n.id, new THREE.Vector3()]));
  const ids = layoutOrder.map((n) => n.id);

  for (let it = 0; it < 56; it++) {
    rebuildAlongAxes(scale, extra);
    const cell = minSep;
    const grid = new Map();
    const keyOf = (p) => `${Math.floor(p.x / cell)}|${Math.floor(p.y / cell)}|${Math.floor(p.z / cell)}`;
    for (let i = 0; i < ids.length; i++) {
      const k = keyOf(positions.get(ids[i]));
      let b = grid.get(k);
      if (!b) { b = []; grid.set(k, b); }
      b.push(i);
    }
    for (let i = 0; i < ids.length; i++) {
      const idA = ids[i];
      const pa = positions.get(idA);
      const ix = Math.floor(pa.x / cell);
      const iy = Math.floor(pa.y / cell);
      const iz = Math.floor(pa.z / cell);
      for (let gx = -1; gx <= 1; gx++) {
        for (let gy = -1; gy <= 1; gy++) {
          for (let gz = -1; gz <= 1; gz++) {
            const bucket = grid.get(`${ix + gx}|${iy + gy}|${iz + gz}`);
            if (!bucket) continue;
            for (const j of bucket) {
              if (j <= i) continue;
              const idB = ids[j];
              const pb = positions.get(idB);
              const dx = pb.x - pa.x;
              const dy = pb.y - pa.y;
              const dz = pb.z - pa.z;
              const dist = Math.hypot(dx, dy, dz);
              if (dist >= minSep || dist < 1e-6) continue;
              const overlap = (minSep - dist) * 0.5;
              const nx = dx / dist;
              const ny = dy / dist;
              const nz = dz / dist;
              const axA = axisOf.get(idA);
              const axB = axisOf.get(idB);
              const alongA = Math.max(0, -(axA.x * nx + axA.y * ny + axA.z * nz));
              const alongB = Math.max(0, axB.x * nx + axB.y * ny + axB.z * nz);
              scale.set(idA, (scale.get(idA) || 1) + (overlap * alongA) / restLen.get(idA));
              scale.set(idB, (scale.get(idB) || 1) + (overlap * alongB) / restLen.get(idB));
              extra.get(idA).x -= (nx - axA.x * (axA.x * nx + axA.y * ny + axA.z * nz)) * overlap * 0.35;
              extra.get(idA).y -= (ny - axA.y * (axA.x * nx + axA.y * ny + axA.z * nz)) * overlap * 0.35;
              extra.get(idA).z -= (nz - axA.z * (axA.x * nx + axA.y * ny + axA.z * nz)) * overlap * 0.35;
              extra.get(idB).x += (nx - axB.x * (axB.x * nx + axB.y * ny + axB.z * nz)) * overlap * 0.35;
              extra.get(idB).y += (ny - axB.y * (axB.x * nx + axB.y * ny + axB.z * nz)) * overlap * 0.35;
              extra.get(idB).z += (nz - axB.z * (axB.x * nx + axB.y * ny + axB.z * nz)) * overlap * 0.35;
            }
          }
        }
      }
    }
    for (const n of layoutOrder) {
      const s = scale.get(n.id);
      scale.set(n.id, s + (prefer - s) * 0.12);
      const e = extra.get(n.id);
      e.x *= 0.82;
      e.y *= 0.82;
      e.z *= 0.82;
    }
  }
  rebuildAlongAxes(scale, extra);
  leafTargets.clear();
  for (const n of layoutOrder) leafTargets.set(n.id, positions.get(n.id).clone());
  if (immediate) snapLeaves();
  settling = true;
}

function snapLeaves() {
  for (const [id, p] of leafTargets) {
    positions.get(id)?.copy(p);
    meshById.get(id)?.position.copy(p);
  }
}

/* ---------- three setup ---------- */

const stage = document.getElementById("stage");
const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2(FOG_COLOR, 0.009);
const camera = new THREE.PerspectiveCamera(55, window.innerWidth / window.innerHeight, 0.1, 600);
camera.position.set(0, 22, 52);
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
stage.appendChild(renderer.domElement);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.06;
controls.minDistance = 4;
controls.maxDistance = 220;
let camGoalPos = null;
let camGoalTarget = null;
controls.addEventListener("start", () => {
  camGoalPos = null;
  camGoalTarget = null;
});

function worldPosOf(id) {
  const p = positions.get(id);
  if (!p) return null;
  return graph.localToWorld(p.clone());
}

function focusCamera(focusId, { fit = true } = {}) {
  const box = new THREE.Box3();
  let n = 0;
  for (const m of nodeMeshes) {
    if (m.userData.key !== 2) continue;
    if (state.iso.size && m.userData.node.type === "root" && focusId !== "root") continue;
    const wp = worldPosOf(m.userData.id);
    if (!wp) continue;
    box.expandByPoint(wp);
    n++;
  }
  const focus = (focusId && worldPosOf(focusId)) || (n ? box.getCenter(new THREE.Vector3()) : null);
  if (!focus) return;
  camGoalTarget = focus;
  let dist;
  if (fit && n) {
    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z, 4);
    const fov = THREE.MathUtils.degToRad(camera.fov);
    dist = THREE.MathUtils.clamp((maxDim * 0.58) / Math.tan(fov * 0.5), 6, 200);
  } else {
    dist = camera.position.distanceTo(controls.target);
  }
  const dir = camera.position.clone().sub(controls.target);
  if (dir.lengthSq() < 1e-6) dir.set(0.3, 0.45, 1);
  dir.normalize();
  camGoalPos = focus.clone().addScaledVector(dir, dist);
}

scene.add(new THREE.AmbientLight(0xdfffd0, 0.7));
const key = new THREE.DirectionalLight(0xffffff, 0.85);
key.position.set(20, 40, 10);
scene.add(key);

const graph = new THREE.Group();
scene.add(graph);

function baseEmissive(node) {
  return node.type === "root" ? 0.35 : node.priority ? 0.28 : 0.12;
}
function staggerFor(node) {
  const j = (hashStr(node.id) % 100) / 100;
  if (node.type === "root") return 0;
  if (node.type === "category") return 0.04 + j * 0.06;
  if (node.type === "section") return 0.1 + j * 0.16;
  return 0.16 + j * 0.26;
}

const nodeMeshes = [];
for (const node of nodes) {
  const size =
    node.type === "root" ? 1.7 :
    node.type === "category" ? 1.05 :
    node.type === "section" ? 0.55 :
    node.priority ? 0.36 : 0.26;
  const geo =
    node.type === "article"
      ? new THREE.SphereGeometry(size, 10, 10)
      : node.type === "section"
        ? new THREE.OctahedronGeometry(size, 0)
        : new THREE.IcosahedronGeometry(size, 1);
  const color = new THREE.Color(node.color || DEFAULT_COLOR);
  const mat = new THREE.MeshStandardMaterial({
    color,
    metalness: 0.15,
    roughness: 0.45,
    emissive: color,
    emissiveIntensity: baseEmissive(node),
    transparent: true,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.copy(positions.get(node.id) || new THREE.Vector3());
  mesh.userData = {
    id: node.id,
    node,
    stagger: staggerFor(node),
    o: 1,
    animStart: 0,
    key: 2,
    ring: null,
  };
  if (node.type === "category") {
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(1.5, 0.03, 8, 48),
      new THREE.MeshBasicMaterial({ color: node.color, transparent: true, opacity: 0.35 }),
    );
    ring.rotation.x = Math.PI / 2;
    mesh.add(ring);
    mesh.userData.ring = ring;
  }
  nodeMeshes.push(mesh);
  graph.add(mesh);
}
const meshById = new Map(nodeMeshes.map((m) => [m.userData.id, m]));

/* Dynamic edge buffers (rebuilt on state change; too many edges for per-edge lines) */
const hierMat = new THREE.LineBasicMaterial({ color: 0x1d7a4a, transparent: true, opacity: 0.35 });
const hierLine = new THREE.LineSegments(new THREE.BufferGeometry(), hierMat);
graph.add(hierLine);
let hierMeta = []; // per-segment {a, b, label}
const relMat = new THREE.LineDashedMaterial({ color: 0x54c7ec, transparent: true, opacity: 0.3, dashSize: 0.4, gapSize: 0.25 });
const relLine = new THREE.LineSegments(new THREE.BufferGeometry(), relMat);
graph.add(relLine);
let relMeta = [];

/* ---------- state ---------- */

const state = {
  query: "",
  selectedId: null,
  iso: new Set(),
  hidden: new Set(),
};
let searchVis = null;
let searchHits = null;

function computeSearch() {
  const q = normalize(state.query);
  if (!q) {
    searchVis = null;
    searchHits = null;
    return;
  }
  const matched = [];
  for (const n of nodes) {
    if (n.type === "root") continue;
    const s = Math.max(
      matchScore(q, n.label),
      matchScore(q, n.category),
      matchScore(q, n.url),
      n.summary && normalize(n.summary).includes(q) ? 0.8 : 0,
    );
    if (s >= SEARCH_THRESHOLD) matched.push(n.id);
  }
  searchHits = new Set(matched);
  searchVis = new Set(matched);
  for (const id of matched) {
    let p = parentById.get(id);
    while (p) {
      searchVis.add(p);
      p = parentById.get(p);
    }
  }
}

function refreshTargets() {
  computeSearch();
  const isoActive = state.iso.size > 0;
  // Ghost endpoints of the selected node's related links when they sit in a hidden area.
  const dimIds = new Set();
  if (isoActive && state.selectedId) {
    for (const rel of relatedByNode.get(state.selectedId) || []) {
      const cat = nodeById.get(rel.other)?.category;
      if (!state.iso.has(cat)) {
        let id = rel.other;
        while (id && id !== "root" && !dimIds.has(id)) {
          dimIds.add(id);
          id = parentById.get(id);
        }
      }
    }
  }
  const levelOf = (id) => {
    const n = nodeById.get(id);
    if (!n) return 0;
    if (state.hidden.has(id)) return 0;
    if (searchVis && n.type !== "root" && !searchVis.has(id)) return 0;
    if (!isoActive || n.type === "root" || state.iso.has(n.category)) return 2;
    return dimIds.has(id) ? 1 : 0;
  };

  const t = (performance.now() - startedAt) / 1000;
  for (const m of nodeMeshes) {
    const key = levelOf(m.userData.id);
    if (m.userData.key !== key) {
      m.userData.key = key;
      m.userData.animStart = t + m.userData.stagger;
    }
  }

  levelOfCurrent = levelOf;
  rebuildEdges();
}

let levelOfCurrent = () => 2;
function rebuildEdges() {
  // Hierarchy edges: keep segments whose endpoints are both at least dim.
  const pos = [];
  hierMeta = [];
  for (const e of hierEdges) {
    const la = levelOfCurrent(e.source);
    const lb = levelOfCurrent(e.target);
    if (Math.min(la, lb) <= 0) continue;
    const a = positions.get(e.source);
    const b = positions.get(e.target);
    if (!a || !b) continue;
    pos.push(a.x, a.y, a.z, b.x, b.y, b.z);
    hierMeta.push({
      a: e.source,
      b: e.target,
      label: `${nodeById.get(e.source)?.label} › ${nodeById.get(e.target)?.label}`,
    });
  }
  hierLine.geometry.dispose();
  const hg = new THREE.BufferGeometry();
  hg.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  hierLine.geometry = hg;

  // Related edges: only the selected node's direct links.
  const rpos = [];
  relMeta = [];
  if (state.selectedId) {
    for (const rel of relatedByNode.get(state.selectedId) || []) {
      if (levelOfCurrent(state.selectedId) <= 0 || levelOfCurrent(rel.other) <= 0) continue;
      const a = positions.get(state.selectedId);
      const b = positions.get(rel.other);
      if (!a || !b) continue;
      rpos.push(a.x, a.y, a.z, b.x, b.y, b.z);
      relMeta.push({
        a: state.selectedId,
        b: rel.other,
        label: rel.edge.label || `${nodeById.get(state.selectedId)?.label} ↔ ${nodeById.get(rel.other)?.label}`,
      });
    }
  }
  relLine.geometry.dispose();
  const rg = new THREE.BufferGeometry();
  rg.setAttribute("position", new THREE.Float32BufferAttribute(rpos, 3));
  relLine.geometry = rg;
  relLine.computeLineDistances();
}

/* ---------- UI: legend, panel, menu, tooltip ---------- */

const categories = nodes.filter((n) => n.type === "category");
function renderLegend() {
  legendEl.innerHTML = "";
  const title = document.createElement("button");
  title.id = "legendTitle";
  title.type = "button";
  title.textContent = "Areas";
  title.addEventListener("click", showAll);
  legendEl.appendChild(title);
  for (const cat of categories) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "legendItem" + (state.iso.has(cat.category) ? " active" : "");
    b.setAttribute("aria-pressed", state.iso.has(cat.category) ? "true" : "false");
    const sw = document.createElement("span");
    sw.className = "swatch";
    sw.style.background = cat.color;
    b.appendChild(sw);
    b.appendChild(document.createTextNode(cat.label));
    b.addEventListener("click", () => {
      if (state.iso.has(cat.category)) state.iso.delete(cat.category);
      else state.iso.add(cat.category);
      renderLegend();
      refreshTargets();
      focusCamera(state.selectedId, { fit: true });
    });
    legendEl.appendChild(b);
  }
}
renderLegend();

function showAll() {
  state.iso.clear();
  state.hidden.clear();
  renderLegend();
  refreshTargets();
  focusCamera("root", { fit: true });
}

function renderPanel(node) {
  if (!node) {
    panel.innerHTML = '<div class="empty">Click a node to view its summary. Right-click a node to open its page. Drag to orbit, scroll to zoom.</div>';
    return;
  }
  const url = node.url ? `<a href="${node.url}" target="_blank" rel="noopener">${node.url}</a>` : "";
  panel.innerHTML =
    `<h2></h2>` +
    `<div class="meta">${node.type} · ${node.category || ""}</div>` +
    (url ? `<div class="meta">${url}</div>` : "") +
    `<div class="summary"></div>`;
  panel.querySelector("h2").textContent = node.label;
  panel.querySelector(".summary").textContent = node.summary || "—";
}
renderPanel(nodeById.get("root"));

let menuNode = null;
function closeMenu() {
  menu.hidden = true;
  menuNode = null;
}
window.addEventListener("pointerdown", (e) => {
  if (!menu.hidden && !menu.contains(e.target)) closeMenu();
});
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeMenu();
});
menu.addEventListener("pointerdown", (e) => e.stopPropagation());

function openMenu(node, x, y) {
  menuNode = node;
  menu.innerHTML = "";
  const label = document.createElement("div");
  label.className = "label";
  label.textContent = node.label;
  menu.appendChild(label);
  if (node.url) {
    const open = document.createElement("button");
    open.type = "button";
    open.textContent = `Open page · ${node.url}`;
    open.addEventListener("click", () => {
      window.open(node.url, "_blank", "noopener");
      closeMenu();
    });
    menu.appendChild(open);
  }
  const details = document.createElement("button");
  details.type = "button";
  details.textContent = "Details";
  details.addEventListener("click", () => {
    selectNode(menuNode.id);
    closeMenu();
  });
  menu.appendChild(details);
  menu.style.left = `${Math.min(x, window.innerWidth - 360)}px`;
  menu.style.top = `${Math.min(y, window.innerHeight - 120)}px`;
  menu.hidden = false;
}

function selectNode(id) {
  state.selectedId = id;
  renderPanel(nodeById.get(id));
  refreshTargets();
  focusCamera(id, { fit: state.iso.size > 0 });
}

searchInput.addEventListener("input", () => {
  state.query = searchInput.value;
  refreshTargets();
});

/* ---------- picking ---------- */

const raycaster = new THREE.Raycaster();
raycaster.params.Line.threshold = 0.5;
const pointer = new THREE.Vector2();
let rightDownAt = null;

function raycastAt(event) {
  pointer.x = (event.clientX / window.innerWidth) * 2 - 1;
  pointer.y = -(event.clientY / window.innerHeight) * 2 + 1;
  raycaster.setFromCamera(pointer, camera);
  const pickables = nodeMeshes.filter((m) => m.visible && m.userData.o > 0.1);
  return raycaster.intersectObjects(pickables, false);
}

function raycastLines() {
  const out = [];
  if (hierMeta.length && hierMat.opacity > 0.05) {
    const hits = raycaster.intersectObject(hierLine, false);
    if (hits.length) out.push({ hit: hits[0], meta: hierMeta });
  }
  if (relMeta.length && relMat.opacity > 0.05) {
    const hits = raycaster.intersectObject(relLine, false);
    if (hits.length) out.push({ hit: hits[0], meta: relMeta });
  }
  out.sort((a, b) => a.hit.distance - b.hit.distance);
  return out[0] || null;
}

renderer.domElement.addEventListener("pointermove", (event) => {
  if (event.buttons) {
    tooltip.hidden = true;
    return;
  }
  const hits = raycastAt(event);
  if (hits.length) {
    const u = hits[0].object.userData;
    renderer.domElement.style.cursor = "pointer";
    tooltip.textContent = u.node.label;
    tooltip.style.left = `${event.clientX + 14}px`;
    tooltip.style.top = `${event.clientY + 14}px`;
    tooltip.hidden = false;
    return;
  }
  renderer.domElement.style.cursor = "";
  const lineHit = raycastLines();
  if (lineHit) {
    const seg = Math.floor((lineHit.hit.index || 0) / 2);
    const meta = lineHit.meta[seg];
    if (meta) {
      tooltip.textContent = meta.label;
      tooltip.style.left = `${event.clientX + 14}px`;
      tooltip.style.top = `${event.clientY + 14}px`;
      tooltip.hidden = false;
      return;
    }
  }
  tooltip.hidden = true;
});
renderer.domElement.addEventListener("pointerleave", () => {
  tooltip.hidden = true;
  renderer.domElement.style.cursor = "";
});

renderer.domElement.addEventListener("pointerdown", (event) => {
  if (event.button === 2) {
    rightDownAt = { x: event.clientX, y: event.clientY };
    return;
  }
  const hits = raycastAt(event);
  if (!hits.length) return;
  const u = hits[0].object.userData;
  if (event.ctrlKey || event.metaKey) {
    if (u.node.type !== "root") {
      if (state.hidden.has(u.id)) state.hidden.delete(u.id);
      else state.hidden.add(u.id);
      refreshTargets();
    }
    return;
  }
  if (event.shiftKey) {
    if (u.node.type === "root") {
      showAll();
    } else if (u.node.category && !state.iso.has(u.node.category)) {
      state.iso.add(u.node.category);
      renderLegend();
      refreshTargets();
    }
  }
  selectNode(u.id);
});

renderer.domElement.addEventListener("contextmenu", (event) => {
  event.preventDefault();
  if (event.ctrlKey) return; // macOS ctrl+click = fade, never the menu
  if (rightDownAt) {
    const moved = Math.hypot(event.clientX - rightDownAt.x, event.clientY - rightDownAt.y);
    rightDownAt = null;
    if (moved > 6) return;
  }
  const hits = raycastAt(event);
  if (hits.length) openMenu(hits[0].object.userData.node, event.clientX, event.clientY);
  else closeMenu();
});

/* ---------- animate ---------- */

const startedAt = performance.now();
let lastT = startedAt;
function animate() {
  requestAnimationFrame(animate);
  const nowMs = performance.now();
  const dt = Math.min((nowMs - lastT) / 1000, 0.05);
  lastT = nowMs;
  const t = (nowMs - startedAt) / 1000;
  graph.rotation.y = Math.sin(t * 0.05) * 0.04;

  for (const m of nodeMeshes) {
    const u = m.userData;
    const n = u.node;
    if (n.type === "category") m.rotation.y = t * 0.25;
    const selected = u.id === state.selectedId;
    const targetO = u.key === 2 ? 1 : u.key === 1 ? 0.28 : 0;
    const targetS = u.key === 2 ? (selected ? 1.35 : 1) : u.key === 1 ? 0.85 : 0.0001;
    if (t >= u.animStart) {
      u.o = THREE.MathUtils.damp(u.o, targetO, 5.5, dt);
      m.scale.setScalar(THREE.MathUtils.damp(m.scale.x, targetS, 5.5, dt));
    }
    m.material.opacity = u.o;
    m.visible = u.o > 0.02;
    if (u.ring) u.ring.material.opacity = 0.35 * u.o;
    m.material.emissiveIntensity = selected ? 0.7 : searchHits && searchHits.has(u.id) ? 0.55 : baseEmissive(n);
  }

  if (settling) {
    let moving = false;
    for (const [id, target] of leafTargets) {
      const m = meshById.get(id);
      if (!m) continue;
      m.position.x = THREE.MathUtils.damp(m.position.x, target.x, 6, dt);
      m.position.y = THREE.MathUtils.damp(m.position.y, target.y, 6, dt);
      m.position.z = THREE.MathUtils.damp(m.position.z, target.z, 6, dt);
      positions.get(id)?.copy(m.position);
      if (m.position.distanceToSquared(target) > 0.0004) moving = true;
    }
    rebuildEdges();
    if (!moving) settling = false;
  }

  const hierTarget = hierMeta.length ? 0.35 : 0;
  const relTarget = relMeta.length ? 0.3 : 0;
  hierMat.opacity = THREE.MathUtils.damp(hierMat.opacity, hierTarget, 6, dt);
  relMat.opacity = THREE.MathUtils.damp(relMat.opacity, relTarget, 6, dt);
  hierLine.visible = hierMat.opacity > 0.02;
  relLine.visible = relMat.opacity > 0.02;

  if (camGoalPos && camGoalTarget) {
    const k = 1 - Math.exp(-5 * dt);
    camera.position.lerp(camGoalPos, k);
    controls.target.lerp(camGoalTarget, k);
    if (camera.position.distanceToSquared(camGoalPos) < 0.05) {
      camera.position.copy(camGoalPos);
      controls.target.copy(camGoalTarget);
      camGoalPos = null;
      camGoalTarget = null;
    }
  }

  controls.update();
  renderer.render(scene, camera);
}

window.addEventListener("resize", () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  bgResize();
});

/* ---------- prefs (settings panel) ---------- */

const LIGHT_FOG = 0xeef4f0;
function applyPrefs(p, immediate = false) {
  document.body.classList.toggle("light", p.theme === "light");
  scene.fog.color.set(p.theme === "light" ? LIGHT_FOG : FOG_COLOR);
  bg.style.display = p.bg === false ? "none" : "";
  applySpacing(Number(p.spacing) || 1.2, immediate);
}
window.addEventListener("mindmap:prefs", (e) => applyPrefs(e.detail || {}));

refreshTargets();
applyPrefs(window.MindMapLibrary?.prefs?.() || {}, true);
animate();
