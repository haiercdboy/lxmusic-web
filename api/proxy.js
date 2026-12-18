// Vercel Serverless Function — CORS proxy for LX Music Web Shell.
// Mounted at /api/proxy (and reachable at /proxy via the rewrite in vercel.json).
//
// The browser cannot call the music platforms directly (no CORS headers, and
// Referer/User-Agent cannot be forged), so search / lyric / playlist requests
// are relayed through here. Only whitelisted upstream hosts are allowed.

const ALLOWED_HOSTS = new Set([
  'interface.music.163.com', 'music.163.com',
  'u.y.qq.com', 'c.y.qq.com', 'y.qq.com', 'y.gtimg.cn',
  'songsearch.kugou.com', 'mplayer.kugou.com', 'krcs.kugou.com',
  'www2.kugou.kugou.com', 'www.kugou.com',
  'media.store.kugou.com', 'lyrics.kugou.com', 'mobilecdnbj.kugou.com',
  'www.kuwo.cn', 'search.kuwo.cn', 'wapi.kuwo.cn', 'mobileinterfaces.kuwo.cn',
  'm.kuwo.cn', 'img.kuwo.cn',
  'kbangserver.kuwo.cn',   // 酷我排行榜
  'nplserver.kuwo.cn',     // 酷我歌单详情
  'app.c.nf.migu.cn', 'cscs.migu.cn', 'jadeite.migu.cn',
  'c.musicapp.migu.cn', 'd.musicapp.migu.cn', 'm.music.migu.cn', 'music.migu.cn',
  'n.mstatic.cn',
  'music-ammo-api-gateway.xlz767.dpdns.org',
  'animemusic.bzxhkj.com',
  'musicapi.haitangw.net',
  // LX 音源脚本托管主机：从 URL 装载脚本时经此代理绕过 CORS（脚本服务器无 ACAO 头）。
  'jijietvbox.lol',
]);

// Allow a deployer to point at their own gateway.
if (process.env.AMMO_BASE) {
  try { ALLOWED_HOSTS.add(new URL(process.env.AMMO_BASE).hostname); } catch { /* ignore */ }
}

// Several platforms gatekeep by Referer / User-Agent.
const DEFAULT_HEADERS = {
  'music.163.com': { Referer: 'https://music.163.com/' },
  'interface.music.163.com': { Referer: 'https://music.163.com/' },
  'c.y.qq.com': { Referer: 'https://y.qq.com/', 'User-Agent': 'Mozilla/5.0' },
  'u.y.qq.com': { Referer: 'https://y.qq.com/', 'User-Agent': 'Mozilla/5.0' },
  'www.kuwo.cn': { Referer: 'https://www.kuwo.cn/' },
  'search.kuwo.cn': { Referer: 'https://www.kuwo.cn/' },
  'wapi.kuwo.cn': { Referer: 'https://www.kuwo.cn/' },
  'm.kuwo.cn': { Referer: 'https://www.kuwo.cn/', 'User-Agent': 'Mozilla/5.0' },
  'kbangserver.kuwo.cn': { Referer: 'https://www.kuwo.cn/', 'User-Agent': 'Mozilla/5.0' },
  'nplserver.kuwo.cn': { Referer: 'https://www.kuwo.cn/', 'User-Agent': 'Mozilla/5.0' },
  'www2.kugou.kugou.com': { 'User-Agent': 'Mozilla/5.0', Referer: 'https://www.kugou.com/' },
  'songsearch.kugou.com': { 'User-Agent': 'Mozilla/5.0', Referer: 'https://www.kugou.com/' },
  'app.c.nf.migu.cn': { Referer: 'https://music.migu.cn/' },
  'jadeite.migu.cn': { Referer: 'https://music.migu.cn/' },
};

// Request headers that must not be forwarded upstream.
const STRIP_HEADERS = new Set([
  'host', 'connection', 'content-length', 'transfer-encoding',
  'x-forwarded-host', 'x-forwarded-proto', 'x-forwarded-for',
  'x-vercel-id', 'x-vercel-deployment-url', 'x-real-ip', 'accept-encoding',
]);

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

export default async function handler(req, res) {
  // CORS preflight.
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Api-Key');

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    return res.end();
  }

  // Parse the target from the query string ourselves rather than trusting
  // req.query — behaviour differs between the Vercel runtime and local emulators.
  let targetUrl = null;
  try {
    const parsedReq = new URL(req.url || '', 'http://localhost');
    targetUrl = parsedReq.searchParams.get('url');
  } catch { /* fall through to path-based */ }
  if (!targetUrl && req.query) {
    const q = req.query.url;
    targetUrl = Array.isArray(q) ? q[0] : q;
  }

  // Path-based fallback: /proxy/<encoded_url>
  if (!targetUrl) {
    const parts = (req.url || '').split('?')[0].split('/').filter(Boolean);
    const idx = parts.indexOf('proxy');
    if (idx !== -1 && parts.length > idx + 1) {
      targetUrl = decodeURIComponent(parts.slice(idx + 1).join('/'));
    }
  }

  if (!targetUrl) {
    res.statusCode = 400;
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify({ error: 'Missing target URL' }));
  }

  let parsed;
  try {
    parsed = new URL(targetUrl);
  } catch {
    res.statusCode = 400;
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify({ error: 'Invalid target URL' }));
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    res.statusCode = 403;
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify({ error: 'Unsupported protocol' }));
  }

  if (!ALLOWED_HOSTS.has(parsed.hostname)) {
    res.statusCode = 403;
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify({ error: `Host ${parsed.hostname} blocked` }));
  }

  // Forward caller headers, minus hop-by-hop and platform-specific ones.
  const forwarded = {};
  for (const [key, value] of Object.entries(req.headers || {})) {
    const lower = key.toLowerCase();
    if (STRIP_HEADERS.has(lower)) continue;
    if (value === undefined) continue;
    forwarded[key] = Array.isArray(value) ? value.join(', ') : value;
  }

  const hostDefaults = DEFAULT_HEADERS[parsed.hostname] || {};
  const headers = { ...forwarded, ...hostDefaults, host: parsed.hostname };

  let body;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    const raw = await readBody(req);
    if (raw.length) body = raw;
  }

  try {
    const upstream = await fetch(targetUrl, { method: req.method, headers, body });
    const buf = Buffer.from(await upstream.arrayBuffer());

    res.statusCode = upstream.status;
    const contentType = upstream.headers.get('content-type');
    if (contentType) res.setHeader('Content-Type', contentType);
    return res.end(buf);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    res.statusCode = 502;
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify({ error: `Upstream: ${msg}` }));
  }
}
