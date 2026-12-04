/* Mind Map 3D — local-first map library.
 * Maps are stored in IndexedDB (no cloud). Last-opened map id lives in
 * localStorage. Exposes window.MindMapLibrary used by app.js at boot and
 * wires the studio toolbar (generate / library / export / import).
 */

const DB_NAME = "mind-map-3d";
const STORE = "maps";
const LAST_KEY = "mindmap:lastId";

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) {
        req.result.createObjectStore(STORE, { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

const reqp = (req) =>
  new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

async function saveMap(record) {
  const db = await openDb();
  const tx = db.transaction(STORE, "readwrite");
  await reqp(tx.objectStore(STORE).put(record));
  return record;
}

async function getMap(id) {
  const db = await openDb();
  const tx = db.transaction(STORE, "readonly");
  return reqp(tx.objectStore(STORE).get(id));
}

async function listMaps() {
  const db = await openDb();
  const tx = db.transaction(STORE, "readonly");
  const all = await reqp(tx.objectStore(STORE).getAll());
  return all.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

async function deleteMap(id) {
  const db = await openDb();
  const tx = db.transaction(STORE, "readwrite");
  await reqp(tx.objectStore(STORE).delete(id));
}

function validGraph(data) {
  return (
    data &&
    Array.isArray(data.nodes) &&
    Array.isArray(data.edges) &&
    data.nodes.length > 0 &&
    data.nodes.every((n) => n && typeof n.id === "string" && typeof n.label === "string")
  );
}

async function persistAndOpen(data, name, sourceUrl) {
  const id = crypto.randomUUID();
  await saveMap({
    id,
    name: name || data.nodes[0]?.label || "Untitled map",
    sourceUrl: sourceUrl || data.nodes[0]?.url || null,
    createdAt: Date.now(),
    data,
  });
  localStorage.setItem(LAST_KEY, id);
  location.reload();
}

async function resolveInitialGraph() {
  const lastId = localStorage.getItem(LAST_KEY);
  if (lastId) {
    try {
      const rec = await getMap(lastId);
      if (rec && validGraph(rec.data)) return { name: rec.name, data: rec.data, id: rec.id };
    } catch {
      /* fall through to sample */
    }
  }
  const data = await (await fetch("./data.json")).json();
  return { name: data.nodes?.[0]?.label || "Sample map", data, id: null };
}

function exportCurrent() {
  const current = window.__mindmapCurrent;
  if (!current) return;
  const blob = new Blob([JSON.stringify(current.data, null, 2)], {
    type: "application/json",
  });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${current.name.replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "-").toLowerCase() || "mind-map"}.mindmap.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

function setStatus(text, busy) {
  const el = document.getElementById("studioStatus");
  if (el) el.textContent = text || "";
  const btn = document.getElementById("genBtn");
  if (btn) btn.disabled = !!busy;
}

async function generate() {
  const input = document.getElementById("urlInput");
  const url = input?.value.trim();
  if (!url) return setStatus("Paste a URL first.");
  setStatus(`Crawling ${url} … this can take a minute.`, true);
  try {
    const res = await fetch("/api/crawl", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url, maxPages: 150 }),
    });
    const out = await res.json();
    if (!out.ok) throw new Error(out.error || "Crawl failed");
    if (!validGraph(out.data)) throw new Error("Crawl returned an empty graph");
    setStatus(`Mapped ${out.data.nodes.length} pages. Saving…`);
    await persistAndOpen(out.data, out.data.nodes[0].label, url);
  } catch (err) {
    setStatus(`Failed: ${err.message || err}`);
  }
}

async function renderLibrary() {
  const box = document.getElementById("libPanel");
  if (!box) return;
  const maps = await listMaps();
  const currentId = window.__mindmapCurrent?.id;
  box.innerHTML = maps.length
    ? ""
    : '<div class="libEmpty">No saved maps yet. Generate one from a URL or import a JSON file.</div>';
  for (const m of maps) {
    const row = document.createElement("div");
    row.className = "libRow";
    const meta = document.createElement("button");
    meta.type = "button";
    meta.className = "libLoad";
    const when = m.createdAt ? new Date(m.createdAt).toLocaleString() : "";
    meta.innerHTML = `<strong></strong><span>${m.data.nodes.length} nodes · ${when}</span>`;
    meta.querySelector("strong").textContent = (m.id === currentId ? "● " : "") + m.name;
    meta.addEventListener("click", () => {
      localStorage.setItem(LAST_KEY, m.id);
      location.reload();
    });
    const del = document.createElement("button");
    del.type = "button";
    del.className = "libDel";
    del.textContent = "Delete";
    del.addEventListener("click", async () => {
      await deleteMap(m.id);
      if (m.id === currentId) {
        localStorage.removeItem(LAST_KEY);
        location.reload();
      } else {
        renderLibrary();
      }
    });
    row.appendChild(meta);
    row.appendChild(del);
    box.appendChild(row);
  }
}

function wireToolbar() {
  document.getElementById("genBtn")?.addEventListener("click", generate);
  document.getElementById("urlInput")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") generate();
    e.stopPropagation();
  });
  document.getElementById("exportBtn")?.addEventListener("click", exportCurrent);
  const fileInput = document.getElementById("importFile");
  document.getElementById("importBtn")?.addEventListener("click", () => fileInput?.click());
  fileInput?.addEventListener("change", async () => {
    const file = fileInput.files?.[0];
    fileInput.value = "";
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      if (!validGraph(data)) throw new Error("Not a valid mind map JSON");
      setStatus(`Importing ${data.nodes.length} nodes…`);
      await persistAndOpen(data, file.name.replace(/\.mindmap\.json$|\.json$/i, ""));
    } catch (err) {
      setStatus(`Import failed: ${err.message || err}`);
    }
  });
  const libToggle = document.getElementById("libBtn");
  const libPanel = document.getElementById("libPanel");
  libToggle?.addEventListener("click", async () => {
    const opening = libPanel.hidden;
    libPanel.hidden = !opening;
    if (opening) await renderLibrary();
  });
  document.addEventListener("pointerdown", (e) => {
    if (!libPanel.hidden && !libPanel.contains(e.target) && !e.target.closest("#libBtn")) {
      libPanel.hidden = true;
    }
  });
  const studio = document.getElementById("studio");
  studio?.addEventListener("click", (e) => {
    const toggle = e.target.closest("#studioToggle");
    if (!toggle) return;
    const collapsed = studio.classList.toggle("collapsed");
    toggle.setAttribute("aria-expanded", collapsed ? "false" : "true");
    toggle.setAttribute("aria-label", collapsed ? "Open studio" : "Close studio");
    toggle.setAttribute("data-tip", collapsed ? "Studio" : "Close studio");
    if (collapsed) {
      libPanel.hidden = true;
      const sp = document.getElementById("settingsPanel");
      if (sp) sp.hidden = true;
    }
  });
}

