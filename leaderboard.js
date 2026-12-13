// LX Music Web Shell — 排行榜 (Leaderboard) module
// Ported 1:1 from lx-music-desktop src/renderer/utils/musicSdk/*/leaderboard.js
// (bd/百度 dropped: source endpoint dead; Baidu no longer serves music.)
// All requests go through the edge proxy (window.__LX_PROXY__) — no Ammo.
(function () {
  'use strict';
  if (window.LX_LEADERBOARD) return;
  const LX_APP = window.LX_APP;
  const getProxy = () => window.__LX_PROXY__ || null;

  /* ── Platform + board tables ─────────────────────────────────────────── */
  const PLATFORMS = [
    { code: 'wy', name: '网易云' },
    { code: 'tx', name: 'QQ音乐' },
    { code: 'kw', name: '酷我' },
    { code: 'kg', name: '酷狗' },
    { code: 'mg', name: '咪咕' },
  ];
  const BOARDS = {
    wy: [{"id":"wy__19723756","name":"飙升榜","bangid":"19723756"},{"id":"wy__3779629","name":"新歌榜","bangid":"3779629"},{"id":"wy__2884035","name":"原创榜","bangid":"2884035"},{"id":"wy__3778678","name":"热歌榜","bangid":"3778678"},{"id":"wy__991319590","name":"说唱榜","bangid":"991319590"},{"id":"wy__71384707","name":"古典榜","bangid":"71384707"},{"id":"wy__1978921795","name":"电音榜","bangid":"1978921795"},{"id":"wy__5453912201","name":"黑胶VIP爱听榜","bangid":"5453912201"},{"id":"wy__71385702","name":"ACG榜","bangid":"71385702"},{"id":"wy__745956260","name":"韩语榜","bangid":"745956260"},{"id":"wy__10520166","name":"国电榜","bangid":"10520166"},{"id":"wy__180106","name":"UK排行榜周榜","bangid":"180106"},{"id":"wy__60198","name":"美国Billboard榜","bangid":"60198"},{"id":"wy__3812895","name":"Beatport全球电子舞曲榜","bangid":"3812895"},{"id":"wy__21845217","name":"KTV唛榜","bangid":"21845217"},{"id":"wy__60131","name":"日本Oricon榜","bangid":"60131"},{"id":"wy__2809513713","name":"欧美热歌榜","bangid":"2809513713"},{"id":"wy__2809577409","name":"欧美新歌榜","bangid":"2809577409"},{"id":"wy__27135204","name":"法国 NRJ Vos Hits 周榜","bangid":"27135204"},{"id":"wy__3001835560","name":"ACG动画榜","bangid":"3001835560"},{"id":"wy__3001795926","name":"ACG游戏榜","bangid":"3001795926"},{"id":"wy__3001890046","name":"ACG VOCALOID榜","bangid":"3001890046"},{"id":"wy__3112516681","name":"中国新乡村音乐排行榜","bangid":"3112516681"},{"id":"wy__5059644681","name":"日语榜","bangid":"5059644681"},{"id":"wy__5059633707","name":"摇滚榜","bangid":"5059633707"},{"id":"wy__5059642708","name":"国风榜","bangid":"5059642708"},{"id":"wy__5338990334","name":"潜力爆款榜","bangid":"5338990334"},{"id":"wy__5059661515","name":"民谣榜","bangid":"5059661515"},{"id":"wy__6688069460","name":"听歌识曲榜","bangid":"6688069460"},{"id":"wy__6723173524","name":"网络热歌榜","bangid":"6723173524"},{"id":"wy__6732051320","name":"俄语榜","bangid":"6732051320"},{"id":"wy__6732014811","name":"越南语榜","bangid":"6732014811"},{"id":"wy__6886768100","name":"中文DJ榜","bangid":"6886768100"},{"id":"wy__6939992364","name":"俄罗斯top hit流行音乐榜","bangid":"6939992364"},{"id":"wy__7095271308","name":"泰语榜","bangid":"7095271308"},{"id":"wy__7356827205","name":"BEAT排行榜","bangid":"7356827205"},{"id":"wy__7325478166","name":"编辑推荐榜VOL.44 天才女子摇滚乐队boygenius剖白卑微心迹","bangid":"7325478166"},{"id":"wy__7603212484","name":"LOOK直播歌曲榜","bangid":"7603212484"},{"id":"wy__7775163417","name":"赏音榜","bangid":"7775163417"},{"id":"wy__7785123708","name":"黑胶VIP新歌榜","bangid":"7785123708"},{"id":"wy__7785066739","name":"黑胶VIP热歌榜","bangid":"7785066739"},{"id":"wy__7785091694","name":"黑胶VIP爱搜榜","bangid":"7785091694"}],
    tx: [{"id":"tx__4","name":"流行指数榜","bangid":"4"},{"id":"tx__26","name":"热歌榜","bangid":"26"},{"id":"tx__27","name":"新歌榜","bangid":"27"},{"id":"tx__62","name":"飙升榜","bangid":"62"},{"id":"tx__58","name":"说唱榜","bangid":"58"},{"id":"tx__57","name":"喜力电音榜","bangid":"57"},{"id":"tx__28","name":"网络歌曲榜","bangid":"28"},{"id":"tx__5","name":"内地榜","bangid":"5"},{"id":"tx__3","name":"欧美榜","bangid":"3"},{"id":"tx__59","name":"香港地区榜","bangid":"59"},{"id":"tx__16","name":"韩国榜","bangid":"16"},{"id":"tx__60","name":"抖快榜","bangid":"60"},{"id":"tx__29","name":"影视金曲榜","bangid":"29"},{"id":"tx__17","name":"日本榜","bangid":"17"},{"id":"tx__52","name":"腾讯音乐人原创榜","bangid":"52"},{"id":"tx__36","name":"K歌金曲榜","bangid":"36"},{"id":"tx__61","name":"台湾地区榜","bangid":"61"},{"id":"tx__63","name":"DJ舞曲榜","bangid":"63"},{"id":"tx__64","name":"综艺新歌榜","bangid":"64"},{"id":"tx__65","name":"国风热歌榜","bangid":"65"},{"id":"tx__67","name":"听歌识曲榜","bangid":"67"},{"id":"tx__72","name":"动漫音乐榜","bangid":"72"},{"id":"tx__73","name":"游戏音乐榜","bangid":"73"},{"id":"tx__75","name":"有声榜","bangid":"75"},{"id":"tx__131","name":"校园音乐人排行榜","bangid":"131"}],
    kw: [{"id":"kw__93","name":"飙升榜","bangid":"93"},{"id":"kw__17","name":"新歌榜","bangid":"17"},{"id":"kw__16","name":"热歌榜","bangid":"16"},{"id":"kw__158","name":"抖音热歌榜","bangid":"158"},{"id":"kw__292","name":"铃声榜","bangid":"292"},{"id":"kw__284","name":"热评榜","bangid":"284"},{"id":"kw__290","name":"ACG新歌榜","bangid":"290"},{"id":"kw__286","name":"台湾KKBOX榜","bangid":"286"},{"id":"kw__279","name":"冬日暖心榜","bangid":"279"},{"id":"kw__281","name":"巴士随身听榜","bangid":"281"},{"id":"kw__255","name":"KTV点唱榜","bangid":"255"},{"id":"kw__280","name":"家务进行曲榜","bangid":"280"},{"id":"kw__282","name":"熬夜修仙榜","bangid":"282"},{"id":"kw__283","name":"枕边轻音乐榜","bangid":"283"},{"id":"kw__278","name":"古风音乐榜","bangid":"278"},{"id":"kw__264","name":"Vlog音乐榜","bangid":"264"},{"id":"kw__242","name":"电音榜","bangid":"242"},{"id":"kw__187","name":"流行趋势榜","bangid":"187"},{"id":"kw__204","name":"现场音乐榜","bangid":"204"},{"id":"kw__186","name":"ACG神曲榜","bangid":"186"},{"id":"kw__185","name":"最强翻唱榜","bangid":"185"},{"id":"kw__26","name":"经典怀旧榜","bangid":"26"},{"id":"kw__104","name":"华语榜","bangid":"104"},{"id":"kw__182","name":"粤语榜","bangid":"182"},{"id":"kw__22","name":"欧美榜","bangid":"22"},{"id":"kw__184","name":"韩语榜","bangid":"184"},{"id":"kw__183","name":"日语榜","bangid":"183"},{"id":"kw__145","name":"会员畅听榜","bangid":"145"},{"id":"kw__153","name":"网红新歌榜","bangid":"153"},{"id":"kw__64","name":"影视金曲榜","bangid":"64"},{"id":"kw__176","name":"DJ嗨歌榜","bangid":"176"},{"id":"kw__106","name":"真声音","bangid":"106"},{"id":"kw__12","name":"Billboard榜","bangid":"12"},{"id":"kw__49","name":"iTunes音乐榜","bangid":"49"},{"id":"kw__180","name":"beatport电音榜","bangid":"180"},{"id":"kw__13","name":"英国UK榜","bangid":"13"},{"id":"kw__164","name":"百大DJ榜","bangid":"164"},{"id":"kw__246","name":"YouTube音乐排行榜","bangid":"246"},{"id":"kw__265","name":"韩国Genie榜","bangid":"265"},{"id":"kw__14","name":"韩国M-net榜","bangid":"14"},{"id":"kw__8","name":"香港电台榜","bangid":"8"},{"id":"kw__15","name":"日本公信榜","bangid":"15"},{"id":"kw__151","name":"腾讯音乐人原创榜","bangid":"151"}],
    kg: [{"id":"kg__8888","name":"TOP500","bangid":"8888"},{"id":"kg__6666","name":"飙升榜","bangid":"6666"},{"id":"kg__59703","name":"蜂鸟流行音乐榜","bangid":"59703"},{"id":"kg__52144","name":"抖音热歌榜","bangid":"52144"},{"id":"kg__52767","name":"快手热歌榜","bangid":"52767"},{"id":"kg__24971","name":"DJ热歌榜","bangid":"24971"},{"id":"kg__23784","name":"网络红歌榜","bangid":"23784"},{"id":"kg__44412","name":"说唱先锋榜","bangid":"44412"},{"id":"kg__31308","name":"内地榜","bangid":"31308"},{"id":"kg__33160","name":"电音榜","bangid":"33160"},{"id":"kg__31313","name":"香港地区榜","bangid":"31313"},{"id":"kg__51341","name":"民谣榜","bangid":"51341"},{"id":"kg__54848","name":"台湾地区榜","bangid":"54848"},{"id":"kg__31310","name":"欧美榜","bangid":"31310"},{"id":"kg__33162","name":"ACG新歌榜","bangid":"33162"},{"id":"kg__31311","name":"韩国榜","bangid":"31311"},{"id":"kg__31312","name":"日本榜","bangid":"31312"},{"id":"kg__49225","name":"80后热歌榜","bangid":"49225"},{"id":"kg__49223","name":"90后热歌榜","bangid":"49223"},{"id":"kg__49224","name":"00后热歌榜","bangid":"49224"},{"id":"kg__33165","name":"粤语金曲榜","bangid":"33165"},{"id":"kg__33166","name":"欧美金曲榜","bangid":"33166"},{"id":"kg__33163","name":"影视金曲榜","bangid":"33163"},{"id":"kg__51340","name":"伤感榜","bangid":"51340"},{"id":"kg__35811","name":"会员专享榜","bangid":"35811"},{"id":"kg__37361","name":"雷达榜","bangid":"37361"},{"id":"kg__21101","name":"分享榜","bangid":"21101"},{"id":"kg__46910","name":"综艺新歌榜","bangid":"46910"},{"id":"kg__30972","name":"酷狗音乐人原创榜","bangid":"30972"},{"id":"kg__60170","name":"闽南语榜","bangid":"60170"},{"id":"kg__65234","name":"儿歌榜","bangid":"65234"},{"id":"kg__4681","name":"美国BillBoard榜","bangid":"4681"},{"id":"kg__25028","name":"Beatport电子舞曲榜","bangid":"25028"},{"id":"kg__4680","name":"英国单曲榜","bangid":"4680"},{"id":"kg__38623","name":"韩国Melon音乐榜","bangid":"38623"},{"id":"kg__42807","name":"joox本地热歌榜","bangid":"42807"},{"id":"kg__36107","name":"小语种热歌榜","bangid":"36107"},{"id":"kg__4673","name":"日本公信榜","bangid":"4673"},{"id":"kg__46868","name":"日本SPACE SHOWER榜","bangid":"46868"},{"id":"kg__42808","name":"KKBOX风云榜","bangid":"42808"},{"id":"kg__60171","name":"越南语榜","bangid":"60171"},{"id":"kg__60172","name":"泰语榜","bangid":"60172"},{"id":"kg__59895","name":"R&B榜","bangid":"59895"},{"id":"kg__59896","name":"摇滚榜","bangid":"59896"},{"id":"kg__59897","name":"爵士榜","bangid":"59897"},{"id":"kg__59898","name":"乡村音乐榜","bangid":"59898"},{"id":"kg__59900","name":"纯音乐榜","bangid":"59900"},{"id":"kg__59899","name":"古典榜","bangid":"59899"},{"id":"kg__22603","name":"5sing音乐榜","bangid":"22603"},{"id":"kg__21335","name":"繁星音乐榜","bangid":"21335"},{"id":"kg__33161","name":"古风新歌榜","bangid":"33161"}],
    mg: [{"id":"mg__27553319","name":"咪咕尖叫新歌榜","bangid":"27553319"},{"id":"mg__27186466","name":"咪咕尖叫热歌榜","bangid":"27186466"},{"id":"mg__27553408","name":"咪咕尖叫原创榜","bangid":"27553408"},{"id":"mg__23189800","name":"咪咕港台榜","bangid":"23189800"},{"id":"mg__23189399","name":"咪咕内地榜","bangid":"23189399"},{"id":"mg__19190036","name":"咪咕欧美榜","bangid":"19190036"},{"id":"mg__23189813","name":"咪咕日韩榜","bangid":"23189813"},{"id":"mg__23190126","name":"咪咕彩铃榜","bangid":"23190126"},{"id":"mg__15140045","name":"咪咕KTV榜","bangid":"15140045"},{"id":"mg__15140034","name":"咪咕网络榜","bangid":"15140034"},{"id":"mg__23217754","name":"MV榜","bangid":"23217754"},{"id":"mg__23218151","name":"新专辑榜","bangid":"23218151"},{"id":"mg__21958042","name":"iTunes榜","bangid":"21958042"},{"id":"mg__21975570","name":"billboard榜","bangid":"21975570"},{"id":"mg__22272815","name":"台湾Hito中文榜","bangid":"22272815"},{"id":"mg__22272904","name":"中国TOP排行榜","bangid":"22272904"},{"id":"mg__22272943","name":"韩国Melon榜","bangid":"22272943"},{"id":"mg__22273437","name":"英国UK榜","bangid":"22273437"}],
  };

  /* ── Proxy helpers ──────────────────────────────────────────────────── */
  async function proxyGet(url, headers) {
    const p = getProxy();
    if (!p) throw new Error('未检测到边缘代理，排行榜不可用');
    const base = await p.resolve();
    if (!base) throw new Error('未检测到边缘代理，排行榜不可用');
    const resp = await fetch(base + '/' + encodeURIComponent(url), { cache: 'no-store', headers });
    if (!resp.ok) throw new Error('代理 HTTP ' + resp.status);
    const text = await resp.text();
    let j; try { j = JSON.parse(text); } catch { j = { __raw: text }; }
    return j;
  }
  async function proxyPost(url, body, headers) {
    const p = getProxy();
    if (!p) throw new Error('未检测到边缘代理，排行榜不可用');
    const base = await p.resolve();
    if (!base) throw new Error('未检测到边缘代理，排行榜不可用');
    const resp = await fetch(base + '/' + encodeURIComponent(url), {
      method: 'POST', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', ...(headers || {}) },
      body,
    });
    if (!resp.ok) throw new Error('代理 HTTP ' + resp.status);
    return JSON.parse(await resp.text());
  }

  /* ── tx: period map from top.html (cached) ─────────────────────────── */
  let _txPeriodCache = null;
  async function txPeriodMap() {
    if (_txPeriodCache) return _txPeriodCache;
    const raw = await proxyGet('https://c.y.qq.com/node/pc/wk_v15/top.html', { Referer: 'https://y.qq.com/' });
    const html = raw.__raw || '';
    const m = {};
    const re = /data-listname="([^"]+)"\s+data-tid="[^"]*?\/(\d+)"\s+data-date="([^"]+)"/g;
    let mm; while ((mm = re.exec(html))) m[mm[2]] = { name: mm[1], period: mm[3] };
    _txPeriodCache = m;
    return m;
  }

  /* ── Per-platform ranked-song fetchers → normalize to LX song shape ─── */
  async function fetchWy(bangid, page, limit) {
    const raw = await proxyGet('https://music.163.com/api/playlist/detail?id=' + bangid + '&limit=' + limit + '&offset=0', { Referer: 'https://music.163.com/' });
    const pl = raw?.result || {};
    const tracks = (pl.tracks || []).map((s) => ({
      source: 'wy', id: String(s.id || ''), name: s.name || '',
      artist: (s.artists || []).map((a) => a.name).join(' / '),
      album: s.album?.name || '', duration: Math.round((s.duration || 0) / 1000),
      picUrl: s.picUrl || s.album?.picUrl || '',
    })).filter((s) => s.id && s.name);
    return { source: 'wy', list: tracks, total: pl.trackCount || tracks.length, board: pl.name || '' };
  }

  async function fetchTx(bangid, page, limit) {
    const pm = await txPeriodMap();
    const period = pm[bangid]?.period || '0';
    const body = JSON.stringify({
      toplist: { module: 'musicToplist.ToplistInfoServer', method: 'GetDetail',
        param: { topid: parseInt(bangid, 10), num: limit, period } },
      comm: { uin: 0, format: 'json', ct: 20, cv: 1859 },
    });
    const raw = await proxyPost('https://u.y.qq.com/cgi-bin/musicu.fcg', body, { Referer: 'https://y.qq.com/' });
    const songs = raw?.toplist?.data?.songInfoList || [];
    const tracks = songs.map((s) => ({
      source: 'tx', id: String(s.mid || ''), songmid: String(s.mid || ''),
      strMediaMid: s.file?.media_mid || '', name: s.title || '',
      artist: (s.singer || []).map((x) => x.name).join(' / '),
      album: s.album?.name || '', duration: Number(s.interval) || 0,
      picUrl: 'https://y.gtimg.cn/music/photo_new/T002R500x500M000' + (s.album?.mid || '') + '.jpg',
    })).filter((s) => s.id && s.name);
    return { source: 'tx', list: tracks, total: songs.length, board: pm[bangid]?.name || '' };
  }

  async function fetchKw(bangid, page, limit) {
    const url = 'http://kbangserver.kuwo.cn/ksong.s?from=pc&fmt=json&pn=' + (page - 1) + '&rn=' + limit +
      '&type=bang&data=content&id=' + bangid + '&show_copyright_off=0&pcmp4=1&isbang=1';
    const raw = await proxyGet(url, { Referer: 'https://www.kuwo.cn/' });
    const ml = raw?.musiclist || [];
    const tracks = ml.map((s) => ({
      source: 'kw', id: String(s.id || ''), songmid: String(s.id || ''), strMediaMid: String(s.id || ''),
      name: s.name || s.FSONGNAME || '', artist: s.artist || s.FARTIST || '',
      album: s.album || '', duration: Number(s.song_duration) || Number(s.duration) || 0,
      picUrl: s.pic || '', hash: s.hash || s.hash320 || '',
    })).filter((s) => s.id && s.name);
    return { source: 'kw', list: tracks, total: raw?.total || tracks.length, board: '' };
  }

  async function fetchKg(bangid, page, limit) {
    const url = 'http://mobilecdnbj.kugou.com/api/v3/rank/song?version=9108&ranktype=1&plat=0&pagesize=' +
      limit + '&area_code=1&page=' + page + '&rankid=' + bangid + '&with_res_tag=0&show_portrait_mv=1';
    const raw = await proxyGet(url, { Referer: 'https://www.kugou.com/' });
    if (raw?.errcode !== 0) throw new Error('酷狗排行榜 errcode=' + raw?.errcode);
    const info = raw?.data?.info || [];
    const tracks = info.map((s) => ({
      source: 'kg', id: String(s.audio_id || ''), songmid: String(s.audio_id || ''),
      name: s.songname || '', artist: (s.authors || []).map((a) => a.author_name).join('、'),
      album: s.remark || '', duration: Number(s.duration) || 0,
      picUrl: s.pic_url_res?.[0]?.url || s.album_sizable_cover || '',
      hash: s.hash || '', '320hash': s['320hash'] || '',
    })).filter((s) => s.id && s.name);
    return { source: 'kg', list: tracks, total: Number(raw?.data?.total) || tracks.length, board: '' };
  }

  async function fetchMg(bangid, page, limit) {
    const url = 'https://app.c.nf.migu.cn/MIGUM2.0/v1.0/content/querycontentbyId.do?columnId=' + bangid + '&needAll=1';
    const raw = await proxyGet(url, { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 13_2_3 like Mac OS X)', Referer: 'https://music.migu.cn/' });
    if (String(raw?.code) !== '000000') throw new Error('咪咕排行榜 code=' + raw?.code);
    const contents = raw?.columnInfo?.contents || [];
    const tracks = contents.map((c) => {
      const o = c.objectInfo || c || {};
      return {
        source: 'mg', id: String(o.songId || ''), songId: String(o.songId || ''), contentId: o.contentId || '',
        name: String(o.songName || '').replace(/[《》]/g, ''), artist: o.singer || (o.artists || []).map((a) => a.singerName || a.name).filter(Boolean).join('、') || '',
        album: o.album || o.albumName || '', duration: Number(o.length) || 0,
        picUrl: (Array.isArray(o.albumImgs) ? o.albumImgs[0] : o.albumImgs) || o.singerImg || '',
        lrcUrl: o.lrcUrl || '', mrcUrl: o.mrcUrl || '',
      };
    }).filter((s) => s.id && s.name);
    return { source: 'mg', list: tracks, total: tracks.length, board: '' };
  }

  const FETCHERS = { wy: fetchWy, tx: fetchTx, kw: fetchKw, kg: fetchKg, mg: fetchMg };

  /**
   * Get ranked songs for a board.
   * @returns Promise<{ok, source, list: rawSong[], total, page, limit, bangid, board}>
   */
  async function getMusic(platform, bangid, page, limit) {
    page = page || 1; limit = limit || 30;
    const fetcher = FETCHERS[platform];
    if (!fetcher) return { ok: false, source: platform, list: [], total: 0, page, limit, error: '未知平台 ' + platform };
    const r = await fetcher(bangid, page, limit);
    return Object.assign({ ok: true, page, limit, bangid }, r);
  }

  window.LX_LEADERBOARD = {
    PLATFORMS,
    BOARDS,
    getBoards(platform) { return { source: platform, list: BOARDS[platform] || [] }; },
    getMusic,
  };
})();
