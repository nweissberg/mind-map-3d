#!/usr/bin/env node
/* Mind Map 3D — zero-dependency local server.
 * Serves the app statically and exposes POST /api/crawl { url, maxPages }
 * which BFS-crawls a site (same origin) and returns a graph in the shape
 * the renderer expects: { generatedAt, stats, nodes, edges }.
 */
import http from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8901);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

/* ---------------- crawler ---------------- */

const SKIP_EXT = new Set([
  ".png", ".jpg", ".jpeg", ".gif", ".svg", ".webp", ".ico", ".css", ".js",
  ".mjs", ".map", ".xml", ".pdf", ".zip", ".rar", ".7z", ".tar", ".gz",
  ".mp4", ".mp3", ".wav", ".ogg", ".webm", ".avi", ".mov", ".woff",
  ".woff2", ".ttf", ".otf", ".eot", ".doc", ".docx", ".xls", ".xlsx",
]);

const PALETTE = [
  "#1B8755", "#0E9F8A", "#3FA34D", "#2AA7C7", "#2C7A7B", "#3E63DD",
  "#E07B39", "#C94F4F", "#D9B23A", "#6BA3D6", "#8C5BC7", "#C75B97",
];

const decodeEntities = (s) =>
  s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .trim();

const slugify = (s) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);

const shortHash = (s) => {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return h.toString(36);
};

function extract(html, pageUrl) {
  const titleM = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const ogTitle = html.match(
    /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i,
  );
  const descM =
    html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i) ||
    html.match(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']*)["']/i);
  const links = [];
  const linkRe = /href\s*=\s*["']([^"']+)["']/gi;
  let m;
  while ((m = linkRe.exec(html))) {
    const raw = m[1].trim();
    if (!raw || /^(mailto:|tel:|javascript:|data:)/i.test(raw)) continue;
    let u;
    try {
      u = new URL(raw, pageUrl);
    } catch {
      continue;
    }
    if (u.protocol !== "http:" && u.protocol !== "https:") continue;
    u.hash = "";
    links.push(u.toString());
  }
  return {
    title: decodeEntities(titleM?.[1] || ogTitle?.[1] || ""),
    description: decodeEntities(descM?.[1] || "").slice(0, 400),
    links: [...new Set(links)],
  };
}

