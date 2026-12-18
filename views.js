/*
 * LX Music Web Shell — view logic & source management UI.
 * Depends on window.LX_APP (app.js), window.LX_AMMO (sources.js), LX_LYRICS.
 */
(() => {
  'use strict';

  const A = window.LX_APP;
  const PLATFORM_ORDER = ['wy', 'tx', 'kg', 'kw', 'mg'];
  const AMMO_BASE = (window.LX_CONFIG && window.LX_CONFIG.ammoBase) || '';
  const { $, esc, showNotice, hideNotice, toast } = A;

  /* ── Online playlist (hot/recommend) state ─────────────────────────────── */
  // Each platform: label, whether hot playlists work, category map
  const PLAYLIST_PLATFORMS = {
    wy: { label: '网易云', ok: true, catKey: 'wyCats' },
    tx: { label: 'QQ音乐', ok: true, catKey: 'txCats' },
    kg: { label: '酷狗', ok: true,  catKey: 'kgSorts' },
    kw: { label: '酷我', ok: true,  catKey: 'kwOrders' },
    mg: { label: '咪咕', ok: true,  catKey: null     },
  };
  /** Wy category name → URL-encoded name; empty string = 全部 */
  const WY_CATS = [
    { name: '全部', cat: '' },
    { name: '流行', cat: '%E6%B5%81%E8%A1%8C' },
    { name: '华语', cat: '%E5%8D%8E%E8%AF%AD' },
    { name: '欧美', cat: '%E6%AC%A7%E7%BE%8E' },
    { name: 'ACG',  cat: 'ACG' },
    { name: '摇滚', cat: '%E6%91%87%E6%BB%9A' },
    { name: '民谣', cat: '%E6%B0%91%E4%B9%90' },
    { name: '影视原声', cat: '%E5%BD%B1%E8%A7%86%E5%8E%9F%E5%A3%B0' },
    { name: '深夜', cat: '%E6%B7%B1%E5%A4%9C' },
    { name: '清晨', cat: '%E6%B8%85%E6%99%A8' },
    { name: '怀旧', cat: '%E6%80%80%E6%97%A7' },
    { name: '清新', cat: '%E6%B8%85%E6%96%B0' },
    { name: '综艺', cat: '%E5%BA%86%E8%89%BA' },
  ];
  // QQ Music uses numeric categoryId; 10000000 = 全部
  const TX_CATS = [{ name: '全部', cat: 10000000 }];
  // KuGou sort mode IDs — matches LX Desktop sortList exactly
  const KG_SORTS = [
    { name: '推荐',  id: '5' },
    { name: '最热',  id: '6' },
    { name: '最新',  id: '7' },
    { name: '热藏',  id: '3' },
    { name: '飙升',  id: '8' },
  ];
  // KuWo: only two sort modes
  const KW_ORDERS = [
    { name: '最热', order: 'hot' },
    { name: '最新', order: 'new' },
  ];
  let _plSource = 'wy';
  let _plPage   = 0;
  let _plTag    = '';
  const PL_LIMIT = 30;

  /* ── Auto-detecting edge proxy (zero-config) ──────────────────────────────
   *
   * Auto-detection order (checked on first call):
   *   1. window.LX_WEB_SHELL_CORS_PROXY   ← manual override
   *   2. /.netlify/functions/proxy        ← Netlify Functions (auto-discovered)
   *   3. /proxy                           ← CF Pages / Vercel / generic serverless
   *
   * Once discovered, the proxy base URL is cached for all subsequent calls.
   * If no proxy is found, Tier 2 is silently skipped and Ammo becomes fallback.
   *
   * Zero-config deployment: just place proxy/netlify/functions/proxy.js (Netlify)
   * or proxy/_functions/proxy/[...proxy].ts + _routes.json (CF Pages) in your repo.
   */
  // Inline auto-detect: tests candidate proxy endpoints and caches the first that responds.
  // Candidates: /.netlify/functions/proxy (Netlify internal), /proxy (generic)
  const PROXY_AUTO_DETECT = (() => {
    let _resolved = null; // null = not yet checked, string = base URL, false = no proxy
    const CANDIDATES = [
      '/.netlify/functions/proxy',
      '/proxy',
    ];
    return {
      async resolve() {
        if (_resolved !== null) return _resolved || null;
        for (const path of CANDIDATES) {
          try {
            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), 8000);
            const resp = await fetch(`${location.origin}${path}?url=https://music.163.com/api/dj/hot`, {
              method: 'GET',
              signal: ctrl.signal,
            });
            clearTimeout(timer);
            // Any non-network-error response means the function exists.
            // 403 = host not in allowlist (function IS running, just rejecting our test URL)
            // 200 = success
            // 404/500 = function not deployed
            if (resp.status !== 404) {
              _resolved = location.origin + path;
              console.log(`[LX proxy] 检测到代理 @ ${path}`);
              return _resolved;
            }
          } catch { /* network error → try next */ }
        }
        _resolved = false; // no proxy found
        console.warn('[LX proxy] 未检测到本地代理，将跳过Tier2直走Ammo');
        return null;
      },
    };
  })();

  // Shared proxy singleton — lyrics.js (and any other module) resolves the edge
  // proxy through window.__LX_PROXY__ instead of re-detecting.
  window.__LX_PROXY__ = PROXY_AUTO_DETECT;

  /* ══ Native by-ID playlist loaders (ammo-free) ══════════════════════════
   * Each platform's raw upstream endpoint, fetched through the edge proxy,
   * normalised to { ok, tracks:[...], playlist:{...} } — the same shape as
   * the Ammo playlist.php, so openPlaylist() can fall back to Ammo cleanly.
   * All endpoint URLs/params ported 1:1 from lx-music-desktop source.
   */
  const MG_IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 13_2_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/13.0.3 Mobile/15E148 Safari/604.1';

  /** Fetch a native upstream URL through the edge proxy; returns parsed JSON (or {__raw}). */
  async function proxyNative(targetUrl, extraHeaders) {
    const base = await PROXY_AUTO_DETECT.resolve();
    if (!base) throw new Error('no edge proxy detected');
    const url = `${base}/${encodeURIComponent(targetUrl)}`;
    const opts = { cache: 'no-store' };
    if (extraHeaders) opts.headers = extraHeaders;
    const resp = await fetch(url, opts);
    if (!resp.ok) throw new Error(`proxy HTTP ${resp.status}`);
    const text = await resp.text();
    try { return JSON.parse(text); } catch { return { __raw: text }; }
  }

  /** Load a playlist by ID from the native upstream (proxy tier, no Ammo). */
  async function loadPlaylistNative(platform, id) {
    if (platform === 'wy') {
      const raw = await proxyNative(`https://music.163.com/api/playlist/detail?id=${id}&limit=1000`);
      // playlist/detail puts meta directly on `result` (result.name / result.creator / result.tracks)
      const pl = raw?.result?.playlist || raw?.result || {};
      const rawTracks = raw?.result?.tracks || raw?.tracks || [];
      const tracks = rawTracks.map((s) => ({
        source: 'wy', id: String(s.id || ''), name: s.name || '',
        artist: (s.artists || s.ar || []).map((a) => a.name).join(' / '),
        album: (s.album && s.album.name) || (s.al && s.al.name) || '',
        duration: Math.round((s.duration || 0) / 1000),
        picture: s.picUrl || (s.al && s.al.picUrl) || '',
      })).filter((s) => s.id && s.name);
      return { ok: true, tracks, playlist: { title: pl.name || id, creator: raw?.result?.creator?.nickname || '', source: 'wy', id } };
    }
    if (platform === 'tx') {
      const raw = await proxyNative(
        `https://c.y.qq.com/qzone/fcg-bin/fcg_ucc_getcdinfo_byids_cp.fcg?type=1&json=1&utf8=1&onlysong=0&new_format=1&disstid=${id}&loginUin=0&hostUin=0&format=json&inCharset=utf8&outCharset=utf-8&notice=0&platform=yqq.json&needNewCode=0`,
        { Referer: 'https://y.qq.com/' },
      );
      const c0 = raw?.cdlist?.[0] || {};
      const tracks = (c0.songlist || []).map((s) => ({
        source: 'tx', id: String(s.mid || s.id || ''), songId: String(s.mid || s.id || ''),
        strMediaMid: String(s.mid || s.id || ''),
        name: s.name || s.title || '',
        artist: (s.singer || []).map((x) => x.name).join(' / '),
        album: (s.album && typeof s.album === 'object' ? s.album.name : (s.album || s.album_name || '')),
        duration: Math.round((s.interval || 0) / 1000) || Number(s.time) || 0,
      })).filter((s) => s.id && s.name);
      return { ok: true, tracks, playlist: { title: c0.dissname || c0.meta?.title || id, creator: c0.nickname || c0.nick || '', source: 'tx', id } };
    }
    if (platform === 'kw') {
      const raw = await proxyNative(`http://nplserver.kuwo.cn/pl.svc?op=getlistinfo&pid=${id}&pn=0&rn=100&encode=utf8&keyset=pl2012&identity=kuwo&pcmp4=1&vipver=MUSIC_9.0.5.0_W1&newver=1`);
      const tracks = (raw?.musiclist || []).map((s) => ({
        source: 'kw', id: String(s.id || ''), songId: String(s.id || ''), strMediaMid: String(s.id || ''),
        name: s.name || '', artist: s.FARTIST || s.artist || '',
        album: s.FALBUM || s.album || '',
        duration: Number(s.FTIMLEN || s.duration || 0),
        picture: s.musicPic ? (s.musicPic.startsWith('http') ? s.musicPic : 'https:' + s.musicPic) : '',
      })).filter((s) => s.id && s.name);
      return { ok: true, tracks, playlist: { title: raw?.title || id, creator: raw?.uname || '', source: 'kw', id } };
    }
    if (platform === 'mg') {
      const hdr = { 'User-Agent': MG_IPHONE_UA, Referer: 'https://m.music.migu.cn/' };
      const raw = await proxyNative(`https://app.c.nf.migu.cn/MIGUM3.0/resource/playlist/song/v2.0?pageNo=1&pageSize=100&playlistId=${id}`, hdr);
      const pick = (s) => ['img3', 'img2', 'img1'].map((k) => s[k]).find(Boolean) || '';
      const tracks = (raw?.data?.songList || []).map((s) => ({
        source: 'mg', id: String(s.songId || ''), songId: String(s.songId || ''),
        contentId: String(s.contentId || ''), lrcUrl: s.lrcUrl || '', mrcUrl: s.mrcUrl || '',
        name: s.songName || '',
        artist: (s.singerList || []).map((x) => x.name).join(' / '),
        album: s.album || '', duration: Number(s.duration || 0),
        picture: (pick(s) && !pick(s).startsWith('http')) ? 'http://d.musicapp.migu.cn' + pick(s) : pick(s),
      })).filter((s) => s.id && s.name);
      let info = {};
      try {
        const iraw = await proxyNative(`https://c.musicapp.migu.cn/MIGUM3.0/resource/playlist/v2.0?playlistId=${id}`, hdr);
        info = iraw?.data || {};
      } catch { /* info is optional */ }
      return { ok: true, tracks, playlist: { title: info.title || id, creator: info.ownerName || '', source: 'mg', id } };
    }
    if (platform === 'kg') {
      // Kugou special/single by-ID is HTML-scraped (global.data) per source — no clean JSON API.
      const html = await proxyNative(`http://www2.kugou.kugou.com/yueku/v9/special/single/${id}-5-9999.html`, { Referer: 'https://www.kugou.com/' });
      const text = html.__raw || JSON.stringify(html);
      const m = text.match(/global\.data = (\[.*?\]);/);
      const arr = m ? JSON.parse(m[1]) : [];
      const tracks = arr.map((s) => ({
        source: 'kg', id: String(s.songid || s.id || ''), songId: String(s.songid || s.id || ''),
        hash: s.hash || '',
        name: s.songname || '', artist: s.singername || '', album: s.album_name || '',
        duration: Number(s.duration || 0),
        picture: s.trans_param?.union_cover ? s.trans_param.union_cover.replace('{size}', '300').replace(/^http:/, 'https:') : '',
      })).filter((s) => s.name);
      return { ok: true, tracks, playlist: { title: id, creator: '', source: 'kg', id } };
    }
    throw new Error(`unknown platform for native playlist: ${platform}`);
  }



  /**
   * Unified proxy-aware fetcher.
   * Tries: browser-direct → CORS proxy (if configured) → Ammo gateway (last resort).
   * @param {string} platform  source key ('wy'|'tx'|'kg'|'kw'|'mg')
   * @param {string} keyword
   * @param {number} page
   * @returns {{results, errors, via}}
   */
  async function searchPlatform(platform, keyword, page) {
    // 三级回退：直连 → 边缘代理（正确适配器：tx POST、kg 正确参数）→ ammo（最后兜底，?source=platform）。
    // 不假冒其它平台：单平台选择只搜该平台；实在搜不到才 ammo 兜底（同平台 source），
    // 不做跨平台伪造聚合。只有用户显式选“聚合”时才多平台（另行处理）。

    // ── Tier 1: browser direct（CN 网络时最快）─────────────────────────────
    try {
      console.log(`%c[LX search] 直连尝试 ${platform}`, 'color:#7fd6a0');
      const raw = await fetchDirectSearch(platform, keyword, page);
      if (raw && raw.length > 0) {
        console.log(`%c[LX search] ${platform} 直连成功 ${raw.length} 条`, 'color:#7aa2ff');
        return { results: raw, errors: [], via: 'direct' };
      }
    } catch (err) {
      console.info(`%c[LX search] ${platform} 直连失败 (${err.message})`, 'color:#89ddff');
    }

    // ── Tier 2: edge proxy（自给自足；tx GET、kg 正确参数；均可能偶发空/门控）──────
    let proxyBaseUrl = null;
    if (PROXY_AUTO_DETECT) {
      try { proxyBaseUrl = await PROXY_AUTO_DETECT.resolve(); } catch {}
    }
    if (proxyBaseUrl) {
      try {
        console.log(`%c[LX search] 经边缘代理请求 ${platform}`, 'color:#e0af68');
        const result = await fetchViaProxy(proxyBaseUrl, 'search', platform, keyword, page);
        if (result.results?.length > 0) {
          console.log(`%c[LX search] ${platform} 代理成功 ${result.results.length} 条`, 'color:#7aa2ff');
          return result;
        }
      } catch (err) {
        console.warn(`%c[LX search] ${platform} 代理失败 (${err.message})`, 'color:#ff5d73');
      }
    }

    // ── Tier 3: ammo 兜底（最后手段；source=platform，同平台非假冒）────────
    return searchViaAmmo(platform, keyword, page);
  }

  /** Ammo gateway search — the reliable CN last resort (and the only path for kugou). */
  async function searchViaAmmo(platform, keyword, page) {
    try {
      console.log(`%c[LX search] ${platform} 走 Ammo 网关`, 'color:#c792ea');
      const data = await window.LX_AMMO.fetchJsonWithRetry(
        `${AMMO_BASE}/api/search.php?source=${encodeURIComponent(platform)}&keyword=${encodeURIComponent(keyword)}&page=${page}&limit=30`,
        { cache: 'no-store' },
      );
      if (!data?.ok) throw new Error(data?.message || '搜索失败');
      console.log(`%c[LX search] ${platform} Ammo返回 ${(data.results||[]).length} 条`, 'color:#7aa2ff');
      return {
        results: Array.isArray(data.results) ? data.results : [],
        errors: data.errors || [],
        via: 'ammo',
      };
    } catch (err) {
      throw new Error(`${platform}: ${err.message}`);
    }
  }

  /** Build the correct upstream URL per platform and attempt a direct browser call. */
  async function fetchDirectSearch(platform, keyword, page) {
    // Per-platform endpoint + params — mirrors lx-music-desktop source.
    const ENDPOINTS = {
      wy: null, // 直连必 CORS 失败 → 跳过 Tier 1，走代理（music.163.com/api/cloudsearch/pc 无需签名）
      tx: { url: 'https://u.y.qq.com/cgi-bin/musicu.fcg',
            buildParams: (kw, p) => new URLSearchParams({
              loginUin: '0', hostUin: '0', format: 'json', inCharset: 'utf8', outCharset: 'utf-8',
              notice: '0', platform: 'yqq.json', needNewCode: '0',
              data: JSON.stringify({
                comm: { cv: 1602, ct: 20 },
                'music.search.SearchCgiService': {
                  module: 'music.search.SearchCgiService', method: 'DoSearchForQQMusicDesktop',
                  param: { grp: 1, num_per_page: 30, page_num: p, query: kw, search_type: 0 },
                },
              }),
            }).toString() },
      kg: { url: 'https://songsearch.kugou.com/song_search_v2',
            buildParams: (kw, p) => new URLSearchParams({
              keyword: kw, page: String(p), pagesize: '30',
              userid: '0', clientver: '0', tag: '1', filter: '1', iscorrection: '1', privilegefilter: '0',
            }).toString() },
      kw: { url: 'https://search.kuwo.cn/r.s',
            buildParams: (kw, p) => new URLSearchParams({
              client: 'kt', all: kw, pn: String(p-1), rn: '30',
              uid: '794762570', ver: 'kwplayer_ar_9.2.2.1', vipver: '1',
              show_copyright_off: '1', newver: '1', ft: 'music', cluster: '0',
              strategy: '2012', encoding: 'utf8', rformat: 'json', vermerge: '1',
              mobi: '1', issubtitle: '1',
            }).toString() },
      mg: null, // 咪咕搜索需要签名，暂不支持直连/代理
    };
    const cfg = ENDPOINTS[platform];
    if (!cfg) return [];
    const qs = cfg.buildParams(keyword, page);
    const resp = await fetch(`${cfg.url}?${qs}`, { cache: 'no-store' });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const raw = await resp.json();
    return normalizeSongResult(platform, raw)?.results || [];
  }

  /** Forward a standardised internal request through the user's edge proxy. */
  async function fetchViaProxy(proxyBaseUrl, kind, ...args) {
    // Encode the target upstream URL so the proxy knows what to call.
    let targetUrl;
    let fetchOpts = { cache: 'no-store' }; // default GET
    if (kind === 'search') {
      const [platform, keyword, page] = args;
      // wy: plain GET to music.163.com (no signing needed, interface.music.163.com 已废弃)
      if (platform === 'wy') {
        targetUrl = `https://music.163.com/api/cloudsearch/pc?s=${encodeURIComponent(keyword)}&limit=30&offset=${(page - 1) * 30}&type=1`;
      }
      // mg: signed GET with custom headers (browser computes sign, proxy forwards)
      else if (platform === 'mg') {
        const crypto = window.LX_CRYPTO;
        if (!crypto) throw new Error('LX_CRYPTO not loaded');
        const time = Date.now().toString();
        const { sign, deviceId } = crypto.mgCreateSignature(time, keyword);
        const searchSwitch = '%7B%22song%22%3A1%2C%22album%22%3A0%2C%22singer%22%3A0%2C%22tagSong%22%3A1%2C%22mvSong%22%3A0%2C%22bestShow%22%3A1%2C%22songlist%22%3A0%2C%22lyricSong%22%3A0%7D';
        targetUrl = `https://jadeite.migu.cn/music_search/v3/search/searchAll?isCorrect=0&isCopyright=1&searchSwitch=${searchSwitch}&pageSize=30&text=${encodeURIComponent(keyword)}&pageNo=${page}&sort=0&sid=USS`;
        fetchOpts = {
          method: 'GET',
          headers: {
            'uiVersion': 'A_music_3.6.1',
            'deviceId': deviceId,
            'timestamp': time,
            'sign': sign,
            'channel': '0146921',
            'User-Agent': 'Mozilla/5.0 (Linux; U; Android 11.0.0; zh-cn; MI 11 Build/OPR1.170623.032) AppleWebKit/534.30 (KHTML, like Gecko) Version/4.0 Mobile Safari/534.30',
          },
          cache: 'no-store',
        };
      }
      // tx: GET with data in query. Tested from Netlify's US egress: the POST form returns
      //      code 500001, the GET form is a clean code 0 — CN-side IP-reputation gating makes
      //      both flaky (intermittently empty), so keep the GET adapter; the ammo fallback
      //      (searchPlatform Tier 3) is the reliable path, as designed.
      else if (platform === 'tx') {
        const txData = JSON.stringify({
          comm: { cv: 1602, ct: 20 },
          'music.search.SearchCgiService': {
            module: 'music.search.SearchCgiService',
            method: 'DoSearchForQQMusicDesktop',
            param: { grp: 1, num_per_page: 30, page_num: page, query: keyword, search_type: 0 },
          },
        });
        targetUrl = `https://u.y.qq.com/cgi-bin/musicu.fcg?loginUin=0&hostUin=0&format=json&inCharset=utf8&outCharset=utf-8&notice=0&platform=yqq.json&needNewCode=0&data=${encodeURIComponent(txData)}`;
      }
      // kg: correct ammo params (the old web_kuqin token=/platform= form is geo-blanked to 0 from US).
      else if (platform === 'kg') {
        const kgQs = new URLSearchParams({
          keyword, page: String(page), pagesize: '30',
          userid: '0', clientver: '0', tag: '1', filter: '1', iscorrection: '1', privilegefilter: '0',
        }).toString();
        targetUrl = `https://songsearch.kugou.com/song_search_v2?${kgQs}`;
      }
      // kw: keep existing params (search.kuwo.cn/r.s).
      else if (platform === 'kw') {
        const kwQs = new URLSearchParams({
          client: 'kt', all: keyword, pn: String(page - 1), rn: '30',
          uid: '794762570', ver: 'kwplayer_ar_9.2.2.1', vipver: '1',
          show_copyright_off: '1', newver: '1', ft: 'music', cluster: '0',
          strategy: '2012', encoding: 'utf8', rformat: 'json', vermerge: '1',
          mobi: '1', issubtitle: '1',
        }).toString();
        targetUrl = `https://search.kuwo.cn/r.s?${kwQs}`;
      }
      else {
        throw new Error(`unknown platform ${platform} for proxy search`);
      }
    } else if (kind === 'lyric') {
      const [platform, id] = args;
      targetUrl = `${AMMO_BASE}/api/lyric.php?source=${encodeURIComponent(platform)}&id=${encodeURIComponent(id)}`;
    } else if (kind === 'playlist') {
      const [platform, id] = args;
      targetUrl = `${AMMO_BASE}/api/playlist.php?source=${encodeURIComponent(platform)}&id=${encodeURIComponent(id)}`;
    } else {
      throw new Error(`unknown proxy kind: ${kind}`);
    }

    const proxyUrl = `${proxyBaseUrl}/${encodeURIComponent(targetUrl)}`;
    const resp = await fetch(proxyUrl, fetchOpts);
    if (!resp.ok) throw new Error(`proxy HTTP ${resp.status}`);
    const data = await resp.json();

    // Normalise lyric/playlist responses back to our internal shape.
    if (kind === 'lyric') return data; // already the expected format
    if (kind === 'playlist') return data;
    if (kind === 'search') {
      // Proxy returns RAW upstream JSON (not wrapped). Normalize per-platform.
      const platform = args[0];
      const normalized = normalizeSongResult(platform, data);
      if (!normalized.results?.length) throw new Error('empty results');
      return { results: normalized.results, errors: normalized.errors || [], via: 'proxy' };
    }
    throw new Error('unexpected proxy response');
  }

  /** Map each platform's unique response envelope into our common song shape. */
  function normalizeSongResult(platform, raw) {
    if (platform === 'wy') {
      return {
        results: (raw?.result?.songs || []).map((s) => ({ ...s, source: 'wy' })),
        errors: [],
      };
    }
    if (platform === 'tx') {
      // TX response: data['music.search.SearchCgiService'].data.body.song.list
      const songList = raw?.['music.search.SearchCgiService']?.data?.body?.song?.list
        || raw?.data?.song?.list || [];
      return {
        results: songList.map((s) => ({ ...s, source: 'tx' })),
        errors: [],
      };
    }
    if (platform === 'kg') {
      // kg response: data.lists (not data.songlist)
      const songList = raw?.data?.lists || raw?.data?.songlist || [];
      return {
        results: songList.map((s) => ({ ...s, source: 'kg', hash: s.hash || s.FileHash || s.hash320 || '' })),
        errors: [],
      };
    }
    if (platform === 'kw') {
      // kw search.kuwo.cn/r.s returns {TOTAL: "...", abslist: [{MUSICRID, NAME, ARTIST, ...}]}
      const items = Array.isArray(raw) ? raw : (raw?.abslist || raw?.list || []);
      return {
        results: items.map((s) => ({
          source: 'kw',
          id: String(s.MUSICRID || s.rid || '').replace('MUSIC_', ''),
          songId: String(s.MUSICRID || s.rid || '').replace('MUSIC_', ''),
          name: s.NAME || s.songName || '',
          artist: s.ARTIST || s.artist || '',
          album: s.ALBUM || s.album || '',
          duration: Number(s.DURATION) || 0,
          strMediaMid: s.MUSICRID?.replace('MUSIC_', '') || '',
          picture: s.web_artistpic_short ? `https://img.kuwo.cn/star/${s.web_artistpic_short}` : '',
        })).filter((s) => s.id && s.name),
        errors: [],
      };
    }
    if (platform === 'mg') {
      // mg v3 API: songResultData.resultList[0] = [{songId, copyrightId, name, singerList, album, duration, img1, ...}]
      const rawList = raw?.songResultData?.resultList?.[0] || [];
      return {
        results: rawList.map((s) => ({
          source: 'mg',
          id: s.songId || s.id || '',
          songId: s.songId || s.id || '',
          contentId: s.contentId || s.copyrightId || '',
          copyrightId: s.copyrightId || '',
          lrcUrl: s.lrcUrl || '',
          mrcUrl: s.mrcUrl || '',
          name: s.name || '',
          artist: (s.singerList || []).map((x) => x.name).join(', ') || s.singerName || '',
          album: s.album || '',
          duration: Number(s.duration) || 0,
          picture: (s.img3 || s.img2 || s.img1 || '').replace(/^https?:/, '') ?
            (s.img3 || s.img2 || s.img1).startsWith('http') ? (s.img3 || s.img2 || s.img1) : 'http://d.musicapp.migu.cn' + (s.img3 || s.img2 || s.img1) : '',
        })).filter((s) => s.id && s.name),
        errors: [],
      };
    }
    return { results: [], errors: [`${platform}: 不支持的直连响应格式`] };
  }

  function dedupe(results) {
    const seen = new Set();
    return results.filter((item) => {
      const song = A.normalizeSong(item);
      if (!song) return false;
      const key = A.songKey(song);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  async function runSearch(page = 1) {
    const keyword = $('keyword').value.trim();
    const platform = window.LX_APP?.state?.platform || document.querySelector('#platformTabs .tab.active')?.dataset.platform || 'wy';
    if (!keyword) return showNotice('searchNotice', '请输入搜索关键词。', 'error');
    if (!platform) return showNotice('searchNotice', '请选择搜索平台；默认不启用搜索。', 'error');

    console.log(`%c[LX search] 开始: "${keyword}" 平台=${platform} 页=${page}`, 'color:#7fd6a0;font-weight:bold');
    A.state.keyword = keyword;
    A.state.platform = platform;
    A.state.page = page;
    hideNotice('searchNotice');
    $('searchButton').disabled = true;
    $('searchButton').textContent = '搜索中…';
    $('searchResults').innerHTML = '<div class="empty">正在搜索…</div>';
    const started = performance.now();

    try {
      let results = [];
      let errors = [];
      let via = null;
      if (platform === '__all__') {
        const settled = await Promise.allSettled(
          PLATFORM_ORDER.map((p) => searchPlatform(p, keyword, page)),
        );
        settled.forEach((item, index) => {
          if (item.status === 'fulfilled') {
            console.log(`%c[LX search] ${PLATFORM_ORDER[index]}: ${item.value.results.length} 条 via ${item.value.via || '无'}`, 'color:#7fd6a0', ...(item.value.errors?.length ? [{ errors: item.value.errors }] : []));
            results.push(...item.value.results);
            errors.push(...(item.value.errors || []));
            if (!via && item.value.via) via = item.value.via;
          } else {
            console.warn(`%c[LX search] ${PLATFORM_ORDER[index]}: 整体失败`, 'color:#ff5d73', item.reason);
            errors.push(`${A.PLATFORM_NAMES[PLATFORM_ORDER[index]]}: ${item.reason?.message || item.reason}`);
          }
        });
      } else {
        const result = await searchPlatform(platform, keyword, page);
        console.log(`%c[LX search] ${platform}: ${result.results.length} 条 via ${result.via || '无'}`, 'color:#7fd6a0', ...(result.errors?.length ? [{ errors: result.errors }] : []));
        results = result.results;
        errors = result.errors;
        via = result.via;
      }
      A.state.results = dedupe(results);
      A.renderResults('searchResults', A.state.results, { showPushButton: true });
      $('searchPushAllButton')?.classList.toggle('hidden', A.state.results.length === 0);
      $('searchPager').classList.toggle('hidden', A.state.results.length === 0);
      $('pageInfo').textContent = `第 ${page} 页`;
      $('prevPage').disabled = page <= 1;
      const elapsed = Math.round(performance.now() - started);
      const viaLabel = ({ direct: '浏览器直连', proxy: '经边缘代理', ammo: '经弹药网关', gateway: '网关' })[via] || (via ? 'via ' + via : '');
      showNotice(
        'searchNotice',
        errors.length
          ? `找到 ${A.state.results.length} 条 · ${elapsed}ms${viaLabel ? ` · ${viaLabel}` : ''} · 部分来源失败：${errors.join('；')}`
          : `找到 ${A.state.results.length} 条 · ${elapsed}ms${viaLabel ? ` · ${viaLabel}` : ''}`,
        errors.length ? 'warning' : 'success',
      );
    } catch (error) {
      showNotice('searchNotice', error.message || '搜索失败', 'error');
      $('searchResults').innerHTML = '';
      console.error('[搜索] 失败', error);
    } finally {
      $('searchButton').disabled = false;
      $('searchButton').textContent = '搜索';
    }
  }

  /* ---------------- playlist ---------------- */

  /** 从歌单链接里提取平台与 ID（纯本地正则）。 */
  function identifyPlaylistUrl(url) {
    const rules = [
      [/music\.163\.com.*[?#&]id=(\d+)/i, 'wy'],
      [/y\.qq\.com\/n\/ryqq\/playlist\/(\w+)/i, 'tx'],
      [/i\.y\.qq\.com.*[?#&]id=(\d+)/i, 'tx'],
      [/kugou\.com.*(?:specialid|listid)=(\d+)/i, 'kg'],
      [/kuwo\.cn\/playlist_detail\/(\d+)/i, 'kw'],
      [/music\.migu\.cn.*playlist\/(\d+)/i, 'mg'],
    ];
    for (const [re, source] of rules) {
      const m = re.exec(url);
      if (m) return { source, id: m[1] };
    }
    return null;
  }

  /** 歌单 SPA 双态切换：列表态 ↔ 详情态（整页替换，替代原来的 scrollIntoView 跳转）。 */
  /** 新版 HTML 才有两个 pane；页面是旧缓存时返回 false，调用方回退到滚动定位。 */
  function hasPlaylistPanes() {
    return !!($('plListPane') && $('plDetailPane'));
  }

  function showPlaylistList() {
    if (!hasPlaylistPanes()) return;
    $('plListPane').classList.remove('hidden');
    $('plDetailPane').classList.add('hidden');
    // 回到列表态时清掉输入框：openPlaylistById / 已保存歌单都会往里填 ID，
    // 不清的话返回后输入框还留着上次的歌单 ID，看起来像"默认填了一个"。
    const input = $('playlistInput');
    if (input) input.value = '';
    const main = $('main');
    if (main) main.scrollTop = 0;
  }

  function showPlaylistDetail() {
    if (!hasPlaylistPanes()) {
      console.warn('[歌单] 页面结构为旧版（缺 #plListPane/#plDetailPane），请强制刷新页面以启用歌单页内切换');
      return;
    }
    $('plListPane').classList.add('hidden');
    $('plDetailPane').classList.remove('hidden');
    const main = $('main');
    if (main) main.scrollTop = 0;
  }

  async function openPlaylist() {
    const raw = $('playlistInput').value.trim();
    let platform = $('playlistPlatform').value;
    let id = raw;

    // 本地正则识别歌单链接，无需网络往返。
    if (/^https?:\/\//i.test(raw)) {
      const identified = identifyPlaylistUrl(raw);
      if (identified) {
        platform = identified.source;
        id = identified.id;
        $('playlistPlatform').value = platform;
      }
    }

    // 校验失败：留在列表态，提示就显示在输入框下方（不切页）。
    if (!id) return showNotice('playlistNotice', '请输入歌单链接或歌单 ID。', 'error');
    if (!platform) return showNotice('playlistNotice', '请选择平台，或直接粘贴完整歌单链接（可自动识别）。', 'error');

    $('openPlaylistButton').disabled = true;
    hideNotice('playlistNotice');
    // 校验通过 → 立刻切到详情态，加载/错误提示都显示在详情页里。
    showPlaylistDetail();
    hideNotice('plDetailNotice');
    $('playlistResults').innerHTML = '<div class="empty">正在读取歌单…</div>';
    $('playlistSummary').classList.add('hidden');

    try {
      // ── Tier 1: native upstream via edge proxy (ammo-free) ──────────────
      // ── Tier 2: Ammo gateway (last resort) ─────────────────────────────
      let data;
      let via = '';
      try {
        data = await loadPlaylistNative(platform, id);
        via = '原生代理';
      } catch (e) {
        console.info('[歌单] 原生读取失败，回退 Ammo:', e.message);
        const params = new URLSearchParams();
        params.set('source', platform);
        params.set('id', id);
        data = await window.LX_AMMO.fetchJsonWithRetry(
          `${AMMO_BASE}/api/playlist.php?${params.toString()}`,
          { cache: 'no-store' },
        );
        via = 'Ammo';
      }
      if (!data?.ok) throw new Error(data?.message || '歌单读取失败');
      const tracks = (data.tracks || []).map(A.normalizeSong).filter(Boolean);
      const meta = data.playlist || {};
      const title = meta.title || id;

      $('playlistSummary').classList.remove('hidden');
      $('playlistSummary').innerHTML = `
        <div class="pl-copy">
          <strong>${esc(title)}</strong>
          <span>${esc(meta.creator || '')}${meta.source ? ` · ${esc(A.PLATFORM_NAMES[meta.source] || meta.source)}` : ''} · ${tracks.length} 首</span>
        </div>
        <div class="head-actions">
          <button type="button" class="secondary-button" id="playlistPlayAll">▶ 全部播放</button>
          <button type="button" class="ghost-button" id="playlistPushAll">➕ 推送到队列</button>
          <button type="button" class="ghost-button" id="playlistSave">💾 保存</button>
          <button type="button" class="ghost-button" id="playlistLxmcExport" title="导出为 lx-music .lxmc 文件（可导入 lx-music-desktop）">⬇ 导出 lxmc</button>
        </div>`;

      // ▶ 全部播放：直接入队并开始播放（歌曲需先解析音频）
      $('playlistPlayAll').addEventListener('click', async () => {
        if (!tracks.length) return toast('歌单为空', 'warn');
        A.state.queue = [...tracks];
        A.state.queueIndex = 0;
        A.saveQueue();
        A.renderQueue();
        toast(`已加入队列 ${tracks.length} 首，开始播放`, 'ok');
        if (tracks.length) A.playSong(tracks[0], { fromQueue: true });
      });

      // ➕ 推送到队列：将所有曲目推入队列（逐首解析）
      $('playlistPushAll').addEventListener('click', async () => {
        if (!tracks.length) return toast('歌单为空', 'warn');
        const btn = $('playlistPushAll');
        btn.disabled = true;
        btn.textContent = '⏳ 推送中…';
        let ok = 0, fail = 0;
        for (const song of tracks) {
          try {
            await A.resolveAndPush(song);
            ok++;
          } catch {
            fail++;
          }
        }
        btn.disabled = false;
        btn.textContent = '➕ 推送到队列';
        toast(fail ? `推送完成：✅ ${ok} 首 · ❌ ${fail} 首失败` : `已推送 ${ok} 首到队列`, fail ? 'warning' : 'ok');
        A.renderQueue();
      });

      // 💾 保存歌单
      $('playlistSave').addEventListener('click', () => {
        const entry = { id: meta.id || id, source: meta.source || platform, title: meta.title || id, url: raw };
        if (!A.state.savedPlaylists.some((item) => item.id === entry.id && item.source === entry.source)) {
          A.state.savedPlaylists.unshift(entry);
          A.savePlaylists();
          renderSavedPlaylists();
          toast('歌单已保存', 'ok');
        } else {
          toast('歌单已在列表中');
        }
      });

      // ⬇ 导出 lxmc（lx-music-desktop 可导入；.lxmc = gzip JSON，桌面端 readLxConfigFile 直接识别）
      $('playlistLxmcExport').addEventListener('click', async () => {
        if (!tracks.length) return toast('歌单为空', 'warn');
        if (!window.LX_LXMC) return toast('lxmc 模块未加载', 'err');
        try {
          const ext = await window.LX_LXMC.exportFile(tracks, {
            id: meta.id || id, name: meta.title || id, source: meta.source || platform, sourceListId: meta.id || id,
          }, 'lx-pl-' + String(meta.id || id));
          toast(ext === 'lxmc' ? `已导出 ${tracks.length} 首 → .lxmc` : `已导出 ${tracks.length} 首 → .json（浏览器无 gzip，桌面端同样可读）`, 'ok');
        } catch (e) { toast('导出失败：' + (e.message || e), 'err'); }
      });

      A.renderResults('playlistResults', tracks, { emptyText: '该歌单没有可用的曲目。', showPushButton: true });
      showNotice('plDetailNotice', `已载入 ${tracks.length} 首（${via || 'Ammo'}）`, 'success');
    } catch (error) {
      showNotice('plDetailNotice', error.message || '歌单读取失败', 'error');
      $('playlistResults').innerHTML = '';
      console.error('[歌单] 失败', error);
    } finally {
      $('openPlaylistButton').disabled = false;
    }
  }

  function renderSavedPlaylists() {
    const box = $('savedPlaylists');
    if (!box) return;
    if (!A.state.savedPlaylists.length) {
      box.innerHTML = '<div class="empty">还没有保存的歌单。打开歌单后可保存以便快速访问。</div>';
      return;
    }
    box.innerHTML = A.state.savedPlaylists.map((item, index) => `
      <div class="saved-pl">
        <span title="${esc(item.title || item.id)}">${esc(item.title || item.id)}</span>
        <button type="button" class="mini-button" data-saved-open="${index}">打开</button>
        <button type="button" class="mini-button" data-saved-del="${index}">删除</button>
      </div>`).join('');
    box.querySelectorAll('[data-saved-open]').forEach((button) => {
      button.addEventListener('click', () => {
        const item = A.state.savedPlaylists[Number(button.dataset.savedOpen)];
        if (!item) return;
        $('playlistPlatform').value = item.source || '';
        $('playlistInput').value = item.id;
        openPlaylist();
      });
    });
    box.querySelectorAll('[data-saved-del]').forEach((button) => {
      button.addEventListener('click', () => {
        A.state.savedPlaylists.splice(Number(button.dataset.savedDel), 1);
        A.savePlaylists();
        renderSavedPlaylists();
      });
    });
  }

  /* ---------------- source management ---------------- */

  function renderAmmoList() {
    const list = $('ammoList');
    if (!list) return;
    const sources = window.LX_AMMO?.registry.sources || [];
    if (!sources.length) {
      list.innerHTML = '<div class="empty">尚未装载任何弹药。请在上面的三个标签页里添加源。</div>';
      A.renderAmmoBadge();
      return;
    }
    list.innerHTML = sources.map((source) => {
      const platforms = Object.entries(source.platforms || {})
        .map(([id, meta]) => `${A.PLATFORM_NAMES[id] || id}(${(meta.qualities || []).length ? meta.qualities.join('/') : '?'})`)
        .join(' · ');
      return `
        <div class="ammo-row ${source.enabled === false ? 'disabled' : ''}">
          <div class="ammo-main">
            <strong>${esc(source.name)}</strong>
            <span>${esc(source.kind === 'manifest' ? 'Manifest Ammo' : source.kind === 'lxjs' ? 'LX 脚本' : 'HTTP 端点')} · ${esc(source.versionName || '')}</span>
            <small>${esc(source.baseUrl || '')}${platforms ? ` | ${esc(platforms)}` : ''}</small>
          </div>
          <button type="button" class="mini-button" data-ammo-toggle="${esc(source.id)}">${source.enabled === false ? '启用' : '停用'}</button>
          <button type="button" class="mini-button" data-ammo-test="${esc(source.id)}">测试</button>
          <button type="button" class="danger-outline" data-ammo-remove="${esc(source.id)}">卸载</button>
        </div>`;
    }).join('');

    list.querySelectorAll('[data-ammo-remove]').forEach((button) => {
      button.addEventListener('click', () => {
        window.LX_AMMO.registry.remove(button.dataset.ammoRemove);
        renderAmmoList();
        toast('已卸载');
      });
    });
    list.querySelectorAll('[data-ammo-toggle]').forEach((button) => {
      button.addEventListener('click', () => {
        const source = sources.find((item) => item.id === button.dataset.ammoToggle);
        if (!source) return;
        window.LX_AMMO.registry.setEnabled(source.id, source.enabled === false);
        renderAmmoList();
      });
    });
    list.querySelectorAll('[data-ammo-test]').forEach((button) => {
      button.addEventListener('click', () => testAmmo(button.dataset.ammoTest, button));
    });
    A.renderAmmoBadge();
  }

  async function testAmmo(id, button) {
    const source = window.LX_AMMO?.registry.sources.find((item) => item.id === id);
    if (!source) return;
    const original = button.textContent;
    button.disabled = true;
    button.textContent = '测试中…';
    const started = performance.now();
    try {
      if (source.kind === 'lxjs') {
        await source.init();
        const platforms = Object.keys(source.platforms || {});
        toast(`${source.name} 加载成功 · 平台 ${platforms.join('/') || '未声明'} · ${Math.round(performance.now() - started)}ms`, 'ok');
      } else {
        const result = await source.resolve('tx', '04Z8Ihr0JIu5s', '128k', null);
        toast(`${source.name} 解析成功 · ${Math.round(performance.now() - started)}ms`, 'ok');
        console.log('[测试] 解析结果', result);
      }
    } catch (error) {
      toast(`${source.name} 失败：${error.message || error}`, 'err');
    } finally {
      button.disabled = false;
      button.textContent = original;
    }
  }

  async function loadManifest() {
    const url = $('manifestUrl').value.trim();
    if (!url) return showNotice('loaderNotice', 'Manifest URL 不能为空。', 'error');
    $('loadAmmoButton').disabled = true;
    hideNotice('loaderNotice');
    try {
      const source = await window.LX_AMMO.registry.loadManifest(url);
      renderAmmoList();
      showNotice('loaderNotice', `已装载：${source.name}`, 'success');
      toast(`已装载 ${source.name}`, 'ok');
      $('manifestUrl').value = '';
    } catch (error) {
      showNotice('loaderNotice', `装载失败：${error.message || error}`, 'error');
    } finally {
      $('loadAmmoButton').disabled = false;
    }
  }

  async function loadLxScriptFromFile(file) {
    if (!file) return showNotice('loaderNotice', '请先选择脚本文件。', 'error');
    try {
      const code = await file.text();
      const source = await window.LX_AMMO.registry.loadLxScript(code, file.name.replace(/\.js$/i, ''));
      renderAmmoList();
      showNotice('loaderNotice', `已装载 LX 脚本：${source.name}`, 'success');
      toast(`已装载 ${source.name}`, 'ok');
    } catch (error) {
      showNotice('loaderNotice', `装载失败：${error.message || error}`, 'error');
    }
  }

  /** 取脚本文本：优先走边缘代理（多数 LX 脚本服务器无 CORS 头，浏览器直连 fetch 会被拦，
      但地址栏直接打开正常），代理不可用时回退直连（脚本自带 CORS 头时可用）。 */
  async function fetchLxScriptText(url) {
    const proxy = window.__LX_PROXY__;
    if (proxy) {
      try {
        const base = await proxy.resolve();
        if (base) {
          const resp = await fetch(`${base}/${encodeURIComponent(url)}`, { cache: 'no-store' });
          if (resp.ok) return await resp.text();
          // 403（主机未在代理白名单）/ 502 等 → 落到下面的直连兜底
        }
      } catch { /* 代理不可用 → 直连兜底 */ }
    }
    const resp = await fetch(url, { cache: 'no-store' });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return await resp.text();
  }

  async function loadLxScriptFromUrl() {
    const url = $('lxSourceUrl').value.trim();
    if (!url) return showNotice('loaderNotice', '脚本 URL 不能为空。', 'error');
    try {
      const code = await fetchLxScriptText(url);
      // 用 URL 解析取文件名，避免 query/hash 混进脚本名（如 animemusic.js?v=1）
      let name = 'LX 脚本';
      try {
        const file = new URL(url).pathname.split('/').pop() || '';
        name = file.replace(/\.js$/i, '') || 'LX 脚本';
      } catch { /* URL 非法时保留默认名 */ }
      const source = await window.LX_AMMO.registry.loadLxScript(code, name);
      renderAmmoList();
      showNotice('loaderNotice', `已装载 LX 脚本：${source.name}`, 'success');
      toast(`已装载 ${source.name}`, 'ok');
      $('lxSourceUrl').value = '';
    } catch (error) {
      showNotice('loaderNotice', `装载失败：${error.message || error}。若提示 Failed to fetch，通常是脚本服务器未开放 CORS 且其主机未在代理白名单内。`, 'error');
    }
  }

  function loadHttpSource() {
    const baseUrl = $('httpBaseUrl').value.trim();
    const resolvePath = $('httpResolvePath').value.trim();
    const searchPath = $('httpSearchPath').value.trim();
    const name = $('httpName').value.trim();
    if (!baseUrl) return showNotice('loaderNotice', '请填写 Base URL。', 'error');
    if (!resolvePath) return showNotice('loaderNotice', '请填写 Resolve 路径。', 'error');
    try {
      const source = window.LX_AMMO.registry.loadHttp({
        id: `http:${baseUrl}`,
        name: name || baseUrl,
        baseUrl,
        resolvePath,
        searchPath,
        platforms: {},
      });
      renderAmmoList();
      showNotice('loaderNotice', `已装载 HTTP 端点：${source.name}`, 'success');
      toast('已装载 HTTP 端点', 'ok');
    } catch (error) {
      showNotice('loaderNotice', `装载失败：${error.message || error}`, 'error');
    }
  }

  /* ---------------- favorites import/export ---------------- */

  function exportFavorites() {
    const blob = new Blob([JSON.stringify(A.state.favorites, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'lx-web-shell-favorites.json';
    a.click();
    URL.revokeObjectURL(url);
  }

  async function importFavorites(file) {
    if (!file) return;
    let raws;
    try {
      if (window.LX_LXMC) {
        // 统一走 lxmc 解析：.lxmc(gzip)/.json/桌面端 playListPart_v2/本壳收藏数组 JSON 都能读
        const { songs } = await window.LX_LXMC.parseFile(file);
        raws = songs;
      } else {
        raws = JSON.parse(await file.text());
        if (!Array.isArray(raws)) throw new Error('JSON 必须是数组');
      }
    } catch (e) { return toast(`导入失败：${e.message || e}`, 'err'); }
    try {
      let added = 0;
      for (const item of raws) {
        const song = A.normalizeSong(item);
        if (!song) continue;
        if (!A.state.favorites.some((f) => A.songKey(f) === A.songKey(song))) {
          A.state.favorites.push(song);
          added += 1;
        }
      }
      A.saveFavorites();
      A.renderFavorites();
      toast(`导入完成，新增 ${added} 首`, 'ok');
    } catch (error) {
      toast(`导入失败：${error.message || error}`, 'err');
    }
  }

  // 导出收藏为 lx-music .lxmc（桌面端可导入）；不支持 gzip 时自动降级 .json
  async function exportLxmcFavorites() {
    if (!A.state.favorites.length) return toast('收藏为空，没有可导出的内容', 'warn');
    if (!window.LX_LXMC) return toast('lxmc 模块未加载', 'err');
    try {
      const ext = await window.LX_LXMC.exportFile(A.state.favorites, { id: 'love', name: '我的收藏', source: 'local' }, 'lx-favorites');
      toast(ext === 'lxmc' ? `已导出 ${A.state.favorites.length} 首 → .lxmc` : `已导出 ${A.state.favorites.length} 首 → .json`, 'ok');
    } catch (e) { toast('导出失败：' + (e.message || e), 'err'); }
  }

  /* ---------------- wiring ---------------- */

  function wireEvents() {
    // Both the desktop icon rail and the mobile bottom tabs share .nav-item.
    document.querySelectorAll('.nav-item[data-view]').forEach((button) => {
      button.addEventListener('click', () => {
        A.switchView(button.dataset.view);
        if (button.dataset.view === 'sources') renderAmmoList();
      });
    });

    // Theme picker — 主入口是「设置」页里的内联列表 #themePickerList；
    // 桌面侧栏 #themeButton 仍保留为快捷入口，两者共用同一套渲染与 applyTheme。
    const themeMenu = $('themeMenu');
    const themeList = $('themePickerList');
    const themeButtons = Array.from(document.querySelectorAll('[data-theme-toggle]'));
    if (themeMenu || themeList) {
      const renderButtons = (container) => {
        if (!container) return;
        const current = window.LX_THEME?.current?.id;
        container.innerHTML = (window.LX_THEME?.THEMES || []).map((theme) => `
          <button type="button" data-theme-id="${theme.id}" class="${theme.id === current ? 'current' : ''}">
            <span class="swatch" style="background:${theme.isDark ? '#333' : theme.primary}"></span>${theme.name}
          </button>`).join('');
        container.querySelectorAll('[data-theme-id]').forEach((button) => {
          button.addEventListener('click', () => {
            const theme = window.LX_THEME.applyTheme(button.dataset.themeId);
            renderAll();
            console.log(`%c[LX theme] 已切换到「${theme.name}」`, 'color:#c792ea;font-weight:bold');
          });
        });
      };
      const renderAll = () => { renderButtons(themeMenu); renderButtons(themeList); };
      renderAll();
      themeButtons.forEach((btn) => {
        btn.addEventListener('click', (event) => {
          event.stopPropagation();
          if (!themeMenu) return;
          themeMenu.classList.toggle('hidden');
          renderAll();
        });
      });
      document.addEventListener('click', (event) => {
        if (!themeMenu || themeMenu.classList.contains('hidden')) return;
        if (themeMenu.contains(event.target)) return;
        if (themeButtons.some((b) => b.contains(event.target))) return;
        themeMenu.classList.add('hidden');
      });
    }

    document.querySelectorAll('.tab').forEach((button) => {
      button.addEventListener('click', () => {
        document.querySelectorAll('.tab').forEach((tab) => tab.classList.toggle('active', tab === button));
        document.querySelectorAll('.tab-panel').forEach((panel) => {
          panel.classList.toggle('active', panel.dataset.tab === button.dataset.tab);
        });
      });
    });

    document.querySelectorAll('#platformTabs .tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        document.querySelectorAll('#platformTabs .tab').forEach((t) => t.classList.remove('active'));
        tab.classList.add('active');
        if (window.LX_APP) window.LX_APP.state.platform = tab.dataset.platform;
        console.log(`%c[LX search] 平台切换 → ${tab.dataset.platform}`, 'color:#c792ea');
      });
    });
    $('searchButton').addEventListener('click', () => runSearch(1));
    $('keyword').addEventListener('keydown', (event) => {
      if (event.key === 'Enter') runSearch(1);
    });
    $('prevPage').addEventListener('click', () => runSearch(Math.max(1, A.state.page - 1)));
    $('nextPage').addEventListener('click', () => runSearch(A.state.page + 1));
    $('searchPushAllButton').addEventListener('click', async () => {
      const tracks = A.state.results || [];
      if (!tracks.length) return A.toast('没有可推送的搜索结果', 'warn');
      const btn = $('searchPushAllButton');
      btn.disabled = true;
      btn.textContent = '⏳ 推送中…';
      let ok = 0, fail = 0;
      for (const song of tracks) {
        try { await A.resolveAndPush(song); ok++; } catch { fail++; }
      }
      btn.disabled = false;
      btn.textContent = '➕ 推送本页到队列';
      A.renderQueue();
      A.toast(fail ? `推送完成：✅ ${ok} 首 · ❌ ${fail} 首失败` : `已推送 ${ok} 首到队列`, fail ? 'warning' : 'ok');
    });

    $('openPlaylistButton').addEventListener('click', openPlaylist);
    $('playlistInput').addEventListener('keydown', (event) => {
      if (event.key === 'Enter') openPlaylist();
    });

    // ── Online playlist (hot/recommend) ──────────────────────────────────────
    function renderPlatformTabs() {
      const row = $('playlistPlatformRow');
      row.innerHTML = '';
      for (const [key, cfg] of Object.entries(PLAYLIST_PLATFORMS)) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'pl-plat-btn'
          + (key === _plSource ? ' active' : '')
          + (cfg.ok ? '' : ' unsupported');
        btn.textContent = cfg.label;
        if (cfg.ok) {
          btn.addEventListener('click', () => {
            _plSource = key; _plPage = 0; _plTag = '';
            renderPlatformTabs();
            renderTagChips();
            loadPlaylistPage();
          });
        }
        row.appendChild(btn);
      }
    }

    function renderTagChips() {
      const row = $('playlistTagRow');
      const cfg = PLAYLIST_PLATFORMS[_plSource];
      if (!cfg || !cfg.ok) { row.classList.add('hidden'); return; }
      row.classList.remove('hidden');
      let items;
      if (_plSource === 'wy')  items = WY_CATS;
      else if (_plSource === 'tx') items = TX_CATS;
      else if (_plSource === 'kg') items = KG_SORTS;
      else if (_plSource === 'kw') items = KW_ORDERS;
      else items = []; // mg has no tags
      row.innerHTML = '';
      items.forEach((item) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        const isActive = _plSource === 'kg' ? item.id === _plTag
                       : _plSource === 'kw' ? item.order === _plTag
                       : (! _plTag && item.name === '全部');
        btn.className = 'cat-tab' + (isActive ? ' active' : '');
        btn.textContent = item.name;
        btn.addEventListener('click', () => {
          row.querySelectorAll('.cat-tab').forEach(t => t.classList.remove('active'));
          btn.classList.add('active');
          _plTag = _plSource === 'kg' ? item.id : item.order ?? String(item.cat ?? item.id ?? '');
          _plPage = 0;
          loadPlaylistPage();
        });
        row.appendChild(btn);
      });
      if (_plSource === 'mg') row.classList.add('hidden');
    }

    async function loadPlaylistPage() {
      const grid = $('playlistGrid');
      const moreBtn = $('plMoreBtn');
      const cfg = PLAYLIST_PLATFORMS[_plSource];
      if (!cfg || !cfg.ok) {
        grid.innerHTML = '<div class="empty" style="grid-column:1/-1">该平台暂不支持在线歌单推荐</div>';
        moreBtn.classList.add('hidden');
        showNotice('plNotice', `${cfg?.label || _plSource} 的热门歌单功能尚未接入`, 'warning');
        return;
      }
      grid.innerHTML = '<div class="empty" style="grid-column:1/-1">加载中…</div>';
      moreBtn.classList.add('hidden');
      hideNotice('plNotice');

      // Tier 1: browser direct
      let data = null;
      let via = '';
      try {
        console.log(`%c[LX playlist] 直连尝试 ${_plSource}`, 'color:#7fd6a0');
        data = await fetchDirectHotPlaylist(_plSource, _plTag, _plPage);
        if (data && data.playlists?.length) {
          via = 'direct';
          console.log(`%c[LX playlist] ${_plSource} 直连成功 ${data.playlists.length} 条`, 'color:#7aa2ff');
        }
      } catch (err) {
        console.info(`%c[LX playlist] ${_plSource} 直连失败 (${err.message})`, 'color:#89ddff');
      }

      // Tier 2: edge proxy
      if (!data) {
        let proxyBaseUrl = null;
        if (PROXY_AUTO_DETECT) {
          try { proxyBaseUrl = await PROXY_AUTO_DETECT.resolve(); } catch {}
        }
        if (proxyBaseUrl) {
          try {
            console.log(`%c[LX playlist] 经边缘代理请求 ${_plSource}`, 'color:#e0af68');
            const proxyUrl = buildHotPlaylistProxyUrl(proxyBaseUrl, _plSource, _plTag, _plPage);
            const resp = await fetch(proxyUrl, { cache: 'no-store' });
            if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
            const raw = await resp.json();
            // Proxy returns the RAW upstream response (no `ok` wrapper).
            // Parse it with the same platform-aware parser used by Tier 1.
            const parsed = parseHotPlaylistResponse(_plSource, raw);
            if (parsed?.ok && parsed?.playlists?.length) {
              data = parsed;
              via = 'proxy';
              console.log(`%c[LX playlist] ${_plSource} 代理成功 ${data.playlists.length} 条`, 'color:#7aa2ff');
            } else throw new Error('proxy returned no playlists');
          } catch (err) {
            console.warn(`%c[LX playlist] ${_plSource} 代理失败 (${err.message})`, 'color:#ff5d73');
          }
        }
      }

      // Tier 3: Ammo gateway (last resort — keeps returning correct data for now)
      if (!data) {
        try {
          console.log(`%c[LX playlist] 最终走 Ammo 网关 ${_plSource}`, 'color:#c792ea');
          const ammoData = await window.LX_AMMO.fetchJsonWithRetry(
            buildAmmoHotPlaylistUrl(_plSource, _plTag, _plPage),
            { cache: 'no-store' },
          );
          if (ammoData?.ok && ammoData?.playlists?.length) {
            data = ammoData;
            via = 'ammo';
          } else throw new Error(ammoData?.message || 'Ammo returned no playlists');
        } catch (err) {
          console.error(`%c[LX playlist] ${_plSource} Ammo失败 (${err.message})`, 'color:#ff5d73');
        }
      }

      if (!data?.playlists?.length) {
        grid.innerHTML = '<div class="empty">暂无歌单</div>';
        if (!via) showNotice('plNotice', '加载失败，请稍后重试', 'error');
        return;
      }

      grid.innerHTML = '';
      for (const pl of data.playlists) {
        const card = document.createElement('div');
        card.className = 'pl-card';
        const thumb = (pl.cover || '').replace(/^http:/, 'https:');
        card.innerHTML = `
          <img class="pl-card-cover" src="${esc(thumb)}" alt="" loading="lazy" onerror="this.style.display='none'">
          <div class="pl-card-info">
            <div class="pl-card-title">${esc(pl.title)}</div>
            <div class="pl-card-meta">${esc(pl.creator || '')} · ${pl.trackCount ?? '?'} 首</div>
          </div>`;
        card.addEventListener('click', () => openPlaylistById(pl.source, pl.id));
        grid.appendChild(card);
      }
      // 咪咕 recommend 是固定树（非分页），禁用"加载更多"避免重复
      if (_plSource !== 'mg' && (_plPage + 1) * PL_LIMIT < (data.total || 0)) {
        moreBtn.classList.remove('hidden');
        moreBtn.disabled = false;
        moreBtn.textContent = '加载更多';
        moreBtn.onclick = () => { _plPage++; loadPlaylistPage(); };
      }
      showNotice('plNotice', `共 ${data.total || '?'} 个歌单（${via || 'Ammo'}）`, 'success');
    }

    /** Build the upstream URL for direct browser calls (tier 1). */
    function buildDirectHotPlaylistUrl(platform, catParam, page) {
      const offset = page * PL_LIMIT;
      if (platform === 'wy') {
        // Netease unauthenticated playlist list endpoint (works without login)
        const qs = new URLSearchParams({
          cat: catParam || '全部',
          order: 'hot',
          limit: String(PL_LIMIT),
          offset: String(offset),
          total: 'false',
        });
        return `https://music.163.com/api/playlist/list?${qs.toString()}`;
      }
      if (platform === 'tx') {
        // QQ Music fcg endpoint; categoryId defaults to 10000000 (全部)
        // Note: omit `platform` param — `yqq.json` triggers JSONP wrapper which
        // makes `resp.json()` fail when going through the edge proxy.
        const categoryId = catParam ? Number(catParam) : 10000000;
        const qs = new URLSearchParams({
          picmid: '1', rnd: Math.random().toString(), g_tk: '732560869',
          loginUin: '0', hostUin: '0', format: 'json', inCharset: 'utf8',
          outCharset: 'utf-8', notice: '0', needNewCode: '0',
          categoryId: String(categoryId), sortId: '5',
          sin: String(offset), ein: String(offset + PL_LIMIT),
        });
        return `https://c.y.qq.com/splcloud/fcgi-bin/fcg_get_diss_by_tag.fcg?${qs.toString()}`;
      }
      if (platform === 'kg') {
        // KuGou special list — HTTP only (HTTPS cert fails from US datacenter IPs)
        // Browser direct (Tier 1) will be blocked by mixed-content; Tier 2 proxy handles it.
        const qs = new URLSearchParams({
          is_ajax: '1', cdn: 'cdn', t: catParam || '5', c: '', p: String(page + 1),
        });
        return `http://www2.kugou.kugou.com/yueku/v9/special/getSpecial?${qs.toString()}`;
      }
      if (platform === 'kw') {
        // KuWo recommendation API — no auth needed
        const order = catParam || 'hot';
        const qs = new URLSearchParams({
          loginUid: '0', loginSid: '0', appUid: '76039576',
          pn: String(page + 1), rn: String(PL_LIMIT), order,
        });
        return `https://wapi.kuwo.cn/api/pc/classify/playlist/getRcmPlayList?${qs.toString()}`;
      }
      if (platform === 'mg') {
        // Migu playlist square recommend — nested tree; pageNo = page+1
        return `https://app.c.nf.migu.cn/pc/bmw/page-data/playlist-square-recommend/v1.0?templateVersion=2&pageNo=${page + 1}`;
      }
      throw new Error(`unsupported platform for hot playlists: ${platform}`);
    }

    /** Parse the upstream response body into our internal shape. */
    function parseHotPlaylistResponse(platform, raw) {
      if (platform === 'wy') {
        const items = Array.isArray(raw?.playlists) ? raw.playlists : [];
        return { ok: true, total: raw?.total ?? items.length, playlists: items.map((p) => ({
          id: String(p.id ?? ''), source: 'wy', title: p.name ?? '',
          creator: p.creator?.nickname ?? '', cover: p.coverImgUrl ?? p.picUrl ?? '',
          trackCount: p.trackCount ?? 0,
        })).filter((p) => p.id && p.title) };
      }
      if (platform === 'tx') {
        const items = Array.isArray(raw?.data?.list) ? raw.data.list : [];
        return { ok: true, total: raw?.data?.sum ?? items.length, playlists: items.map((item) => ({
          id: String(item.dissid ?? ''), source: 'tx', title: item.dissname ?? '',
          creator: item.nick ?? item.creator ?? '', cover: item.imgurl ?? '', trackCount: 0,
        })).filter((p) => p.id && p.title) };
      }
      if (platform === 'kg') {
        // Ammo returns {ok:true, playlists:[...]} with standard fields
        // Raw endpoint returns {special_db:[{specialid,specialname,nickname,img,song_count,...}]}
        const rawItems = Array.isArray(raw?.special_db) ? raw.special_db
                        : Array.isArray(raw?.playlists) ? raw.playlists : [];
        return { ok: true, total: rawItems.length, playlists: rawItems.map((item) => ({
          id: String(item.specialid ?? item.id ?? ''), source: 'kg',
          title: item.specialname ?? item.name ?? '',
          creator: item.nickname ?? '',
          cover: (item.img ?? '').replace(/^http:/, 'https:'),
          trackCount: parseInt(item.song_count ?? item.total ?? 0, 10) || 0,
        })).filter((p) => p.id && p.title) };
      }
      if (platform === 'kw') {
        const data = raw?.data ?? {};
        const items = Array.isArray(data.data) ? data.data
                      : Array.isArray(raw?.playlists) ? raw.playlists : [];
        return { ok: true, total: data.total ?? items.length, playlists: items.map((item) => ({
          id: String(item.id ?? ''), source: 'kw', title: item.name ?? '',
          creator: item.uname ?? '', cover: (item.img ?? '').replace(/^http:/, 'https:'),
          trackCount: parseInt(item.total ?? 0, 10) || 0,
        })).filter((p) => p.id && p.title) };
      }
      if (platform === 'mg') {
        // 咪咕 playlist-square-recommend：响应为 { code, info, data: { contents: [嵌套树] } }
        // 歌单 = 树里 resType/resourceType=2021 的节点；flattenMgTree 已去重
        const contents = Array.isArray(raw?.data?.contents) ? raw.data.contents
                       : Array.isArray(raw?.contents) ? raw.contents : [];
        const items = Array.isArray(raw?.playlists) ? raw.playlists : flattenMgTree(contents);
        return { ok: true, total: items.length, playlists: items.map((p) => ({
          id: String(p.id ?? ''), source: 'mg', title: p.title ?? '',
          creator: p.creator ?? '', cover: (p.cover ?? '').replace(/^http:/, 'https:'),
          trackCount: 0,
        })).filter((p) => p.id && p.title) };
      }
      throw new Error('unknown platform');
    }

    /** Recursively flatten Migu's nested content tree to extract resourceType=2021 items. */
    function flattenMgTree(obj, results = [], seen = new Set()) {
      if (!obj) return results;
      if (Array.isArray(obj)) { obj.forEach((i) => flattenMgTree(i, results, seen)); return results; }
      if (typeof obj !== 'object') return results;
      // 咪咕歌单节点：resType/resourceType/logEvent.resourceType === '2021'，id 在 resId/logEvent.resourceId
      const resType = String(obj.resType ?? obj.resourceType ?? obj.logEvent?.resourceType ?? '');
      const resId = obj.resId ?? obj.logEvent?.resourceId;
      if (resType === '2021' && resId && !seen.has(String(resId))) {
        seen.add(String(resId));
        let cover = obj.img || obj.img2 || '';
        if (cover && !/^https?:/i.test(cover)) cover = 'http://d.musicapp.migu.cn' + cover;
        results.push({ id: String(resId), title: obj.txt || obj.logEvent?.contentName || '', creator: '', cover });
      }
      for (const v of Object.values(obj)) {
        if (v && typeof v === 'object') flattenMgTree(v, results, seen);
      }
      return results;
    }

    /** Tier 1: attempt direct browser call (may fail due to CORS). */
    async function fetchDirectHotPlaylist(platform, catParam, page) {
      const url = buildDirectHotPlaylistUrl(platform, catParam, page);
      const resp = await fetch(url, { cache: 'no-store' });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const raw = await resp.json();
      return parseHotPlaylistResponse(platform, raw);
    }

    /** Tier 2: build the proxy-forwarded URL. */
    function buildHotPlaylistProxyUrl(proxyBaseUrl, platform, catParam, page) {
      const upstream = buildDirectHotPlaylistUrl(platform, catParam, page);
      return `${proxyBaseUrl}/${encodeURIComponent(upstream)}`;
    }

    /** Tier 3: build the Ammo fallback URL. */
    function buildAmmoHotPlaylistUrl(platform, catParam, page) {
      const params = new URLSearchParams();
      params.set('type', 'hot');
      params.set('source', platform);
      params.set('page', String(page));
      params.set('limit', String(PL_LIMIT));
      if (platform === 'wy' && catParam) params.set('cat', catParam);
      else if (platform === 'tx' && catParam) params.set('cat', catParam);
      return `${AMMO_BASE}/api/playlist.php?${params.toString()}`;
    }

    async function openPlaylistById(source, id) {
      $('playlistPlatform').value = source;
      $('playlistInput').value = id;
      // openPlaylist() 内部校验通过后会切到详情态（整页替换列表），
      // 不再需要 scrollIntoView 把用户"拽"到页面底部。
      await openPlaylist();
      // 兜底：页面是旧版 HTML（无 pane）时仍按老方式滚到结果，避免"点了没反应"。
      if (!hasPlaylistPanes()) {
        const sum = $('playlistSummary'), note = $('playlistNotice');
        const target = (!sum || sum.classList.contains('hidden'))
          ? ((!note || note.classList.contains('hidden')) ? $('playlistResults') : note)
          : sum;
        if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }

    // 返回按钮：回到歌单列表态
    $('plBackBtn')?.addEventListener('click', showPlaylistList);

    // 点侧栏/底栏「歌单」tab：若正停在详情态，回到列表态
    document.querySelectorAll('.nav-item[data-view="playlists"]').forEach((el) => {
      el.addEventListener('click', showPlaylistList);
    });

    renderPlatformTabs();
    renderTagChips();
    loadPlaylistPage();

    /* ── 排行榜 (Leaderboard) — 五大平台官方榜单，全走原生代理 ──────────── */
    const LB = window.LX_LEADERBOARD;
    // 分页 vs 单页取数: kw/kg 真分页(30/页翻页); wy/tx/mg 上游一次给完 → 这些平台用大 limit(100)
    // 一次拿满整榜, 而不是被 30 卡住丢数据(实测 tx num=30→30首 / num=200→封顶100首)。
    const LB_PAGE_LIMITS = { wy: 100, tx: 100, mg: 100, kw: 30, kg: 30 };
    const _lb = { platform: 'wy', boardId: null, boardName: '', page: 1, limit: LB_PAGE_LIMITS.wy, songs: [], seq: 0 };
    // 只有上游真支持翻页的平台才提供「加载更多」。wy(榜单接口忽略 limit/offset，
    // 一次给全)、tx(musicu top-N)、mg(一次全量) 都是单页给完，翻页会拿回同样数据被去重清空
    // → 下一页"完全无用"。kw(pn)/kg(page) 真分页，下一页会拿到新曲。
    const LB_CAN_PAGE = { wy: false, tx: false, kg: true, kw: true, mg: false };

    function renderLbPlatforms() {
      const row = $('lbPlatformRow');
      row.innerHTML = '';
      LB.PLATFORMS.forEach((p) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'pl-plat-btn' + (p.code === _lb.platform ? ' active' : '');
        b.textContent = p.name;
        b.addEventListener('click', () => {
          _lb.platform = p.code; _lb.boardId = null; _lb.songs = [];
          _lb.page = 1; _lb.limit = LB_PAGE_LIMITS[p.code] || 30;
          renderLbPlatforms();
          renderLbBoards();
          loadLbBoard(false);
        });
        row.appendChild(b);
      });
    }

    function renderLbBoards() {
      const row = $('lbBoardRow');
      row.innerHTML = '';
      const boards = LB.getBoards(_lb.platform).list || [];
      if (!boards.length) { row.innerHTML = '<span class="hint">该平台无榜单</span>'; return; }
      if (!_lb.boardId) { _lb.boardId = boards[0].bangid; _lb.boardName = boards[0].name; _lb.page = 1; _lb.songs = []; }
      boards.forEach((bd) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'cat-tab' + (_lb.boardId === bd.bangid ? ' active' : '');
        b.textContent = bd.name;
        b.addEventListener('click', () => {
          _lb.boardId = bd.bangid; _lb.boardName = bd.name; _lb.page = 1; _lb.songs = [];
          renderLbBoards();
          loadLbBoard(false);
        });
        row.appendChild(b);
      });
    }

    async function loadLbBoard(append) {
      if (!_lb.boardId) return;
      const seq = ++_lb.seq; // 代次标记：只有最新一次选择的结果会被应用
      const notice = $('lbNotice');
      const more = $('lbMoreBtn');
      more.classList.add('hidden');
      notice.classList.remove('hidden');
      notice.textContent = '加载中…';
      notice.className = 'notice';
      if (!append) {
        // 立即清掉上一个平台/榜单的旧列表并收起汇总条，避免切到新榜单加载完成前
        // 旧列表仍可见导致误触。append（加载更多）保留已载列表。
        const box = $('lbResults');
        if (box) box.innerHTML = '';
        $('lbSummary')?.classList.add('hidden');
      }
      try {
        console.info(`[排行榜] 加载 ${A.PLATFORM_NAMES[_lb.platform]||_lb.platform} · ${_lb.boardName} · 第${_lb.page}页 limit=${_lb.limit}`);
        const res = await LB.getMusic(_lb.platform, _lb.boardId, _lb.page, _lb.limit);
        if (seq !== _lb.seq) return; // 期间又切了平台/榜单——丢弃这份过期结果，防止旧榜盖回
        const rawFresh = (res.list || []).map(A.normalizeSong).filter(Boolean);
        console.info(`[排行榜] 成功：本页 ${rawFresh.length} 首，累计 ${_lb.songs.length + rawFresh.length} 首`, rawFresh.length ? rawFresh[0] : null);
        let freshCount;
        if (append) {
          const seen = new Set(_lb.songs.map((s) => s.source + '::' + s.id));
          const dedup = rawFresh.filter((s) => !seen.has(s.source + '::' + s.id));
          _lb.songs = _lb.songs.concat(dedup);
          freshCount = dedup.length;
        } else {
          _lb.songs = rawFresh;
          freshCount = rawFresh.length;
        }
        notice.classList.add('hidden');
        const sum = $('lbSummary');
        sum.classList.remove('hidden');
        sum.innerHTML = `
          <div class="pl-copy">
            <strong>${esc(_lb.boardName)}</strong>
            <span>${esc(A.PLATFORM_NAMES[_lb.platform] || _lb.platform)} · 已载 ${_lb.songs.length} 首（第 ${_lb.page} 页）</span>
          </div>
          <div class="head-actions">
            <button type="button" class="secondary-button" id="lbPlayAll">▶ 全部播放</button>
            <button type="button" class="ghost-button" id="lbPushAll">➕ 推送到队列</button>
          </div>`;
        $('lbPlayAll').addEventListener('click', () => {
          if (!_lb.songs.length) return;
          A.state.queue = [..._lb.songs]; A.state.queueIndex = 0; A.saveQueue(); A.renderQueue();
          A.playSong(_lb.songs[0], { fromQueue: true });
        });
        $('lbPushAll').addEventListener('click', async (e) => {
          const btn = e.currentTarget; btn.disabled = true; btn.textContent = '⏳ 推送中…';
          let ok = 0; for (const s of _lb.songs) { try { await A.resolveAndPush(s); ok++; } catch { /* skip */ } }
          btn.disabled = false; btn.textContent = '➕ 推送到队列'; A.renderQueue();
          toast(`已推送 ${ok}/${_lb.songs.length} 首到队列`, ok ? 'ok' : 'warning');
        });
        A.renderResults('lbResults', _lb.songs, { emptyText: '该榜单暂无可用曲目。', showPushButton: true });
        if (LB_CAN_PAGE[_lb.platform] && freshCount > 0 && freshCount >= _lb.limit) {
          more.textContent = '加载更多（下一页）';
          more.classList.remove('hidden');
          more.onclick = () => { _lb.page += 1; loadLbBoard(true); };
        }
      } catch (err) {
        if (seq !== _lb.seq) return; // 期间又切了——过期请求的报错不再提示
        console.error(`[排行榜] 加载失败 ${A.PLATFORM_NAMES[_lb.platform]||_lb.platform} · ${_lb.boardName} 第${_lb.page}页:`, err);
        notice.className = 'notice';
        notice.classList.remove('hidden');
        notice.textContent = '加载失败：' + (err && err.message ? err.message : err);
      }
    }

    if (LB) {
      renderLbPlatforms();
      renderLbBoards();
      // Lazy-load the first board only when the user actually opens this view
      // (avoids 5+ background requests on page load while on the search tab).
      let _lbLoaded = false;
      const lbSection = document.querySelector('section[data-view="leaderboard"]');
      if (lbSection) {
        const ob = new MutationObserver(() => {
          if (lbSection.classList.contains('active') && !_lbLoaded) {
            _lbLoaded = true; loadLbBoard(false); ob.disconnect();
          }
        });
        ob.observe(lbSection, { attributes: true, attributeFilter: ['class'] });
      } else {
        loadLbBoard(false);
      }
    }

    $('loadAmmoButton').addEventListener('click', loadManifest);
    $('lxLoadButton').addEventListener('click', () => loadLxScriptFromFile($('lxSourceFile').files[0]));
    $('lxLoadUrlButton').addEventListener('click', loadLxScriptFromUrl);
    $('httpLoadButton').addEventListener('click', loadHttpSource);
    $('clearAmmoButton').addEventListener('click', () => {
      window.LX_AMMO.registry.sources = [];
      window.LX_AMMO.registry.persist();
      renderAmmoList();
      toast('已清空本地弹药');
    });
    $('testAllButton').addEventListener('click', async () => {
      const sources = window.LX_AMMO?.registry.active() || [];
      if (!sources.length) return toast('没有启用的弹药', 'warn');
      for (const source of sources) {
        const row = $('ammoList').querySelector(`[data-ammo-test="${source.id}"]`);
        await testAmmo(source.id, row);
      }
    });

    $('clearQueueButton').addEventListener('click', () => {
      A.state.queue = [];
      A.state.queueIndex = -1;
      A.saveQueue();
      A.renderQueue();
    });
    $('favPlayAllButton').addEventListener('click', () => {
      if (!A.state.favorites.length) return toast('收藏为空', 'warn');
      A.state.queue = [...A.state.favorites];
      A.state.queueIndex = 0;
      A.saveQueue();
      A.renderQueue();
      A.playSong(A.state.queue[0], { fromQueue: true });
    });
    $('exportFavButton').addEventListener('click', exportFavorites);
    $('importFavButton').addEventListener('click', () => $('importFavInput').click());
    $('importFavInput').addEventListener('change', () => {
      importFavorites($('importFavInput').files[0]);
      $('importFavInput').value = ''; // 允许重选同一文件再次触发
    });
    $('exportLxmcButton').addEventListener('click', exportLxmcFavorites);

    // Player bar
    $('playButton').addEventListener('click', () => {
      const audio = $('audio');
      if (!audio.src) {
        if (A.state.current) A.playSong(A.state.current, { fromQueue: true });
        return;
      }
      if (audio.paused) audio.play().catch(() => {});
      else audio.pause();
    });
    $('nextButton').addEventListener('click', () => A.nextSong(false));
    $('prevButton').addEventListener('click', () => A.prevSong());
    $('playModeButton').addEventListener('click', () => A.cyclePlayMode());
    $('lyricsButton').addEventListener('click', () => {
      A.togglePlayerDetail(A.state.current);
    });
    $('pdBackBtn').addEventListener('click', () => A.exitPlayerDetail());

    $('pbCover').addEventListener('click', () => {
      A.togglePlayerDetail(A.state.current);
    });
    $('favToggleButton').addEventListener('click', () => {
      if (!A.state.current) return toast('还没有播放歌曲', 'warn');
      A.toggleFavorite(A.state.current);
    });

    $('downloadButton').addEventListener('click', () => {
      if (!A.state.current) return toast('还没有播放歌曲', 'warn');
      const song = A.state.current;
      const quality = $('qualitySelect').value;
      const O = window.LX_OTHER_SOURCE;
      const platName = (p) => window.LX_AMMO?.PLATFORM_NAMES?.[p] || p;
      toast(`正在解析 ${quality} 直链…`, 'ok');
      const resolve = O
        ? O.resolveWithAutoSwitch(song, quality, {
            // 诚信边界：每次尝试换源都向用户展示「尝试切换到其他来源…」+ 具体平台/歌名
            onCandidate: (cand) => toast(`尝试切换到其他来源…（${platName(cand.source)} · ${cand.name} · ${cand.artist}）`, 'info'),
          })
        : window.LX_AMMO.registry.resolveWithFallback(song.source, song.id, quality, {
            id: song.id, source: song.source, name: song.name, artist: song.artist,
            songmid: song.id, strMediaMid: song.strMediaMid || song.id, hash: song.id, type: quality,
          });
      resolve.then((result) => {
        const played = result.switchedTo ? result.song : song;
        console.log('%c[LX download] 解析成功', 'color:#7fd6a0', { quality, url: result.url?.slice(0, 80), switched: result.switchedTo || null });
        const a = document.createElement('a');
        a.href = result.url;
        a.download = `${played.name} - ${played.artist}.${quality.startsWith('flac') ? 'flac' : 'mp3'}`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        if (result.switchedTo) toast(`原源不可用，已自动换源下载（${platName(result.switchedTo)}）`, 'ok');
      }).catch((error) => {
        console.warn('%c[LX download] 解析失败', 'color:#e0af68', error.details || error.message);
        // 换源全败时给出原版同款的诚实指引（toggle_source_failed 语义）
        const hint = O && O.settings.autoSwitchSource ? '；可手动到搜索页指定其他来源下载' : '';
        toast(`下载解析失败：${error.message || error}${hint}`, 'err');
      });
    });

    $('qualitySelect').addEventListener('change', () => {
      const q = $('qualitySelect').value;
      A.state.lastQuality = q;
      console.log(`%c[LX play] 音质切换 → ${q}（下一首生效，或点封面旁重播）`, 'color:#c792ea');
    });

    const audio = $('audio');
    audio.addEventListener('timeupdate', () => {
      A.updateProgress();
      A.prefetchNextUrl(); // 最后 25 秒预取下一首，避免锁屏时 ended→play 的空窗
    });
    audio.addEventListener('loadedmetadata', A.updateProgress);
    audio.addEventListener('play', A.syncPlayButton);
    audio.addEventListener('pause', A.syncPlayButton);
    audio.addEventListener('ended', () => A.nextSong(true));
    audio.addEventListener('error', () => {
      console.warn(`%c[LX play] audio 元素加载失败`, 'color:#ff5d73;font-weight:bold', { src: A.state.currentUrl.slice(0, 120), readyState: audio.readyState, networkState: audio.networkState, errorCode: audio.error?.code, errorMessage: audio.error?.message });
      toast('音频加载失败，尝试下一首', 'err');
      if (A.state.queue.length > 1) A.nextSong(true);
    });
    $('pdSeek').addEventListener('input', () => {
      const dur = Number.isFinite(audio.duration) ? audio.duration : 0;
      if (dur) audio.currentTime = (Number($('pdSeek').value) / 100) * dur;
    });
    $('seekBar').addEventListener('input', () => {
      const audio = $('audio');
      const dur = Number.isFinite(audio.duration) ? audio.duration : 0;
      if (dur) audio.currentTime = (Number($('seekBar').value) / 100) * dur;
    });
    $('volumeBar').addEventListener('input', () => {
      A.state.volume = Number($('volumeBar').value);
      $('audio').volume = A.state.volume;
      A.saveSettings();
    });

    // Media session buttons (lock screen / OS media controls)
    if ('mediaSession' in navigator) {
      try {
        navigator.mediaSession.setActionHandler('play', () => $('audio').play());
        navigator.mediaSession.setActionHandler('pause', () => $('audio').pause());
        navigator.mediaSession.setActionHandler('previoustrack', () => A.prevSong());
        navigator.mediaSession.setActionHandler('nexttrack', () => A.nextSong(false));
      } catch {
        /* not supported */
      }
    }

    // Keyboard shortcuts
    document.addEventListener('keydown', (event) => {
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (event.code === 'Space') {
        event.preventDefault();
        $('playButton').click();
      } else if (event.key === 'ArrowRight' && event.shiftKey) {
        A.nextSong(false);
      } else if (event.key === 'ArrowLeft' && event.shiftKey) {
        A.prevSong();
      }
    });
  }

  /* ---------------- init ---------------- */

  async function init() {
    wireEvents();

    // Restore persisted state
    const queueStore = A.readStore(A.KEYS.queue, null);
    if (queueStore?.items?.length) {
      A.state.queue = queueStore.items.map(A.normalizeSong).filter(Boolean);
      A.state.queueIndex = queueStore.index >= 0 ? Math.min(queueStore.index, A.state.queue.length - 1) : 0;
    }
    A.state.favorites = (A.readStore(A.KEYS.favorites, []) || []).map(A.normalizeSong).filter(Boolean);
    A.state.savedPlaylists = A.readStore(A.KEYS.playlists, []) || [];
    const settings = A.readStore(A.KEYS.settings, {}) || {};
    if (settings.mode) A.setPlayMode(settings.mode);
    if (typeof settings.volume === 'number') {
      A.state.volume = settings.volume;
      $('volumeBar').value = String(settings.volume);
      $('audio').volume = settings.volume;
    }
    if (settings.lastQuality) A.state.lastQuality = settings.lastQuality;

    A.renderQueueBadge();
    A.renderFavBadge();
    A.renderQueue();
    A.renderFavorites();
    renderSavedPlaylists();
    A.syncPlayButton();
    A.switchView('search');

    // First visit with zero ammo: load the demo gateway automatically so the
    // shell plays out of the box (removable in 源管理; removal is remembered).
    window.LX_AMMO.ensureDefaultAmmo().then(() => {
      renderAmmoList();
      A.renderAmmoBadge();
    });

    // v1 ammo key migration (old single-page shell stored manifests here)
    try {
      const legacy = JSON.parse(localStorage.getItem('lx-web-shell-ammo-v1') || '[]');
      if (Array.isArray(legacy) && legacy.length && !window.LX_AMMO.registry.sources.length) {
        for (const manifest of legacy) {
          try {
            await window.LX_AMMO.registry.loadManifest(manifest.manifestUrl || manifest.baseUrl);
          } catch (error) {
            console.warn('[迁移] v1 弹药装载失败', error);
          }
        }
        renderAmmoList();
        toast(`已迁移 ${legacy.length} 个旧版弹药`, 'ok');
      }
    } catch {
      /* no legacy data */
    }

    renderAmmoList();

    /* 自动换源：注入跨平台搜索器/平台表/归一化器，绑定「源管理」里的开关 */
    if (window.LX_OTHER_SOURCE) {
      window.LX_OTHER_SOURCE.init({
        searcher: searchPlatform,
        platforms: PLATFORM_ORDER,
        normalize: A.normalizeSong,
      });
      const sw = $('autoSwitchSource');
      if (sw) {
        sw.checked = window.LX_OTHER_SOURCE.settings.autoSwitchSource;
        sw.addEventListener('change', () => {
          window.LX_OTHER_SOURCE.settings.autoSwitchSource = sw.checked;
          toast(sw.checked ? '自动换源已开启：当前源不可用时会尝试切换到其他来源' : '自动换源已关闭', 'ok');
        });
      }
    }

    /* 大屏歌词开关：大字号顶部滚动，记住到 settings */
    if (window.LX_LYRICS && typeof window.LX_LYRICS.setBigtop === 'function') {
      const s0 = A.readStore(A.KEYS.settings, {}) || {};
      A.state.bigLyricMode = s0.bigLyricMode === true;
      const blm = $('bigLyricMode');
      if (blm) {
        blm.checked = A.state.bigLyricMode;
        blm.addEventListener('change', () => {
          A.state.bigLyricMode = blm.checked;
          A.saveSettings();
          window.LX_LYRICS.setBigtop(blm.checked);
          toast(blm.checked ? '大屏歌词已开启：顶部大字号滚动' : '大屏歌词已关闭', 'ok');
        });
      }
      window.LX_LYRICS.setBigtop(A.state.bigLyricMode);
    }

    console.groupCollapsed('[LX Web Shell] 初始化');
    console.log('弹药:', window.LX_AMMO.registry.sources.map((s) => ({ id: s.id, name: s.name, kind: s.kind })));
    console.log('队列:', A.state.queue.length, '收藏:', A.state.favorites.length);
    console.groupEnd();

    /* hash 深链 / PWA 快捷方式：#search / #playlists / … 直接切到对应视图 */
    const VIEW_IDS = new Set(Array.from(document.querySelectorAll('.view')).map((el) => el.dataset.view));
    const applyHash = () => {
      const v = (location.hash || '').replace(/^#/, '');
      if (VIEW_IDS.has(v)) A.switchView(v);
    };
    window.addEventListener('hashchange', applyHash);
    applyHash();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
