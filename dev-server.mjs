#!/usr/bin/env node
/**
 * 本地开发服务器 —— 静态文件 + 执行 api/proxy.js。
 *
 * 为什么需要它：`python3 -m http.server` 只返回静态文件，不会执行
 * api/proxy.js，所以本地搜索/排行榜/歌单一律 404。Vercel 部署后函数会
 * 自动执行，无需本文件。
 *
 * 用法：node dev-server.mjs [端口]
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.argv[2] || process.env.PORT || 8899);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

// 延迟加载，函数内部用到了 process.env / fetch。
let proxyHandler = null;
async function getProxy() {
  if (!proxyHandler) {
    const mod = await import('./api/proxy.js');
    proxyHandler = mod.default || mod.handler;
  }
  return proxyHandler;
}

const server = http.createServer(async (req, res) => {
  const url = req.url || '/';
  const pathname = url.split('?')[0];

  // 代理路由必须优先于静态文件：`proxy/` 是真实目录，静态处理会把它
  // 当成目录列表返回，导致前端健康检查失败。
  if (pathname === '/proxy' || pathname.startsWith('/proxy/') || pathname === '/api/proxy') {
    try {
      const handler = await getProxy();
      // Vercel 的 req.query 在这里不存在；handler 会自行解析 query string。
      req.query = undefined;
      return handler(req, res);
    } catch (err) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({ error: `proxy handler failed: ${err.message}` }));
    }
  }

  // 静态文件
  let relPath;
  try {
    relPath = decodeURIComponent(pathname);
  } catch {
    res.statusCode = 400;
    return res.end('Bad Request');
  }
  if (relPath.endsWith('/')) relPath += 'index.html';

  const filePath = path.join(ROOT, relPath);
  // 阻止路径穿越。
  if (!filePath.startsWith(ROOT)) {
    res.statusCode = 403;
    return res.end('Forbidden');
  }

  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.statusCode = 404;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      return res.end('Not Found');
    }
    res.statusCode = 200;
    res.setHeader('Content-Type', MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream');
    res.setHeader('Cache-Control', 'no-store');
    fs.createReadStream(filePath).pipe(res);
  });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`\n  LX Music Web Shell (dev)`);
  console.log(`  ➜  http://127.0.0.1:${PORT}/\n`);
  console.log(`  代理已启用: /proxy  /api/proxy\n`);
});
