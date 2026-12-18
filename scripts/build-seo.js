#!/usr/bin/env node
/**
 * build-seo.js — turns the generic working tree into a `dist/` that carries the
 * real, site-specific SEO (domain, canonical, Open Graph, sitemap, robots, config).
 *
 * The committed repo stays a GENERIC template (no site info). This script is the
 * only place real values enter, and it reads them from (in order):
 *   1. process.env.SEO_BASE / process.env.AMMO_BASE   (Netlify CI env vars)
 *   2. seo.local.json  (gitignored, hand-written / generated locally)
 *   3. generic fallbacks (empty) — a bare build still produces a working, leak-free site.
 *
 * Output: dist/ (copy of the app) with:
 *   - index.html  → canonical + og:url + absolute og:image + JSON-LD injected
 *   - robots.txt  → generated (Allow all + Sitemap)
 *   - sitemap.xml → generated
 *   - config.local.js → real window.LX_CONFIG overrides (ammoBase + seo)
 *
 * Usage:
 *   node scripts/build-seo.js            # build dist/
 *   netlify build && netlify deploy      # CI (env vars)
 *   netlify deploy --dir dist            # local, after building
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');

const SKIP_DIRS = new Set([
  '.git', 'dist', 'node_modules', '.netlify',
  // dev-only (never served by the site) + Netlify/CF/Vercel server-side dirs:
  // keep them out of the public dist/ deploy
  'docs', 'scripts', 'test', 'functions', 'netlify', '_functions',
]);
// Files that must NEVER be published to the site (real values / host config /
// adapters / prose). NOTE: seo.local.json holds gitignored REAL site values.
const SKIP_FILES = new Set([
  'seo.local.json',
  'seo.example.json',
  'ammo.manifest.example.json',
  'netlify.toml', 'vercel.json', 'api/proxy.js',
  'proxy.mjs', 'worker.mjs',
  'LICENSE', 'README.md',
  '.gitignore',
]);

// ── Resolve real values (env > seo.local.json > generic) ───────────────────
function readSeoLocal() {
  const f = path.join(ROOT, 'seo.local.json');
  if (fs.existsSync(f)) {
    try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) {
      console.warn('[build-seo] seo.local.json 解析失败，忽略：', e.message);
    }
  }
  return {};
}
const local = readSeoLocal();
const env = process.env;
const seoBase = (env.SEO_BASE || local.seoBase || local.seo && local.seo.siteUrl || '').trim().replace(/\/+$/, '');
// ammoBase defaults to the PUBLIC built-in demo gateway, so every deploy ships the demo
// out of the box; a deployer overrides it via AMMO_BASE env or seo.local.json.
const DEMO_AMMO = 'https://music-ammo-api-gateway.xlz767.dpdns.org';
const ammoBase = (env.AMMO_BASE || local.ammoBase || DEMO_AMMO).trim().replace(/\/+$/, '');
const siteName = env.SEO_NAME || (local.seo && local.seo.siteName) || 'LX Music Web Shell';
const siteDesc = env.SEO_DESC || (local.seo && local.seo.siteDesc) ||
  'A source-agnostic music search & playback web shell with pluggable resolver backends.';
console.log(`[build-seo] seoBase=${seoBase || '(generic)'} ammoBase=${ammoBase || '(generic)'}`);

// ── Copy working tree → dist ───────────────────────────────────────────────
function copyTree(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    if (entry.isFile() && SKIP_FILES.has(entry.name)) continue;
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyTree(s, d);
    else fs.copyFileSync(s, d);
  }
}
fs.rmSync(DIST, { recursive: true, force: true });
copyTree(ROOT, DIST);

// ── Post-process dist/index.html (inject domain-bearing SEO) ────────────────
const idx = path.join(DIST, 'index.html');
let html = fs.readFileSync(idx, 'utf8');
const injects = [];
if (seoBase) {
  injects.push(`<link rel="canonical" href="${seoBase}/">`);
  injects.push(`<meta property="og:url" content="${seoBase}">`);
  injects.push(`<meta name="twitter:site" content="">`); // noop-safe
  // make relative OG images absolute
  html = html.replace(/content="icons\/icon-512\.png"/g, `content="${seoBase}/icons/icon-512.png"`);
  const ld = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'WebApplication',
    name: siteName,
    description: siteDesc,
    url: `${seoBase}/`,
    applicationCategory: 'MultimediaApplication',
    operatingSystem: 'Web',
    browserRequirements: 'JavaScript enabled',
  }, null, 2);
  injects.push(`<script type="application/ld+json">${ld}</script>`);
}
if (injects.length) {
  // insert right before </head>
  html = html.replace('</head>', injects.join('\n  ') + '\n  </head>');
  fs.writeFileSync(idx, html);
}

// ── robots.txt ──────────────────────────────────────────────────────────────
const robots = 'User-agent: *\n'
  + 'Allow: /\n'
  + (seoBase ? `Sitemap: ${seoBase}/sitemap.xml\n` : '')
  + '\n';
fs.writeFileSync(path.join(DIST, 'robots.txt'), robots);

// ── sitemap.xml ─────────────────────────────────────────────────────────────
const base = seoBase || '';
const urls = [
  { loc: `${base}/`, freq: 'weekly', prio: '1.0' },
];
const sitemap = `<?xml version="1.0" encoding="UTF-8"?>\n`
  + `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n`
  + urls.map((u) =>
    `  <url>\n    <loc>${u.loc}</loc>\n    <changefreq>${u.freq}</changefreq>\n    <priority>${u.prio}</priority>\n  </url>`
  ).join('\n')
  + `\n</urlset>\n`;
fs.writeFileSync(path.join(DIST, 'sitemap.xml'), sitemap);

// ── config.local.js (real overrides; generic clone ships without it) ───────
const localJs = `/* Generated by scripts/build-seo.js — DO NOT COMMIT (site-specific values). */\n`
  + `(function () {\n`
  + `  if (!window.LX_CONFIG) return;\n`
  + `  if (${JSON.stringify(ammoBase)}) window.LX_CONFIG.ammoBase = ${JSON.stringify(ammoBase)};\n`
  + `  window.LX_CONFIG.seo = Object.assign(window.LX_CONFIG.seo || {}, {\n`
  + `    siteUrl: ${JSON.stringify(seoBase)},\n`
  + `    siteName: ${JSON.stringify(siteName)},\n`
  + `    siteDesc: ${JSON.stringify(siteDesc)}\n`
  + `  });\n`
  + `})();\n`;
fs.writeFileSync(path.join(DIST, 'config.local.js'), localJs);

// ── Content-hash immutable assets (CDN/SW cache by CONTENT, not ?v=) ─────────
// Rename dist/ code + image + manifest assets to <name>.<8hex>.<ext>; rewrite the
// refs inside index.html + manifest.webmanifest; emit dist/_headers so hashed files
// cache immutable for a year while index.html / sw.js revalidate. Unchanged assets
// keep the SAME URL across deploys → the CDN edge stays hot and users do NOT
// re-download everything on every deploy (the old ?v= bump forced that each time).
const HASH_EXTS = new Set(['.js', '.css', '.png', '.svg', '.webmanifest']);
const SKIP_HASH = new Set(['sw.js']); // sw.js keeps a stable URL (served no-cache)
const hashBuf = (b) => crypto.createHash('sha256').update(b).digest('hex').slice(0, 8);
const refMap = {};      // basename -> hashed basename (basenames are unique in this tree)
const hashedPaths = []; // hashed relPaths (for _headers)
function hashAssets(dir, rel) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    const entryRel = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) { hashAssets(p, entryRel); continue; }
    const ext = path.extname(entry.name);
    if (SKIP_HASH.has(entry.name) || !HASH_EXTS.has(ext)) continue;
    const h = hashBuf(fs.readFileSync(p));
    const newBase = entry.name.replace(ext, `.${h}${ext}`);
    fs.renameSync(p, path.join(dir, newBase));
    refMap[entry.name] = newBase;
    hashedPaths.push(entryRel.replace(entry.name, newBase));
  }
}
hashAssets(DIST, '');

// Rewrite asset refs (by unique basename) in index.html + the (now-renamed) manifest.
const oldNames = Object.keys(refMap).sort((a, b) => b.length - a.length); // longest first
function rewriteRefs(file) {
  const f = path.join(DIST, file);
  if (!fs.existsSync(f)) return;
  let t = fs.readFileSync(f, 'utf8');
  for (const oldB of oldNames) t = t.split(oldB).join(refMap[oldB]);
  fs.writeFileSync(f, t);
}
rewriteRefs('index.html');
rewriteRefs(refMap['manifest.webmanifest'] || 'manifest.webmanifest');

// Emit dist/_headers: hashed files immutable 1y; index.html + sw.js revalidate.
const IMMUT = 'Cache-Control: public, max-age=31536000, immutable';
const headerLines = hashedPaths.map((rp) => {
  const extra = rp.endsWith('.webmanifest') ? '\n  Content-Type: application/manifest+json' : '';
  return `/${rp}\n  ${IMMUT}${extra}`;
});
headerLines.push('/sw.js\n  Cache-Control: no-cache');
headerLines.push('/index.html\n  Cache-Control: public, max-age=0, must-revalidate');
fs.writeFileSync(path.join(DIST, '_headers'), headerLines.join('\n') + '\n');

console.log(`[build-seo] content-hashed ${Object.keys(refMap).length} assets; wrote dist/_headers (immutable)`);
console.log(`[build-seo] wrote dist/ (robots.txt, sitemap.xml, config.local.js${seoBase ? ', injected SEO' : ', generic'})`);
console.log('[build-seo] deploy with: netlify deploy --dir dist');