async function fetchPage(url, timeoutMs = 12000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      redirect: "follow",
      headers: {
        "user-agent": "mind-map-3d/1.0 (+local crawler)",
        accept: "text/html,application/xhtml+xml",
      },
    });
    const type = res.headers.get("content-type") || "";
    if (!res.ok || !type.includes("html")) return null;
    const html = await res.text();
    return { html: html.slice(0, 2_000_000), finalUrl: res.url || url };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function crawl(startInput, maxPages) {
  const start = new URL(/^https?:\/\//i.test(startInput) ? startInput : `https://${startInput}`);
  start.hash = "";
  const origin = start.origin;
  const limit = Math.max(1, Math.min(Number(maxPages) || 150, 400));

  const visited = new Map(); // url -> { id, parentUrl, depth }
  const pages = new Map(); // url -> { title, description, links }
  const queue = [{ url: start.toString(), parentUrl: null, depth: 0 }];

  const idFor = (url, depth) => {
    const u = new URL(url);
    if (depth === 0) return "root";
    const seg = u.pathname.split("/").filter(Boolean);
    const base = slugify(seg[seg.length - 1] || u.hostname) || "page";
    const pref = depth === 1 ? "cat" : depth === 2 ? "sec" : "art";
    return `${pref}:${base}-${shortHash(url)}`;
  };

  let inFlight = 0;
  let idx = 0;
  await new Promise((done) => {
    const pump = () => {
      while (inFlight < 6 && idx < queue.length && visited.size < limit) {
        const item = queue[idx++];
        const key = item.url;
        if (visited.has(key)) continue;
        visited.set(key, { parentUrl: item.parentUrl, depth: item.depth });
        inFlight++;
        fetchPage(key).then((page) => {
          inFlight--;
          if (page) {
            pages.set(key, extract(page.html, page.finalUrl));
            if (visited.size < limit) {
              for (const link of pages.get(key).links) {
                if (visited.size + idx >= limit * 3) break; // bound queue growth
                if (visited.has(link)) continue;
                let lu;
                try {
                  lu = new URL(link);
                } catch {
                  continue;
                }
                if (lu.origin !== origin) continue;
                if (SKIP_EXT.has(path.posix.extname(lu.pathname).toLowerCase())) continue;
                queue.push({ url: link, parentUrl: key, depth: item.depth + 1 });
              }
            }
          }
          if ((idx >= queue.length && inFlight === 0) || visited.size >= limit) return done();
          pump();
        });
      }
      if (idx >= queue.length && inFlight === 0) done();
    };
    pump();
  });

  // Build nodes/edges in renderer shape.
  const nodes = [];
  const edges = [];
  const idByUrl = new Map();
  const catOfUrl = new Map(); // url -> depth-1 ancestor url
  for (const [url, meta] of visited) idByUrl.set(url, idFor(url, meta.depth));

  // Resolve depth-1 ancestor for coloring.
  const rootUrl = start.toString();
  const depth1Ancestor = (url) => {
    let cur = url;
    let guard = 0;
    while (guard++ < 64) {
      const meta = visited.get(cur);
      if (!meta || !meta.parentUrl) return cur === rootUrl ? null : cur;
      if (meta.parentUrl === rootUrl) return cur;
      cur = meta.parentUrl;
    }
    return cur;
  };

  const cleanLabel = (title, url) => {
    let t = (title || "").split(/\s[|–—]\s/)[0].trim();
    if (!t) {
      const seg = new URL(url).pathname.split("/").filter(Boolean);
      t = (seg[seg.length - 1] || new URL(url).hostname).replace(/[-_]+/g, " ");
      t = t.charAt(0).toUpperCase() + t.slice(1);
    }
    return t.slice(0, 140);
  };

  const catLabels = new Map();
  const catColors = new Map();
  for (const [url, meta] of visited) {
    const anc = meta.depth === 0 ? null : depth1Ancestor(url);
    catOfUrl.set(url, anc);
    if (anc && !catColors.has(anc)) {
      const idxC = catColors.size % PALETTE.length;
      catColors.set(anc, PALETTE[idxC]);
      catLabels.set(anc, cleanLabel(pages.get(anc)?.title, anc));
    }
  }

  for (const [url, meta] of visited) {
    const page = pages.get(url) || { title: "", description: "", links: [] };
    const depth = meta.depth;
    const type = depth === 0 ? "root" : depth === 1 ? "category" : depth === 2 ? "section" : "article";
    const anc = catOfUrl.get(url);
    const parentPage = meta.parentUrl ? pages.get(meta.parentUrl) : null;
    nodes.push({
      id: idByUrl.get(url),
      label: cleanLabel(page.title, url),
      type,
      url,
      summary:
        page.description ||
        (depth === 0
          ? `Crawl of ${origin} (${visited.size} pages).`
          : `Page discovered under ${cleanLabel(parentPage?.title || "", meta.parentUrl || url)}.`),
      color: depth === 0 ? "#0B3D2E" : catColors.get(anc) || PALETTE[0],
      category: depth === 0 ? "root" : catLabels.get(anc) || "Pages",
    });
    if (meta.parentUrl && idByUrl.has(meta.parentUrl)) {
      edges.push({ source: idByUrl.get(meta.parentUrl), target: idByUrl.get(url), type: "hierarchy" });
    }
  }

  // Related edges: cross-links between crawled pages (not the BFS parent).
  const seen = new Set();
  const perNode = new Map();
  let relatedCount = 0;
  for (const [url, page] of pages) {
    const from = idByUrl.get(url);
    if (!from) continue;
    for (const link of page.links) {
      if (relatedCount >= 3000) break;
      const to = idByUrl.get(link);
      if (!to || to === from) continue;
      if (visited.get(url)?.parentUrl === link || visited.get(link)?.parentUrl === url) continue;
      const k = from < to ? `${from}|${to}` : `${to}|${from}`;
      if (seen.has(k)) continue;
      if ((perNode.get(from) || 0) >= 8 || (perNode.get(to) || 0) >= 8) continue;
      seen.add(k);
      perNode.set(from, (perNode.get(from) || 0) + 1);
      perNode.set(to, (perNode.get(to) || 0) + 1);
      edges.push({ source: from, target: to, type: "related" });
      relatedCount++;
    }
  }

  const count = (t) => nodes.filter((n) => n.type === t).length;
  return {
    generatedAt: new Date().toISOString(),
    stats: {
      pages: visited.size,
      categories: count("category"),
      sections: count("section"),
      articles: count("article"),
      origin,
    },
    nodes,
    edges,
  };
}

/* ---------------- http server ---------------- */

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, `http://${req.headers.host}`);

  if (u.pathname === "/api/crawl" && req.method === "POST") {
    let body = "";
    req.on("data", (c) => {
      body += c;
      if (body.length > 64_000) req.destroy();
    });
    req.on("end", async () => {
      try {
        const { url, maxPages } = JSON.parse(body || "{}");
        if (!url) throw new Error("Missing url");
        const data = await crawl(url, maxPages);
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: true, data }));
      } catch (err) {
        res.writeHead(400, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: false, error: String(err?.message || err) }));
      }
    });
    return;
  }

  // Static files (path-traversal safe).
  let rel = decodeURIComponent(u.pathname);
  if (rel === "/" || rel === "") rel = "/index.html";
  const file = path.normalize(path.join(ROOT, rel));
  if (!file.startsWith(ROOT)) {
    res.writeHead(403);
    return res.end("Forbidden");
  }
  try {
    const buf = await readFile(file);
    res.writeHead(200, { "content-type": MIME[path.extname(file).toLowerCase()] || "application/octet-stream" });
    res.end(buf);
  } catch {
    res.writeHead(404);
    res.end("Not found");
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`Mind Map 3D → http://127.0.0.1:${PORT}`);
});