/* ---------- prefs (settings panel) ---------- */

const PREFS_KEY = "mindmap:prefs";
function loadPrefs() {
  try {
    return { theme: "dark", bg: true, spacing: 1.2, ...JSON.parse(localStorage.getItem(PREFS_KEY) || "{}") };
  } catch {
    return { theme: "dark", bg: true, spacing: 1.2 };
  }
}
let prefs = loadPrefs();
function emitPrefs() {
  localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  window.dispatchEvent(new CustomEvent("mindmap:prefs", { detail: { ...prefs } }));
}

function wireSettings() {
  const panel = document.getElementById("settingsPanel");
  const themeBtn = document.getElementById("themeBtn");
  const bgToggle = document.getElementById("bgToggle");
  const slider = document.getElementById("spacingSlider");
  const spacingVal = document.getElementById("spacingVal");
  if (!panel || !themeBtn || !bgToggle || !slider) return;

  const themeIcon = document.getElementById("themeIcon");
  const syncTheme = () => {
    const light = prefs.theme === "light";
    if (themeIcon) themeIcon.src = light ? "./icons/moon.svg" : "./icons/sun.svg";
    themeBtn.setAttribute("data-tip", light ? "Dark theme" : "Light theme");
  };
  syncTheme();
  const syncBg = () => {
    const on = prefs.bg !== false;
    bgToggle.setAttribute("aria-pressed", on ? "true" : "false");
    bgToggle.setAttribute("data-tip", on ? "Background on" : "Background off");
  };
  syncBg();
  slider.value = String(prefs.spacing ?? 1.2);
  spacingVal.textContent = Number(slider.value).toFixed(1);

  document.getElementById("settingsBtn")?.addEventListener("click", () => {
    panel.hidden = !panel.hidden;
  });
  document.addEventListener("pointerdown", (e) => {
    if (!panel.hidden && !panel.contains(e.target) && !e.target.closest("#settingsBtn")) {
      panel.hidden = true;
    }
  });
  themeBtn.addEventListener("click", () => {
    prefs.theme = prefs.theme === "light" ? "dark" : "light";
    syncTheme();
    emitPrefs();
  });
  bgToggle.addEventListener("click", () => {
    prefs.bg = !(prefs.bg !== false);
    syncBg();
    emitPrefs();
  });
  slider.addEventListener("input", () => {
    prefs.spacing = Number(slider.value);
    spacingVal.textContent = prefs.spacing.toFixed(1);
    emitPrefs();
  });
}

window.MindMapLibrary = { resolveInitialGraph, saveMap, listMaps, deleteMap, exportCurrent, prefs: () => ({ ...prefs }) };

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => { wireToolbar(); wireSettings(); });
} else {
  wireToolbar();
  wireSettings();
}
