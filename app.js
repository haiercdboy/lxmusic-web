/*
 * LX Music Web Shell — application core.
 *
 * Owns: state, persistence, playback, queue, favorites.
 * Views/search/playlist/source-management UI live in views.js.
 */
(() => {
  'use strict';

  const PLATFORM_NAMES = {
    wy: '网易云',
    tx: 'QQ',
    kg: '酷狗',
    kw: '酷我',
    mg: '咪咕',
    bd: '百度',
  };
  const QUALITY_ORDER = ['128k', '192k', '320k', 'flac', 'flac24bit'];
  const QUALITY_LABELS = { '128k': '128k', '192k': '192k', '320k': '320k', flac: 'FLAC', flac24bit: 'Hires' };
  const PLAY_MODES = [
    { id: 'list', iconPath: '<path d="M7 7h10v3l4-4-4-4v3H5v6h2V7zm14 8v-4h-2v4h-4v2h4v4h2v-4h4v-2h-4z"/>', label: '列表循环' },
    { id: 'single', iconPath: '<path d="M7 7h10v3l4-4-4-4v3H5v6h2V7zm14 8v-4h-2v4h-4v2h4v4h2v-4h4v-2h-4zM9 14v2h2v-2H9z"/>', label: '单曲循环' },
    { id: 'shuffle', iconPath: '<path d="M10.59 9.17L5.41 4 4 5.41l5.17 5.17 1.42-1.41zM14.5 4l2.04 2.04L4 18.59 5.41 20 17.96 7.46 20 9.5V4h-5.5zm.33 9.41l-1.41 1.41 3.13 3.13L14.5 20H20v-5.5l-2.04 2.04-3.13-3.13z"/>', label: '随机播放' },
  ];

  const KEYS = {
    queue: 'lx-web-shell-queue-v2',
    favorites: 'lx-web-shell-favorites-v2',
    playlists: 'lx-web-shell-playlists-v2',
    settings: 'lx-web-shell-settings-v2',
  };

  const $ = (id) => document.getElementById(id);
  const esc = (v) => (window.LX_AMMO ? window.LX_AMMO.esc(v) : String(v ?? ''));

  /* ---------------- debug log ---------------- */

  // 环形缓冲，保存最近 300 条调试事件；window.LX_DEBUG.dump() 可导出全部。
  const dbgBuffer = [];
  const DBG_ENABLED = true;

  function dbg(tag, message, data) {
    const entry = {
      t: new Date().toISOString().slice(11, 23),
      tag,
      message,
      data: data === undefined ? null : data,
    };
    dbgBuffer.push(entry);
    if (dbgBuffer.length > 300) dbgBuffer.shift();
    if (!DBG_ENABLED) return;
    const style = {
      play: 'color:#7aa2ff;font-weight:bold',
      search: 'color:#7fd6a0;font-weight:bold',
      lyric: 'color:#e0af68;font-weight:bold',
      source: 'color:#c792ea;font-weight:bold',
      net: 'color:#89ddff',
      err: 'color:#ff5d73;font-weight:bold',
      cache: 'color:#9aa0b0',
    }[tag] || 'color:#a0a8b8';
    if (data !== undefined) {
      console.log(`%c[LX ${tag}] ${message}`, style, data);
    } else {
      console.log(`%c[LX ${tag}] ${message}`, style);
    }
  }

  window.LX_DEBUG = {
    dump: () => dbgBuffer.slice(),
    print: () => console.table(dbgBuffer.slice(-80)),
    clear: () => { dbgBuffer.length = 0; console.log('[LX debug] 已清空'); },
    state: () => state,
    get buffer() { return dbgBuffer.length; },
  };

  const state = {
    view: 'search',
    queue: [],
    queueIndex: -1,
    favorites: [],
    savedPlaylists: [],
    results: [],
    page: 1,
    keyword: '',
    platform: '',
    playMode: 'list',
    volume: 1,
    lastQuality: '320k',
    current: null,
    currentUrl: '',
    busy: false,
  };

  /* ---------------- storage ---------------- */

  function readStore(key, fallback) {
    try {
      const value = JSON.parse(localStorage.getItem(key) || 'null');
      return value === null ? fallback : value;
    } catch {
      return fallback;
    }
  }

  function writeStore(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (error) {
      console.warn('[存储] 写入失败', error);
    }
  }

  const saveQueue = () => {
    writeStore(KEYS.queue, { items: state.queue, index: state.queueIndex, mode: state.playMode });
    renderQueueBadge();
  };
  const saveFavorites = () => {
    writeStore(KEYS.favorites, state.favorites);
    renderFavBadge();
  };
  const savePlaylists = () => writeStore(KEYS.playlists, state.savedPlaylists);
  // Merge with stored settings so early saveSettings() calls (before bigLyricMode is
  // read back into state) can't clobber fields they don't manage — only override a
  // field when we actually have a value for it.
  const saveSettings = () => {
    const base = { ...(readStore(KEYS.settings, {}) || {}) };
    if (typeof state.bigLyricMode === 'boolean') base.bigLyricMode = state.bigLyricMode;
    writeStore(KEYS.settings, {
      ...base,
      volume: state.volume,
      mode: state.playMode,
      lastQuality: state.lastQuality,
    });
  };

  /* ---------------- helpers ---------------- */

  function formatDuration(seconds) {
    const n = Number(seconds);
    if (!Number.isFinite(n) || n < 0) return '';
    const t = Math.round(n);
    const h = Math.floor(t / 3600);
    const m = Math.floor((t % 3600) / 60);
    const s = t % 60;
    return h
      ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
      : `${m}:${String(s).padStart(2, '0')}`;
  }

  function showNotice(id, message, kind = 'info') {
    const el = $(id);
    if (!el) return;
    el.textContent = message || '';
    el.className = message ? `notice ${kind}` : 'notice hidden';
  }

  function hideNotice(id) {
    const el = $(id);
    if (!el) return;
    el.textContent = '';
    el.className = 'notice hidden';
  }

  function toast(message, kind = '') {
    const box = $('toastBox');
    if (!box) return;
    const el = document.createElement('div');
    el.className = `toast ${kind}`;
    el.textContent = message;
    box.appendChild(el);
    setTimeout(() => el.remove(), 4200);
  }

  function songKey(song) {
    return `${song?.source || ''}|${song?.id || ''}`;
  }

  function normalizeSong(raw) {
    if (!raw) return null;
    const source = raw.source || raw.platform || '';

    // id-shape helpers — hoisted here so the tx id switch below can use isMid.
    const isMid = (v) => typeof v === 'string' && /^[0-9A-Za-z]{12,15}$/.test(v);
    const isHexHash = (v) => typeof v === 'string' && /^[0-9A-F]{32}$/i.test(v);

    // Per-source id: upstreams put the id in non-standard fields (kw MUSICRID, kg Audioid, tx songmid).
    // tx: prefer the 00xxxxxx songmid (raw.mid → strMediaMid → id if it already looks like a mid).
    // A bare numeric songid is unresolvable by the QQ gateway (lookup endpoints are dead), so it
    // is only a LAST resort — with the xunhuisi empty-title guard, a numeric id 502s instead of
    // silently serving a wrong song.
    let id;
    switch (source) {
      case 'tx': id = raw.mid || raw.strMediaMid || (isMid(raw.id) ? raw.id : null) || raw.id || ''; break;
      case 'kw': id = raw.MUSICRID ?? raw.musicid ?? raw.id ?? ''; break;
      case 'kg': id = raw.Audioid ?? raw.audio_id ?? raw.ID ?? raw.songid ?? raw.id ?? ''; break;
      case 'mg': id = raw.songId ?? raw.contentId ?? raw.id ?? ''; break;
      default:   id = raw.id ?? raw.songId ?? raw.musicid ?? raw.mid ?? ''; break;
    }
    id = String(id ?? '');
    if (!source || !id) return null;

    const arrNames = (a) => (Array.isArray(a) ? a.map((x) => x && x.name).filter(Boolean).join(' / ') : '');

    // name
    let name;
    if (source === 'kw') name = raw.NAME || raw.name || raw.songname || '';
    else if (source === 'kg') name = raw.SongName || raw.songname || raw.name || '';
    else if (source === 'mg') name = raw.songName || raw.name || raw.title || '';
    else name = raw.name || raw.title || raw.songname || '';

    // artist — QQ/wy/mg use arrays, kw/kg uppercase; already-normalised items carry .artist.
    let artist;
    if (source === 'wy') artist = arrNames(raw.ar || raw.artists) || raw.artist || '';
    else if (source === 'tx') artist = arrNames(raw.singer) || (typeof raw.singer === 'string' ? raw.singer : '') || raw.artist || '';
    else if (source === 'kw') artist = raw.FARTIST || raw.ARTIST || raw.artist || '';
    else if (source === 'kg') artist = raw.SingerName || raw.singername || raw.artist || '';
    else if (source === 'mg') artist = arrNames(raw.singerList) || raw.artist || '';
    else artist = raw.artist || arrNames(raw.singer) || (typeof raw.singer === 'string' ? raw.singer : '') || raw.singerName || '';
    if (artist && typeof artist === 'object') artist = arrNames(artist) || artist.name || '';

    // album
    let album;
    if (source === 'wy') album = (raw.al && raw.al.name) || raw.album || '';
    else if (source === 'tx') album = (typeof raw.album === 'object' ? raw.album.name : raw.album) || raw.album_name || '';
    else if (source === 'kw') album = raw.ALBUM || raw.FALBUM || raw.album || '';
    else if (source === 'kg') album = raw.AlbumName || raw.album_name || raw.album || '';
    else album = raw.album || raw.albumName || '';

    // duration (seconds); some sources return ms → normalise.
    let dur = Number(raw.interval ?? raw.DURATION ?? raw.HQDuration ?? raw.duration ?? 0) || 0;
    if (dur > 10000) dur = Math.round(dur / 1000);
    const duration = Math.round(dur);

    // picture — relative paths become absolute; http → https (broken URLs fall back to 🎵 in the row).
    let picture = '';
    if (source === 'wy') picture = (raw.al && raw.al.picUrl) || raw.picUrl || raw.picture || '';
    else if (source === 'kw') {
      picture = raw.web_albumpic_short || raw.MVPIC || raw.PIC || raw.picture || '';
      if (picture && !/^https?:/i.test(picture)) picture = 'http://n.mstatic.cn/album/' + picture;
    }
    else if (source === 'kg') {
      picture = raw.Image || raw.AlbumImage || (raw.trans_param && raw.trans_param.union_cover) || raw.picture || '';
      picture = String(picture).replace('{size}', '300');
    }
    else if (source === 'mg') {
      const rel = ['img3', 'img2', 'img1'].map((k) => raw[k]).find(Boolean);
      picture = rel ? (/^https?:/i.test(rel) ? rel : 'http://d.musicapp.migu.cn' + rel) : (raw.picture || '');
    }
    else picture = raw.picture || raw.picUrl || raw.cover || '';
    picture = String(picture || '').replace(/^http:\/\//i, 'https://');

    // platform-specific extras used by audio resolution / lyric lookup
    // The edge gateway returns already-unified items where the key identifier lives in `id`
    // (tx: the media mid, kg: the 32-hex FileHash) — recover strMediaMid / hash from it.
    // (isMid / isHexHash are hoisted to the top of normalizeSong, above the id switch.)
    const strMediaMid = source === 'tx' ? (raw.strMediaMid || raw.mid || (isMid(raw.id) ? raw.id : '')) : (raw.strMediaMid || '');
    const hash = source === 'kg'
      ? (raw.HQFileHash || raw.SQFileHash || raw.FileHash || raw.hash || (isHexHash(raw.id) ? raw.id : ''))
      : (raw.hash || '');
    const contentId = source === 'mg' ? (raw.contentId || id) : (raw.contentId || '');

    // kugou search wraps highlight in <1>…</1>; strip residual markup from display fields.
    const clean = (v) => String(v == null ? '' : v).replace(/<[^>]*>/g, '');
    name = clean(name); artist = clean(artist); album = clean(album);

    return {
      id,
      source,
      name: name || '未知歌曲',
      artist: artist || '未知歌手',
      album: album || '',
      duration,
      picture,
      strMediaMid,
      songId: raw.songId ?? null,
      hash,
      albumId: raw.albumId || raw.AlbumID || raw.album_id || '',
      contentId,
      lrcUrl: raw.lrcUrl || '',
      mrcUrl: raw.mrcUrl || '',
      qualities: Array.isArray(raw.qualities) ? raw.qualities : [],
    };
  }

  /* ---------------- playback ---------------- */

  function pickQuality(song) {
    const available = song?.qualities || [];
    const preferred = QUALITY_ORDER.filter((q) => available.includes(q));
    if (preferred.length) return preferred[preferred.length - 1];
    return state.lastQuality || '320k';
  }

  /* 静音保活：iOS 锁屏后如果音频元素出现空窗（ended → 解析 URL → play 之间有 1~3 秒），
     系统会挂起页面音频会话，解锁才恢复 → 表现为"下一首无声"。
     思路：用 Web Audio 造一条持续、无声、但**带音轨**的 MediaStream 挂在一个 <audio> 上循环播，
     占住音频会话。（canvas.captureStream() 只有视频轨，起不到这个作用。）
     静音靠 gain=0，不是 muting 元素——muted 的音频元素在 iOS 上不维持音频会话。 */
  let silentKeepalive = null;

  function startSilentKeepalive() {
    if (silentKeepalive) {
      // 回到前台/再次播放时确保它还在跑
      silentKeepalive.ctx.resume().catch(() => {});
      silentKeepalive.el.play().catch(() => {});
      return;
    }
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      const ctx = new AC();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      gain.gain.value = 0; // 完全无声，但音轨是活的
      const dest = ctx.createMediaStreamDestination();
      osc.connect(gain);
      gain.connect(dest);
      osc.start();
      const el = document.createElement('audio');
      el.srcObject = dest.stream;
      el.setAttribute('aria-hidden', 'true');
      document.body.appendChild(el);
      ctx.resume().catch(() => {});
      el.play().catch(() => {});
      silentKeepalive = { ctx, osc, el };
      console.info('[Audio] 静音保活流已启动');
    } catch (e) {
      console.warn('[Audio] 静音保活流启动失败：', e.message);
    }
  }

  // 回到前台时把保活流重新拉起来（iOS 后台会 suspend AudioContext）
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && silentKeepalive) startSilentKeepalive();
  });

  async function playSong(song, options = {}) {
    if (!song) return;
    const t0 = performance.now();
    // 必须在用户手势链内启动（playSong 由点击触发），否则 iOS 不允许 AudioContext 起播
    startSilentKeepalive();
    dbg('play', `▶ 开始播放: ${song.name} · ${PLATFORM_NAMES[song.source] || song.source} (${song.source})`, { id: song.id, quality: state.lastQuality });

    // Immediately reset playback state so the UI reflects the new song right away;
    // the resolver is async — we do NOT want the old track continuing to play while
    // we wait for a URL. Pause+reset now, update after resolve succeeds.
    const audio = $('audio');
    try { audio.pause(); } catch {}
    audio.removeAttribute('src');
    audio.load();
    state.currentUrl = '';
    state.current = song;
    state.lastQuality = pickQuality(song);
    updatePlayerBar(song);
    showNotice('searchNotice', `正在解析：${song.name} · ${PLATFORM_NAMES[song.source] || song.source} · ${state.lastQuality}`, 'info');
    setPlayerResolving(true);
    if (!options.fromQueue) toast(`⏳ 正在解析 ${song.name} · ${PLATFORM_NAMES[song.source] || song.source} 音频…`, 'info');

    const registry = window.LX_AMMO?.registry;
    if (!registry) { setPlayerResolving(false); toast('Ammo 未初始化，无法解析音频', 'err'); return; }
    const O = window.LX_OTHER_SOURCE;
    const platName = (p) => window.LX_AMMO?.PLATFORM_NAMES?.[p] || p;
    const musicInfoFor = (s) => ({
      id: s.id,
      source: s.source,
      name: s.name,
      artist: s.artist,
      album: s.album,
      songmid: s.id,
      strMediaMid: s.strMediaMid || s.id,
      musicid: s.id,
      hash: s.id,
      copyrightId: s.id,
      type: state.lastQuality,
    });
    try {
      const result = O
        ? await O.resolveWithAutoSwitch(song, state.lastQuality, {
            musicInfoFor,
            // 诚信边界：每次换源尝试都明确告知用户正在做什么（原版 toggle_source_try 语义）
            onCandidate: (cand) => showNotice(
              'searchNotice',
              `尝试切换到其他来源…（${platName(cand.source)} · ${cand.name} · ${cand.artist}）`,
              'info',
            ),
          })
        : await registry.resolveWithFallback(song.source, song.id, state.lastQuality, musicInfoFor(song));
      const played = result.switchedTo ? result.song : song;
      dbg('play', `✅ 解析成功 via ${result.source}${result.switchedTo ? `（自动换源 ${result.switchedFrom}→${result.switchedTo}）` : ''}`, { url: result.url?.slice(0, 100), ms: Math.round(performance.now() - t0) });
      state.currentUrl = result.url;
      audio.src = result.url;
      audio.volume = state.volume;
      audio.play().catch((error) => {
        dbg('play', '⚠️ 自动播放被浏览器拦截，等待用户手动播放', { error: String(error) });
        toast('浏览器阻止了自动播放，点击 ▶ 手动播放', 'warn');
      });
      $('httpWarning').classList.toggle('hidden', !result.url.startsWith('http://'));
      $('qualityBadge').textContent = QUALITY_LABELS[state.lastQuality] || state.lastQuality;
      $('qualityBadge').classList.remove('hidden');
      showNotice(
        'searchNotice',
        result.switchedTo
          ? `✅ ${played.name} · 原源不可用，已自动换源至 ${platName(result.switchedTo)}`
          : `✅ ${song.name} · 来自 ${result.source}`,
        'success',
      );
      setPlayerResolving(false);
      if (result.switchedTo) {
        // UI 诚实：实际在播的是换源后的曲目，播放条同步显示
        state.current = played;
        updatePlayerBar(played);
      }
      if (window.LX_LYRICS) {
        // Load lyrics in the background; the panel only opens on user request.
        window.LX_LYRICS.load(played.source, played.id, `${played.name} · ${played.artist}`, false, played).catch(() => {});
      }
      updateMediaSession(played);
      if (options.queue && !options.fromQueue) {
        state.queue = options.queue;
        state.queueIndex = state.queue.findIndex((item) => songKey(item) === songKey(song));
        saveQueue();
        renderQueue();
      }
    } catch (error) {
      dbg('play', `❌ 解析失败`, { error: error.message, details: error.details });
      console.error('[播放] 解析失败', error);
      // 换源全败时给出与原版 toggle_source_failed 同款的诚实指引
      const hint = O && O.settings.autoSwitchSource ? '；可手动到搜索页指定其他来源播放' : '';
      showNotice('searchNotice', `解析失败：${error.message || error}${hint}`, 'error');
      toast('解析失败，已尝试所有途径', 'err');
      setPlayerResolving(false);
    }
  }

  /** Resolve a song's audio URL via Ammo and add it to the queue. */
  async function resolveAndPush(song) {
    const registry = window.LX_AMMO?.registry;
    if (!registry) throw new Error('Ammo 未初始化');
    const result = await registry.resolveWithFallback(
      song.source, song.id, state.lastQuality,
      { id: song.id, source: song.source, name: song.name, artist: song.artist },
    );
    const normalized = normalizeSong({ ...song, url: result.url });
    if (!normalized) throw new Error('歌曲格式无效');
    // Append to end of queue
    state.queue.push(normalized);
    saveQueue();
    renderQueue();
    return normalized;
  }

  // 播放条"解析中"视觉：封面上加旋转环，resolve 完成即消失。不破坏既有 UI。
  function setPlayerResolving(on) {
    const c = $('pbCover');
    if (c) c.classList.toggle('resolving', !!on);
    const badge = $('pbResolvingBadge');
    if (badge) { badge.classList.toggle('hidden', !on); if (on) badge.textContent = '解析中…'; }
  }

  function updatePlayerBar(song) {
    $('pbTitle').textContent = song.name;
    $('pbArtist').textContent = song.artist + (song.album ? ` · ${song.album}` : '');
    const cover = $('pbCover');
    cover.innerHTML = song.picture ? `<img src="${esc(song.picture)}" alt="" onerror="this.parentNode.textContent='🎵'">` : '🎵';
    // 播放大窗同步
    const pdT = $('pdTitle'); const pdA = $('pdArtist'); const pdC = $('pdCover');
    if (pdT) {
      pdT.textContent = song.name;
      pdA.textContent = song.artist + (song.album ? ` · ${song.album}` : '');
      pdC.innerHTML = song.picture ? `<img src="${esc(song.picture)}" alt="" onerror="this.parentNode.textContent='🎵'">` : '🎵';
    }
    const faved = state.favorites.some((f) => songKey(f) === songKey(song));
    const btn = $('favToggleButton');
    if (btn) {
      btn.textContent = faved ? '★' : '☆';
      btn.classList.toggle('active', faved);
    }
  }

  function updateMediaSession(song) {
    if (!('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: song.name,
        artist: song.artist,
        album: song.album || '',
        artwork: song.picture ? [{ src: song.picture, sizes: '256x256' }] : [],
      });
    } catch {
      /* best effort */
    }
  }

  /** 按播放模式算出下一首的下标；auto=false 且到队尾时返回 -1（手动下一首不回绕）。 */
  function nextIndexFor(auto) {
    if (!state.queue.length) return -1;
    if (state.playMode === 'single' && auto) return state.queueIndex;
    if (state.playMode === 'shuffle') {
      if (state.queue.length === 1) return 0;
      let candidate = state.queueIndex;
      while (candidate === state.queueIndex) candidate = Math.floor(Math.random() * state.queue.length);
      return candidate;
    }
    let next = state.queueIndex + 1;
    if (next >= state.queue.length) {
      if (!auto) return -1;
      next = 0;
    }
    return next;
  }

  /* 锁屏后 autoplay 的关键：ended 时再解析 URL 要 1~3 秒，这期间 iOS 会把页面的
     音频会话挂起，等解锁才恢复 → 表现为"下一首无声"。所以在当前曲快结束时提前
     解析好下一首，ended 时同步换 src + play()，不留网络空窗。 */
  let nextPrefetch = null;

  async function prefetchNextUrl() {
    const audio = $('audio');
    if (!audio || !Number.isFinite(audio.duration) || audio.duration <= 0) return;
    const remain = audio.duration - audio.currentTime;
    // 只在最后 25 秒预取；太早取会因播放模式/队列变化而失效
    if (remain > 25 || remain <= 0) return;
    const idx = nextIndexFor(true);
    if (idx < 0 || !state.queue[idx]) return;
    const song = state.queue[idx];
    const key = songKey(song);
    if (nextPrefetch && nextPrefetch.key === key) return;
    nextPrefetch = { key, index: idx, url: null };
    try {
      const registry = window.LX_AMMO?.registry;
      if (!registry) throw new Error('Ammo 未初始化');
      const O = window.LX_OTHER_SOURCE;
      const result = O
        ? await O.resolveWithAutoSwitch(song, state.lastQuality, {})
        : await registry.resolveWithFallback(
            song.source, song.id, state.lastQuality,
            { id: song.id, source: song.source, name: song.name, artist: song.artist, type: state.lastQuality },
          );
      if (nextPrefetch && nextPrefetch.key === key) nextPrefetch.url = result.url;
    } catch {
      // 预取失败就算了，ended 时仍走原来的异步解析路径
      if (nextPrefetch && nextPrefetch.key === key) nextPrefetch = null;
    }
  }

  function nextSong(auto = false) {
    if (!state.queue.length) return;
    const next = nextIndexFor(auto);
    if (next < 0 || next >= state.queue.length) return;
    state.queueIndex = next;
    saveQueue();

    const song = state.queue[next];
    const key = songKey(song);
    // 命中预取 → 同步换源，避免锁屏时异步空窗导致无声
    if (auto && nextPrefetch && nextPrefetch.key === key && nextPrefetch.url) {
      const url = nextPrefetch.url;
      nextPrefetch = null;
      const audio = $('audio');
      state.current = song;
      state.currentUrl = url;
      audio.src = url;
      audio.volume = state.volume;
      const p = audio.play();
      if (p && typeof p.catch === 'function') {
        p.catch(() => toast('浏览器阻止了自动播放，点击 ▶ 手动播放', 'warn'));
      }
      updatePlayerBar(song);
      updateMediaSession(song);
      if (window.LX_LYRICS) {
        window.LX_LYRICS.load(song.source, song.id, `${song.name} · ${song.artist}`, false, song).catch(() => {});
      }
      renderQueue();
      return;
    }
    nextPrefetch = null;
    playSong(song, { fromQueue: true });
    renderQueue();
  }

  function prevSong() {
    if (!state.queue.length) return;
    let prev;
    if (state.playMode === 'shuffle') {
      prev = Math.floor(Math.random() * state.queue.length);
    } else {
      prev = state.queueIndex - 1;
      if (prev < 0) prev = state.queue.length - 1;
    }
    state.queueIndex = prev;
    saveQueue();
    playSong(state.queue[prev], { fromQueue: true });
    renderQueue();
  }

  /* ---------------- favorites ---------------- */

  function toggleFavorite(song) {
    const key = songKey(song);
    const index = state.favorites.findIndex((item) => songKey(item) === key);
    if (index >= 0) {
      state.favorites.splice(index, 1);
      toast('已取消收藏');
    } else {
      state.favorites.unshift(song);
      toast('已收藏', 'ok');
    }
    saveFavorites();
    renderFavorites();
    if (state.current) updatePlayerBar(state.current);
  }

  /* ---------------- rendering ---------------- */

  function renderResults(containerId, items, options = {}) {
    const box = $(containerId);
    if (!box) return;
    if (!items.length) {
      box.innerHTML = `<div class="empty">${options.emptyText || '没有找到结果。'}</div>`;
      return;
    }
    box.innerHTML = items.map((item, index) => {
      const song = normalizeSong(item) || {};
      const key = songKey(song);
      const isPlaying = state.current && songKey(state.current) === key;
      const faved = state.favorites.some((f) => songKey(f) === key);
      const cover = song.picture
        ? `<img src="${esc(song.picture)}" alt="" loading="lazy" onerror="this.parentNode.textContent='🎵'">`
        : (song.source === 'kg' || song.source === 'mg')
          ? `<img class="cover-lazy" data-lazycover="${index}" alt="" style="width:100%;height:100%;object-fit:cover;opacity:.35">`
          : '🎵';
      return `
        <article class="result-row ${isPlaying ? 'playing' : ''}">
          <div class="result-cover">${cover}</div>
          <div class="result-copy">
            <strong>${esc(song.name || '未知歌曲')}</strong>
            <span>${esc(song.artist || '未知歌手')}${song.album ? ` · ${esc(song.album)}` : ''}</span>
            <small>${esc(PLATFORM_NAMES[song.source] || song.source)}${song.duration ? ` · ${formatDuration(song.duration)}` : ''}</small>
          </div>
          <div class="result-actions">
            <button type="button" class="mini-button ${faved ? 'fav-on' : ''}" data-fav-index="${index}">${faved ? '★' : '☆'}</button>
            ${options.showPushButton ? `<button type="button" class="push-button" data-push-index="${index}" title="推送至队列">➕</button>` : ''}
            <button type="button" class="use-button" data-play-index="${index}">${isPlaying ? '播放中' : '播放'}</button>
          </div>
        </article>`;
    }).join('');

    // Lazy per-song covers for platforms whose response omits the image (kugou/migu):
    // fetch through the edge proxy (original lx-music-desktop approach) and fill the row.
    if (window.LX_COVER) {
      box.querySelectorAll('[data-lazycover]').forEach((img) => {
        const s = normalizeSong(items[Number(img.dataset.lazycover)]);
        if (!s) { img.remove(); img.parentElement.textContent = '🎵'; return; }
        window.LX_COVER.resolve(s.source, s).then((url) => {
          if (!img.isConnected) return;
          if (url) { img.src = url; img.style.opacity = '1'; }
          else { img.remove(); img.parentElement.textContent = '🎵'; }
        }).catch(() => {
          if (!img.isConnected) return;
          img.remove(); img.parentElement.textContent = '🎵';
        });
      });
    }

    box.querySelectorAll('[data-play-index]').forEach((button) => {
      button.addEventListener('click', () => {
        const song = normalizeSong(items[Number(button.dataset.playIndex)]);
        if (!song) return;
        // 播放并纳入既有队列（不整队替换）：否则排行榜/搜索结果点"播放"会清掉已加载的队列，
        // 让"正在播放/选中"那行卡住。已存在→定位到它；否则插到当前播放位置（空队列放队首）。
        const key = songKey(song);
        let idx = state.queue.findIndex((s) => songKey(s) === key);
        if (idx === -1) {
          const at = state.queue.length ? state.queueIndex : 0;
          state.queue.splice(at, 0, song);
          idx = at;
        }
        state.queueIndex = idx;
        saveQueue();
        renderQueue();
        playSong(song, { fromQueue: true });
      });
    });
    // Push-to-queue handler (used by playlist view only; options.showPushButton must be true)
    if (options.showPushButton) {
      box.querySelectorAll('[data-push-index]').forEach((button) => {
        button.addEventListener('click', async () => {
          const idx = Number(button.dataset.pushIndex);
          const song = normalizeSong(items[idx]);
          if (!song) return;
          button.disabled = true;
          button.textContent = '⏳';
          try {
            await resolveAndPush(song);
            toast(`已推送：${song.name}`, 'ok');
          } catch (err) {
            console.error('[推送] 失败', err);
            toast(`推送失败：${err.message}`, 'error');
          } finally {
            button.disabled = false;
            button.textContent = '➕';
          }
        });
      });
    }
    box.querySelectorAll('[data-fav-index]').forEach((button) => {
      button.addEventListener('click', () => {
        const song = normalizeSong(items[Number(button.dataset.favIndex)]);
        if (song) toggleFavorite(song);
      });
    });
  }

  function renderQueueBadge() {
    const badge = $('queueBadge');
    if (!badge) return;
    badge.textContent = String(state.queue.length);
    badge.classList.toggle('hidden', state.queue.length === 0);
  }

  function renderFavBadge() {
    const badge = $('favBadge');
    if (!badge) return;
    badge.textContent = String(state.favorites.length);
    badge.classList.toggle('hidden', state.favorites.length === 0);
  }

  function renderAmmoBadge() {
    const badge = $('ammoBadge');
    if (!badge) return;
    const count = window.LX_AMMO ? window.LX_AMMO.registry.active().length : 0;
    badge.textContent = String(count);
    badge.classList.toggle('hidden', count === 0);
  }

  function renderQueue() {
    const box = $('queueResults');
    if (!box) return;
    $('queueSummary').textContent = state.queue.length
      ? `共 ${state.queue.length} 首 · 当前第 ${state.queueIndex + 1} 首`
      : '队列为空。';
    if (!state.queue.length) {
      box.innerHTML = '<div class="empty">队列为空。搜索或打开歌单后点击“播放”即可加入队列。</div>';
      return;
    }
    box.innerHTML = state.queue.map((song, index) => `
      <article class="result-row ${index === state.queueIndex ? 'playing' : ''}">
        <div class="result-cover">${song.picture ? `<img src="${esc(song.picture)}" alt="" loading="lazy">` : '🎵'}</div>
        <div class="result-copy">
          <strong>${index + 1}. ${esc(song.name)}</strong>
          <span>${esc(song.artist)}${song.album ? ` · ${esc(song.album)}` : ''}</span>
          <small>${esc(PLATFORM_NAMES[song.source] || song.source)}${song.duration ? ` · ${formatDuration(song.duration)}` : ''}</small>
        </div>
        <div class="result-actions">
          <button type="button" class="mini-button" data-queue-remove="${index}">移除</button>
          <button type="button" class="use-button" data-queue-play="${index}">播放</button>
        </div>
      </article>`).join('');

    box.querySelectorAll('[data-queue-play]').forEach((button) => {
      button.addEventListener('click', () => {
        const index = Number(button.dataset.queuePlay);
        state.queueIndex = index;
        saveQueue();
        playSong(state.queue[index], { fromQueue: true });
        renderQueue();
      });
    });
    box.querySelectorAll('[data-queue-remove]').forEach((button) => {
      button.addEventListener('click', () => {
        const index = Number(button.dataset.queueRemove);
        state.queue.splice(index, 1);
        if (state.queueIndex > index) state.queueIndex -= 1;
        else if (state.queueIndex === index) state.queueIndex = Math.min(state.queueIndex, state.queue.length - 1);
        saveQueue();
        renderQueue();
      });
    });
  }

  function renderFavorites() {
    renderResults('favResults', state.favorites, { emptyText: '还没有收藏。播放时点击 ☆ 收藏当前歌曲。' });
  }

  /* ---------------- player controls ---------------- */

  function setPlayMode(mode) {
    state.playMode = mode;
    const config = PLAY_MODES.find((item) => item.id === mode) || PLAY_MODES[0];
    const button = $('playModeButton');
    if (button) {
      const iconEl = $('playModeIcon');
      if (iconEl) iconEl.innerHTML = config.iconPath;
      button.title = `播放模式：${config.label}`;
      button.classList.toggle('active', mode !== 'list');
    }
    saveSettings();
  }

  function cyclePlayMode() {
    const index = PLAY_MODES.findIndex((item) => item.id === state.playMode);
    setPlayMode(PLAY_MODES[(index + 1) % PLAY_MODES.length].id);
  }

  function updateProgress() {
    const audio = $('audio');
    const seek = $('seekBar');
    const current = $('pbCurrent');
    const duration = $('pbDuration');
    if (!audio) return;
    const dur = Number.isFinite(audio.duration) ? audio.duration : 0;
    if (seek && dur) seek.value = String((audio.currentTime / dur) * 100);
    if (current) current.textContent = formatDuration(audio.currentTime) || '0:00';
    if (duration) duration.textContent = formatDuration(dur) || '0:00';
    const pdSeek = $('pdSeek'); const pdCur = $('pdCurrent'); const pdDur = $('pdDuration');
    if (pdSeek) pdSeek.value = $('seekBar')?.value ?? '0';
    if (pdCur) pdCur.textContent = $('pbCurrent')?.textContent ?? '0:00';
    if (pdDur) pdDur.textContent = $('pbDuration')?.textContent ?? '0:00';
  }

  function syncPlayButton() {
    const audio = $('audio');
    const icon = $('playIcon');
    if (!icon) return;
    // Swap SVG path: ▶ → ⏸
    icon.innerHTML = audio.paused
      ? '<path d="M8 5v14l11-7z"/>'
      : '<path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/>';
  }

  function switchView(view) {
    state.view = view;
    // 播放大窗开着时必须先关掉：它是 .main 里 height:100% 的兄弟节点，
    // 不关的话刚切过去的 .view 会被挤到屏幕下方，表现为"点 tab 没反应"。
    // 这里直接摘 class 而不调 exitPlayerDetail()，避免两者互相递归。
    const pd = $('playerDetail');
    if (pd && pd.classList.contains('active')) {
      pd.classList.remove('active');
      pd.setAttribute('aria-hidden', 'true');
    }
    document.querySelectorAll('.view').forEach((el) => {
      el.classList.toggle('active', el.dataset.view === view);
    });
    // Both desktop rail and mobile tab bar use .nav-item[data-view].
    document.querySelectorAll('.nav-item[data-view]').forEach((el) => {
      el.classList.toggle('active', el.dataset.view === view);
    });
    $('main').scrollTop = 0;
  }

  function exitPlayerDetail() {
    const pd = $('playerDetail');
    if (!pd) return;
    pd.classList.remove('active');
    pd.setAttribute('aria-hidden', 'true');
    // Show whichever view was active before (or default to search)
    const currentView = state.view || 'search';
    switchView(currentView);
  }

  function enterPlayerDetail(song) {
    if (!song) return toast('还没有播放歌曲', 'warn');
    const pd = $('playerDetail');
    if (!pd) return;
    // Hide all regular views
    document.querySelectorAll('.view').forEach((el) => el.classList.remove('active'));
    // Show player-detail inside main
    pd.classList.add('active');
    pd.removeAttribute('aria-hidden');
    // Populate metadata
    const cover = $('pdCover');
    if (cover && song.picture) {
      cover.innerHTML = `<img src="${esc(song.picture)}" alt="封面">`;
    } else if (cover) {
      cover.textContent = '🎵';
    }
    const title = $('pdTitle');
    const artist = $('pdArtist');
    if (title) title.textContent = song.name || '未知歌曲';
    if (artist) artist.textContent = song.artist ? ` · ${song.artist}` : '';
    // Load lyrics via LX_LYRICS API (reuse its load logic internally)
    window.LX_LYRICS?.load(song.source, song.id, `${song.name} · ${song.artist}`, true, song._gd?.gdSource);
    // Sync the detail progress bar from the global playerbar. Both #pdSeek and
    // #seekBar use a 0-100 (%) scale; updateProgress() keeps #pdSeek.value locked
    // to #seekBar.value on every timeupdate. Mirror it here so opening the detail
    // shows the current position at once.
    // NOTE: do NOT rescale #pdSeek to seconds (value=currentTime, max=duration) —
    // that desynced the top bar from the 0-100 convention updateProgress uses, so
    // the top bar lagged well behind the bottom one while the time labels matched.
    const pdSeek = $('pdSeek');
    const seekBar = $('seekBar');
    if (pdSeek) {
      pdSeek.max = '100';
      pdSeek.value = seekBar ? seekBar.value : '0';
    }
  }

  /** Toggle the player-detail (cover + lyrics) view: open if closed, close if open. */
  function togglePlayerDetail(song) {
    if (!song) { toast('还没有播放歌曲', 'warn'); return; }
    const pdOpen = $('playerDetail')?.classList.contains('active');
    if (pdOpen) exitPlayerDetail();
    else enterPlayerDetail(song);
  }

  
  /* ============ CORS proxy via Ammo gateway ============
   * When running on Netlify/Vercel/etc., browser calls to music APIs are blocked
   * by CORS. This module routes them through the ammo gateway's /api/corsproxy.php
   * which adds Access-Control-Allow-Origin headers. The gateway base comes from
   * config (window.LX_CONFIG.ammoBase) so no site-specific URL is committed.
   */
  const CORSAIR_API = window.LX_WEB_SHELL_CORSAIR_API ||
    ((window.LX_CONFIG && window.LX_CONFIG.ammoBase) ? window.LX_CONFIG.ammoBase + '/api/corsproxy.php' : '');

  async function corsProxyFetch(url, options = {}) {
    // If Ammo already served this request with CORS headers, return directly
    if (CORSAIR_API && url.startsWith(CORSAIR_API)) return fetch(url, options);
    if (!CORSAIR_API) return fetch(url, options); // no gateway configured → direct (may CORS-fail)
    // Route through Ammo proxy
    const encoded = encodeURIComponent(url);
    const proxyUrl = `${CORSAIR_API}?url=${encoded}`;
    const resp = await fetch(proxyUrl, options);
    if (!resp.ok) throw new Error(`CORS proxy error ${resp.status}`);
    return resp;
  }


  /* ---------------- export for views.js ---------------- */

  window.LX_APP = {
    state,
    $,
    esc,
    formatDuration,
    showNotice,
    hideNotice,
    toast,
    songKey,
    normalizeSong,
    playSong,
    resolveAndPush,
    nextSong,
    prefetchNextUrl,
    prevSong,
    toggleFavorite,
    renderResults,
    renderQueue,
    renderFavorites,
    renderQueueBadge,
    renderFavBadge,
    renderAmmoBadge,
    setPlayMode,
    cyclePlayMode,
    switchView,
    updateProgress,
    syncPlayButton,
    saveQueue,
    saveFavorites,
    savePlaylists,
    saveSettings,
    readStore,
    writeStore,
    KEYS,
    PLATFORM_NAMES,
    PLAY_MODES,
    enterPlayerDetail,
    exitPlayerDetail,
    togglePlayerDetail,
    corsProxyFetch,
  };
})();
