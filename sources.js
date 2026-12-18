/*
 * LX Music Web Shell — Ammo (source) runtime.
 *
 * Three source kinds are supported behind one interface:
 *
 *   1. manifest  — HTTP Ammo described by /manifest.json (the recommended way;
 *                  the browser talks JSON to the backend, no upstream secrets).
 *   2. lxjs      — an LX Music Desktop custom source script executed in a
 *                  browser sandbox that emulates the LX runtime
 *                  (globalThis.lx / EVENT_NAMES / request()).
 *   3. http      — a plain JSON endpoint described by hand (base + paths).
 *
 * Every source exposes the same shape:
 *   {
 *     id, name, kind, platforms: { tx: {name, qualities[]} },
 *     enabled,
 *     search(keyword, platform, page, limit) -> {results[], errors[]},
 *     resolve(source, id, quality, musicInfo) -> {url, mime?, metadata?}
 *   }
 */
(() => {
  'use strict';

  const LX_EVENTS = {
    request: 'lx_request',
    inited: 'lx_inited',
    action: 'lx_action',
    playerAction: 'lx_player_action',
  };

  const $ = (id) => document.getElementById(id);

  function log(group, ...args) {
    console.groupCollapsed(`[Ammo] ${group}`);
    console.log(...args);
    console.groupEnd();
  }

  function esc(value) {
    return String(value ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#039;');
  }

  async function fetchJsonWithRetry(url, options = {}, retries = 3) {
    const t0 = performance.now();
    const tag = 'net';
    let lastError;
    for (let attempt = 1; attempt <= retries; attempt += 1) {
      try {
        const response = await fetch(url, options);
        if (!response.ok) {
          const error = new Error(`HTTP ${response.status}`);
          error.status = response.status;
          error.transient = response.status === 408 || response.status === 429 || response.status >= 500;
          if (error.transient && attempt < retries) {
            console.warn(`%c[LX net] HTTP ${response.status} (transient) ${url.slice(0, 90)} — retry ${attempt}/${retries}`, 'color:#e0af68', { ms: Math.round(performance.now() - t0) });
          } else {
            console.warn(`%c[LX net] HTTP ${response.status} ${url.slice(0, 90)}`, 'color:#ff5d73', { ms: Math.round(performance.now() - t0), attempt });
          }
          throw error;
        }
        const text = await response.text();
        try {
          const data = JSON.parse(text);
          console.log(`%c[LX net] 200 ${url.slice(0, 90)}`, 'color:#89ddff', { ms: Math.round(performance.now() - t0), bytes: text.length });
          return data;
        } catch {
          // Some fcg-style endpoints answer text/html wrapping JSON.
          const trimmed = text.trim();
          if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
            const data = JSON.parse(trimmed);
            console.log(`%c[LX net] 200(html-wrapped) ${url.slice(0, 90)}`, 'color:#89ddff', { ms: Math.round(performance.now() - t0), bytes: text.length });
            return data;
          }
          throw new Error('响应不是 JSON');
        }
      } catch (error) {
        lastError = error;
        const transient = error?.transient === true
          || /HTTP (429|408|5\d\d)/i.test(String(error?.message || ''))
          || /network|timeout|failed to fetch/i.test(String(error?.message || ''));
        if (attempt >= retries || !transient) {
          console.warn(`%c[LX net] FAILED ${url.slice(0, 90)}`, 'color:#ff5d73;font-weight:bold', { error: error.message, attempt, ms: Math.round(performance.now() - t0) });
          throw error;
        }
        const delay = 300 * (2 ** (attempt - 1));
        console.warn(`%c[LX net] retry ${attempt}/${retries} in ${delay}ms`, 'color:#e0af68', { url: url.slice(0, 90), error: error.message });
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
    throw lastError || new Error('请求失败');
  }

  function joinUrl(base, path) {
    if (!path) return base;
    if (/^https?:\/\//i.test(path)) return path;
    return new URL(path.replace(/^\//, ''), `${base.replace(/\/$/, '')}/`).toString();
  }

  function normalizeQuality(q) {
    return String(q || '').trim();
  }

  /* ------------------------------------------------------------------ */
  /* Manifest Ammo                                                       */
  /* ------------------------------------------------------------------ */

  function createManifestSource(manifest, manifestUrl) {
    const baseUrl = new URL(manifest.baseUrl, manifestUrl).toString().replace(/\/$/, '');
    const platforms = {};
    for (const [id, meta] of Object.entries(manifest.platforms || {})) {
      platforms[id] = {
        name: meta?.name || id,
        qualities: Array.isArray(meta?.qualities) ? meta.qualities.map(normalizeQuality) : [],
      };
    }

    return {
      id: manifest.id,
      name: manifest.name || manifest.id,
      kind: 'manifest',
      versionName: manifest.versionName || manifest.version || '',
      baseUrl,
      manifestUrl,
      platforms,
      enabled: true,
      source: manifest,
      async search(keyword, platform, page, limit) {
        if (!manifest.endpoints?.search) throw new Error('该弹药未提供搜索接口');
        const url = joinUrl(baseUrl, manifest.endpoints.search);
        const params = new URLSearchParams({ q: keyword, keyword, source: platform || '', page: String(page), limit: String(limit) });
        const data = await fetchJsonWithRetry(`${url}?${params.toString()}`, { cache: 'no-store' });
        if (!data?.ok) throw new Error(data?.message || '搜索失败');
        return { results: Array.isArray(data.results) ? data.results : [], errors: data.errors || [] };
      },
      async resolve(platform, id, quality, musicInfo) {
        if (!manifest.endpoints?.resolve) throw new Error('该弹药未提供解析接口');
        const url = joinUrl(baseUrl, manifest.endpoints.resolve);
        const data = await fetchJsonWithRetry(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ source: platform, id, quality, musicInfo: musicInfo || null }),
          cache: 'no-store',
        });
        if (!data?.ok || !data.url) throw new Error(data?.message || '未返回可播放 URL');
        return { url: data.url, mime: data.mime, metadata: data.metadata || null };
      },
    };
  }

  /* ------------------------------------------------------------------ */
  /* LX Music custom source script (browser sandbox)                      */
  /* ------------------------------------------------------------------ */

  /**
   * Execute an LX source script inside a sandbox-ish scope and emulate the
   * LX runtime API it expects.
   *
   * The script is user supplied code running in this tab. It is isolated from
   * the page scope as far as reasonably possible in a browser: it only gets
   * the `lx` API object, `console`, `setTimeout`, `URL`, `fetch` and
   * `TextEncoder`. Nothing is uploaded anywhere; requests go to whatever the
   * script itself asks for (subject to the browser's CORS rules).
   *
   * The script is executed with `globalThis.lx` bound to the runtime object,
   * because real LX sources destructure it at the top level:
   *   const { EVENT_NAMES, request, on, send } = globalThis.lx
   */
  async function runLxScript(code, sourceName) {
    const handlers = { request: [], inited: [] };

    // Web Crypto digest helper — used for SHA-1/SHA-256 signing in LX sources.
    const shaHex = async (algorithm, text) => {
      const data = new TextEncoder().encode(String(text ?? ''));
      const digest = await crypto.subtle.digest(algorithm, data);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    };

    const request = (url, options = {}, callback) => {
      const opts = typeof options === 'string' ? { url: options } : (options || {});
      const target = opts.url || url;
      const headers = { ...(opts.headers || {}) };

      // The real LX runtime serializes a plain-object body to JSON and sets the
      // content type. Scripts routinely pass objects (e.g. `body: { source, id }`);
      // handing an object straight to fetch() yields "[object Object]" and the
      // upstream rejects it.
      let body = opts.body;
      const contentType = Object.keys(headers).find((k) => k.toLowerCase() === 'content-type');
      const contentTypeValue = contentType ? String(headers[contentType]) : '';
      const isPlainObject = body != null
        && typeof body === 'object'
        && !(typeof FormData !== 'undefined' && body instanceof FormData)
        && !(typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams)
        && !(typeof Blob !== 'undefined' && body instanceof Blob)
        && !(typeof ArrayBuffer !== 'undefined' && body instanceof ArrayBuffer)
        && !ArrayBuffer.isView(body);

      if (isPlainObject) {
        body = JSON.stringify(body);
        if (!contentTypeValue) headers['Content-Type'] = 'application/json';
      } else if (body != null && typeof body !== 'string' && !contentTypeValue) {
        // Non-object bodies (FormData, Blob, buffers) must reach fetch untouched.
        body = body;
      }

      const init = {
        method: opts.method || 'GET',
        headers,
        body,
      };
      fetch(target, init)
        .then(async (res) => {
          const raw = await res.text();
          let body = raw;
          // The real LX runtime parses JSON bodies for the script, so
          // JSON.stringify'd payloads arrive as objects, not strings.
          try {
            const trimmed = raw.trim();
            if (trimmed.startsWith('{') || trimmed.startsWith('[')) body = JSON.parse(trimmed);
          } catch {
            /* keep the raw text */
          }
          const response = {
            statusCode: res.status,
            status: res.status,
            headers: Object.fromEntries(res.headers.entries()),
            body,
          };
          if (typeof callback === 'function') callback(null, response);
        })
        .catch((error) => {
          if (typeof callback === 'function') callback(error, null);
        });
    };

    const lx = {
      version: 'web-shell',
      env: 'web',
      isInited: false,
      EVENT_NAMES: LX_EVENTS,
      on(event, handler) {
        if (!handlers[event]) handlers[event] = [];
        handlers[event].push(handler);
      },
      send(event, data) {
        if (event === LX_EVENTS.inited) {
          lx.isInited = true;
          // Capture the declaration immediately: scripts usually call send()
          // once during evaluation, before any listener can be attached.
          lx.initedPayload = data;
          (handlers.inited || []).forEach((h) => {
            try { h(data); } catch (error) { console.warn('[LX 源] inited 处理器异常', error); }
          });
        }
      },
      initedPayload: null,
      request,
      utils: {
        buffer: new Uint8Array(0),
        // Real LX sources sign requests with MD5/SHA1/SHA256. crypto-utils.js
        // ships verified implementations on window.LX_CRYPTO; prefer those and
        // only fall back to Web Crypto (or an explicit error) when unavailable.
        crypto: {
          md5: async (text) => {
            const impl = window.LX_CRYPTO;
            if (impl && typeof impl.md5 === 'function') return impl.md5(text);
            throw new Error('MD5 unavailable: crypto-utils.js not loaded');
          },
          sha1: async (text) => shaHex('SHA-1', text),
          sha256: async (text) => shaHex('SHA-256', text),
          randomBytes: (size = 16) => {
            const out = new Uint8Array(size);
            crypto.getRandomValues(out);
            return Array.from(out);
          },
        },
        bufferToHex: (buf) => Array.from(buf || []).map((b) => b.toString(16).padStart(2, '0')).join(''),
        hexToBuffer: (hex) => Uint8Array.from((hex || '').match(/.{1,2}/g)?.map((h) => parseInt(h, 16)) || []),
        formatMusicInfo: (info) => info || {},
      },
      log: {
        info: (...args) => console.info('[LX 源]', ...args),
        warn: (...args) => console.warn('[LX 源]', ...args),
        error: (...args) => console.error('[LX 源]', ...args),
      },
      currentScriptInfo: { name: sourceName, version: '1.0.0' },
      playerAction: { play: () => {}, pause: () => {}, stop: () => {} },
      action: { showNotice: (text) => console.info('[LX 源]', text) },
    };

    // Bind globalThis.lx so scripts can destructure it at the top level.
    // The runtime stays bound while the source is active: LX scripts may call
    // globalThis.lx lazily long after their evaluation finished.
    const previousLx = globalThis.lx;
    globalThis.lx = lx;

    const wrapped = `(function(globalThis){\n${code}\n})(globalThis);`;

    try {
      // eslint-disable-next-line no-new-func
      const factory = new Function('globalThis', 'lx', 'request', 'console', 'setTimeout', 'clearTimeout', 'fetch', 'URL', 'TextDecoder', 'TextEncoder', 'crypto', wrapped);
      factory(globalThis, lx, request, console, setTimeout, clearTimeout, fetch, URL, TextDecoder, TextEncoder, crypto);
    } finally {
      // Restore only if another source did not install its own runtime.
      setTimeout(() => {
        if (globalThis.lx === lx) globalThis.lx = previousLx;
      }, 30000);
    }

    // Give the script a tick to emit its inited payload.
    await new Promise((resolve) => setTimeout(resolve, 60));

    return { lx, handlers };
  }

  function createLxSource(code, sourceName) {
    const runtime = { lx: null, handlers: null };

    const source = {
      id: `lxjs:${sourceName}`,
      name: sourceName,
      kind: 'lxjs',
      versionName: 'LX 脚本',
      baseUrl: '',
      platforms: {},
      enabled: true,
      code,
      async init() {
        if (runtime.lx) return runtime;
        const started = await runLxScript(code, sourceName);
        runtime.lx = started.lx;
        runtime.handlers = started.handlers;

        // Real LX sources declare their capabilities through
        // send(EVENT_NAMES.inited, { sources: { tx: { qualitys: [...] } } }).
        const declared = {};
        const capture = (payload) => {
          if (!payload || typeof payload !== 'object') return;
          const sources = payload.sources || payload.platform || {};
          for (const [id, meta] of Object.entries(sources)) {
            const qualities = meta?.qualitys || meta?.qualities || [];
            const name = meta?.name || id;
            declared[id] = {
              name: String(name),
              qualities: Array.isArray(qualities) ? qualities.map(normalizeQuality) : [],
            };
          }
        };

        // The payload captured during script evaluation is the primary source.
        capture(runtime.lx.initedPayload);

        // Keep intercepting later send() calls as well.
        const originalSend = runtime.lx.send;
        runtime.lx.send = (event, payload) => {
          if (event === LX_EVENTS.inited) capture(payload);
          return originalSend(event, payload);
        };

        // Give the script a moment to declare asynchronously.
        await new Promise((resolve) => setTimeout(resolve, 120));
        capture(runtime.lx.initedPayload);

        const platforms = {};
        for (const [id, meta] of Object.entries(declared)) {
          platforms[id] = { name: meta.name, qualities: meta.qualities };
        }
        source.platforms = platforms;
        return runtime;
      },
      async search() {
        throw new Error('LX 脚本弹药不支持搜索');
      },
      async resolve(platform, id, quality, musicInfo) {
        const runtimeState = await source.init();
        // Handlers are keyed by the runtime's event-name constants
        // ('lx_request'), not by the literal string 'request'.
        const handlers = (runtimeState.handlers?.[runtimeState.lx.EVENT_NAMES.request] || []);
        if (!handlers.length) throw new Error('LX 脚本未注册 request 处理器');
        // LX request event payload shape.
        const payload = {
          action: 'musicUrl',
          source: platform,
          quality,
          type: quality,
          id,
          musicInfo: {
            ...(musicInfo || {}),
            id,
            source: platform,
            songmid: id,
            strMediaMid: (musicInfo && musicInfo.strMediaMid) || id,
            musicid: id,
            hash: id,
            copyrightId: id,
            type: quality,
          },
          info: {
            type: quality,
            musicInfo: {
              ...(musicInfo || {}),
              id,
              source: platform,
              songmid: id,
              strMediaMid: (musicInfo && musicInfo.strMediaMid) || id,
              musicid: id,
              hash: id,
              copyrightId: id,
            },
          },
        };
        for (const handler of handlers) {
          const url = await handler(payload);
          if (typeof url === 'string' && url) return { url, metadata: null };
          if (url && typeof url === 'object' && url.url) return { url: url.url, metadata: url.metadata || null };
        }
        throw new Error('LX 脚本未返回可播放 URL');
      },
    };

    return source;
  }

  /* ------------------------------------------------------------------ */
  /* Generic HTTP endpoint                                               */
  /* ------------------------------------------------------------------ */

  function createHttpSource(config) {
    const baseUrl = config.baseUrl.replace(/\/$/, '');
    const platforms = {};
    for (const [id, meta] of Object.entries(config.platforms || {})) {
      platforms[id] = { name: meta?.name || id, qualities: meta?.qualities || [] };
    }
    return {
      id: config.id,
      name: config.name || config.baseUrl,
      kind: 'http',
      versionName: 'HTTP',
      baseUrl,
      platforms,
      enabled: true,
      async search(keyword, platform, page, limit) {
        if (!config.searchPath) throw new Error('未配置搜索路径');
        const url = joinUrl(baseUrl, config.searchPath);
        const params = new URLSearchParams({ q: keyword, keyword, source: platform || '', page: String(page), limit: String(limit) });
        const data = await fetchJsonWithRetry(`${url}?${params.toString()}`, { cache: 'no-store' });
        if (!data?.ok) throw new Error(data?.message || '搜索失败');
        return { results: Array.isArray(data.results) ? data.results : [], errors: data.errors || [] };
      },
      async resolve(platform, id, quality, musicInfo) {
        if (!config.resolvePath) throw new Error('未配置解析路径');
        const url = joinUrl(baseUrl, config.resolvePath);
        const data = await fetchJsonWithRetry(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ source: platform, id, quality, musicInfo: musicInfo || null }),
          cache: 'no-store',
        });
        if (!data?.ok || !data.url) throw new Error(data?.message || '未返回可播放 URL');
        return { url: data.url, mime: data.mime, metadata: data.metadata || null };
      },
    };
  }

  /* ------------------------------------------------------------------ */
  /* Storage + registry                                                  */
  /* ------------------------------------------------------------------ */

  const STORAGE_KEY = 'lx-web-shell-sources-v2';

  function loadStored() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
      return Array.isArray(raw) ? raw : [];
    } catch {
      return [];
    }
  }

  function saveStored(list) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  }

  /* 解析 URL 缓存：单曲循环/重放/隔一会再播同一首时命中缓存，不再打 ammo。
   * 内存(本会话内即时复用) + localStorage(跨刷新, 带 TTL)。key = source|id|quality。 */
  const URL_CACHE_KEY = 'lx-web-shell-url-cache-v1';
  const URL_CACHE_TTL = 30 * 60 * 1000; // 30min
  const _urlCache = (() => {
    try { return JSON.parse(localStorage.getItem(URL_CACHE_KEY) || '{}') || {}; }
    catch { return {}; }
  })();
  function _urlCachePersist() {
    try {
      const keys = Object.keys(_urlCache);
      if (keys.length > 300) keys.sort((a, b) => _urlCache[a].ts - _urlCache[b].ts).slice(0, keys.length - 300).forEach((k) => delete _urlCache[k]);
      localStorage.setItem(URL_CACHE_KEY, JSON.stringify(_urlCache));
    } catch { /* 存储满/禁用则仅留内存 */ }
  }
  function _urlCacheGet(key) {
    const e = _urlCache[key];
    if (!e) return null;
    if (Date.now() - (e.ts || 0) > URL_CACHE_TTL) { delete _urlCache[key]; _urlCachePersist(); return null; }
    return e;
  }

  const registry = {
    sources: [],

    restore() {
      this.sources = loadStored().map((entry) => {
        try {
          if (entry.kind === 'manifest') return createManifestSource(entry.manifest, entry.manifestUrl);
          if (entry.kind === 'http') return createHttpSource(entry.config);
          if (entry.kind === 'lxjs') return createLxSource(entry.code, entry.name);
        } catch (error) {
          console.warn('[Ammo] 恢复失败', entry.id, error);
        }
        return null;
      }).filter(Boolean);
      return this.sources;
    },

    persist() {
      saveStored(this.sources.map((source) => {
        if (source.kind === 'manifest') {
          return { kind: 'manifest', manifest: source.source, manifestUrl: source.manifestUrl };
        }
        if (source.kind === 'http') {
          return {
            kind: 'http',
            config: {
              id: source.id,
              name: source.name,
              baseUrl: source.baseUrl,
              resolvePath: source.source?.resolvePath,
              searchPath: source.source?.searchPath,
              platforms: source.platforms,
            },
          };
        }
        return { kind: 'lxjs', name: source.name, code: source.code };
      }));
    },

    add(source) {
      const index = this.sources.findIndex((item) => item.id === source.id);
      if (index >= 0) this.sources[index] = source;
      else this.sources.push(source);
      this.persist();
      return source;
    },

    remove(id) {
      this.sources = this.sources.filter((item) => item.id !== id);
      this.persist();
      // 用户显式卸载演示弹药后不再自动装回。
      try {
        if (id === 'lx-unified-ammo-gateway') localStorage.setItem('lx-web-shell-default-ammo-v1', 'skip');
      } catch { /* ignore */ }
    },

    setEnabled(id, enabled) {
      const item = this.sources.find((s) => s.id === id);
      if (item) {
        item.enabled = enabled;
        this.persist();
      }
    },

    active() {
      return this.sources.filter((item) => item.enabled !== false);
    },

    /** Resolve through every enabled source, first success wins. */
    async resolveWithFallback(platform, id, quality, musicInfo, options = {}) {
      // URL 缓存命中 → 直接返回，不打 ammo（单曲循环/重放/隔一会再播同一首）
      if (!options.noCache) {
        const key = `${platform}|${id}|${quality}`;
        const hit = _urlCacheGet(key);
        if (hit && hit.url) {
          console.log(`%c[LX ammo] ⚡ 缓存命中 ${platform}#${id} ${quality}（跳过 ammo）`, 'color:#7fd6a0');
          return { ...hit, source: hit.source || 'cache' };
        }
      }
      const errors = [];
      const candidates = this.active();
      if (!candidates.length) {
        console.warn('%c[LX ammo] 未装载任何弹药源，请到「源管理」装弹', 'color:#e0af68');
      }
      for (const source of candidates) {
        try {
          const result = await source.resolve(platform, id, quality, musicInfo);
          console.log(`%c[LX ammo] ✅ ${source.name} 解析成功`, 'color:#7fd6a0', result);
          if (result && result.url && !options.noCache) {
            _urlCache[`${platform}|${id}|${quality}`] = { url: result.url, mime: result.mime, source: source.name, ts: Date.now() };
            _urlCachePersist();
          }
          return { ...result, source: source.name };
        } catch (error) {
          console.warn(`%c[LX ammo] ❌ ${source.name}: ${error.message || error}`, 'color:#e0af68');
          errors.push(`${source.name}: ${error.message || error}`);
        }
      }
      const error = new Error(candidates.length ? '所有解析途径均失败' : '还没有装载任何弹药源');
      error.details = errors;
      throw error;
    },

    async loadManifest(url) {
      const manifest = await fetchJsonWithRetry(url, { cache: 'no-store' });
      if (!manifest || typeof manifest !== 'object') throw new Error('Manifest 不是 JSON 对象');
      if (!manifest.id || !manifest.name) throw new Error('Manifest 缺少 id 或 name');
      if (!manifest.baseUrl) throw new Error('Manifest 缺少 baseUrl');
      if (!manifest.endpoints?.resolve) throw new Error('Manifest 必须提供 resolve endpoint');
      return this.add(createManifestSource(manifest, url));
    },

    async loadLxScript(code, name) {
      const source = createLxSource(code, name);
      await source.init();
      return this.add(source);
    },

    loadHttp(config) {
      if (!config.baseUrl) throw new Error('请填写 Base URL');
      if (!config.resolvePath) throw new Error('请填写 Resolve 路径');
      return this.add(createHttpSource(config));
    },
  };

  const DEFAULT_AMMO_MANIFEST = ((window.LX_CONFIG && window.LX_CONFIG.ammoBase) || '') + '/manifest.json';
  const DEFAULT_AMMO_FLAG = 'lx-web-shell-default-ammo-v1';

  async function ensureDefaultAmmo() {
    // 首次访问且没有任何弹药时，自动装载作者的演示网关（可在源管理卸载）。
    try {
      if (localStorage.getItem(DEFAULT_AMMO_FLAG) === 'skip') return;
      if (registry.sources.length) return;
      const manifest = await fetchJsonWithRetry(DEFAULT_AMMO_MANIFEST, { cache: 'no-store' });
      if (!manifest?.id || !manifest?.endpoints?.resolve) return;
      registry.add(createManifestSource(manifest, DEFAULT_AMMO_MANIFEST));
      localStorage.setItem(DEFAULT_AMMO_FLAG, 'loaded');
      console.log('%c[LX ammo] 已自动装载演示弹药（源管理可卸载，卸载后不再自动装）', 'color:#c792ea;font-weight:bold');
    } catch (error) {
      console.warn('%c[LX ammo] 演示弹药装载失败（不影响手动装弹）', 'color:#e0af68', error.message);
    }
  }

  window.LX_AMMO = {
    registry,
    fetchJsonWithRetry,
    joinUrl,
    esc,
    ensureDefaultAmmo,
    PLATFORM_NAMES: {
      wy: '网易云音乐',
      tx: '腾讯音乐',
      kg: '酷狗音乐',
      kw: '酷我音乐',
      mg: '咪咕音乐',
      bd: '百度音乐',
    },
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => registry.restore(), { once: true });
  } else {
    registry.restore();
  }
})();
