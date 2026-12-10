import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DOC_ARTICLES } from "../public/docs/doc-navigation.mjs";

const siteRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const docsRoot = resolve(siteRoot, "public/docs");
const fingerprint = createHash("sha256");
for (const name of ["assets/docs-page.js", "docs/doc-layout.css", "docs/tokens.css"]) {
  fingerprint.update(await readFile(resolve(siteRoot, "public", name)));
}
const assetVersion = fingerprint.digest("hex").slice(0, 16);
const homepagePath = resolve(siteRoot, "public/index.html");
const homepage = await readFile(homepagePath, "utf8");
const tokenVersion = createHash("sha256").update(await readFile(resolve(siteRoot, "public/assets/token-page.js"))).digest("hex").slice(0, 16);
await writeFile(homepagePath, homepage.replace(
  /\/docs\/doc-layout\.css\?v=[^"\s]+/g, `/docs/doc-layout.css?v=${assetVersion}`).replace(
  /\/assets\/token-page\.js\?v=[^"\s]+/g, `/assets/token-page.js?v=${tokenVersion}`));

const pages = {
  "": "Leandata API Documentation",
  "market/overview": "Market API Overview & Authentication",
  "market/stocks": "US Stock Market Data API",
  "market/options": "Options Market Data API",
  "market/indices": "Index Market Data API",
  "market/research-signals": "Research Signals API",
  "market/crypto-news": "Crypto & News API",
  "market/cn": "China Market Data API",
  "universes": "Universe Member Lists",
  "financial/eodhd": "Corporate Events",
  "financial": "Financial Data Sources",
  "financial/regular": "Regular / FMP Financial API",
  "financial/morningstar": "Morningstar Fundamentals API",
  "financial/sec": "SEC Fundamentals API",
  "financial/statements": "Financial Statements API",
  "financial/ratios-growth": "Financial Ratios & Growth API",
  "bulk/download": "Bulk Data Download",
  "realtime/websocket": "WebSocket Realtime API",
  "realtime/subscriptions": "WebSocket Subscriptions & Messages",
  "data-updates": "Leandata Data Update Schedule",
  "status": "Leandata Service Status",
  "usage": "Leandata Usage Statistics",
};

for (const article of Object.values(DOC_ARTICLES)) {
  pages[article.path.slice("/docs/".length).replace(/\/$/, "")] = article.label;
}

const legacyMorningstarPages = {
  "/docs/financial/morningstar/morningstar-pit/": "/docs/financial/morningstar/",
  "/docs/financial/morningstar/morningstar-processing/": "/docs/financial/morningstar/",
  "/docs/financial/morningstar/morningstar-fields/": "/docs/financial/morningstar/morningstar-history/",
};

// Publish exactly the routes bundled into the reader, with a fixed deploy allowlist.
const articleIndexes = [...Object.keys(DOC_ARTICLES), ...Object.keys(legacyMorningstarPages)].sort().map(path => {
  if (!/^\/docs\/(?:[a-z0-9-]+\/)+$/.test(path)) throw new Error(`Invalid article path: ${path}`);
  return path.slice(1) + "index.html";
});
const deployScript = resolve(siteRoot, "../ops/deploy_docs_static.py");
const deploySource = await readFile(deployScript, "utf8");
const marker = /# BEGIN GENERATED ARTICLE FILES[\s\S]*?# END GENERATED ARTICLE FILES/;
if (!marker.test(deploySource)) throw new Error("Deployment article allowlist marker missing");
await writeFile(deployScript, deploySource.replace(marker,
  "# BEGIN GENERATED ARTICLE FILES\nDOC_ARTICLE_INDEXES = (\n"
  + articleIndexes.map(path => `    ${JSON.stringify(path)},`).join("\n")
  + "\n)\n# END GENERATED ARTICLE FILES"));

function html(title) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${title} — Leandata Docs</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Instrument+Serif:ital@0;1&family=IBM+Plex+Sans:wght@400;500;600&family=IBM+Plex+Mono:wght@400;500;600&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/docs/tokens.css?v=${assetVersion}">
<link rel="stylesheet" href="/docs/doc-layout.css?v=${assetVersion}">
<style>
  html, body { margin: 0; padding: 0; height: 100%; background: #fff; }
  body { font-family: "IBM Plex Sans", system-ui, sans-serif; }
  #root { height: 100%; }
</style>
</head>
<body>
<div id="root"></div>
<script src="/language.js"></script>
<script defer src="/assets/docs-page.js?v=${assetVersion}"></script>
</body>
</html>
`;
}

await Promise.all(Object.entries(pages).map(async ([relativePath, title]) => {
  const directory = relativePath ? resolve(docsRoot, relativePath) : docsRoot;
  await mkdir(directory, { recursive: true });
  await writeFile(resolve(directory, "index.html"), html(title));
}));

// Keep bookmarks useful while presenting the shorter customer guide.
for (const [path, target] of Object.entries(legacyMorningstarPages)) {
  const directory = resolve(siteRoot, "public", path.slice(1));
  await mkdir(directory, { recursive: true });
  await writeFile(resolve(directory, "index.html"), `<!doctype html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="0;url=${target}"><title>Morningstar fundamentals — LeanData</title></head>
<body><p><a href="${target}">Morningstar fundamentals / Morningstar 基本面</a></p></body></html>
`);
}

// Old operator URLs remain harmless static notices for existing bookmarks.
for (const id of ["post-admin-login", "get-admin-pending", "post-admin-approve", "post-admin-reject"]) {
  const directory = resolve(docsRoot, "market/overview", id);
  await mkdir(directory, { recursive: true });
  await writeFile(resolve(directory, "index.html"), `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Documentation page retired — LeanData</title><meta name="robots" content="noindex"></head>
<body><main><h1>Documentation page retired / 文档已移除</h1><p>This page is not part of the customer API. 此页面不属于客户接口文档。</p><a href="/docs/market/overview/">API overview / 接入总览</a></main></body></html>
`);
}
