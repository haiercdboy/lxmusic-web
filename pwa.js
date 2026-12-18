/* ============================================================
   LX Music Web Shell — PWA 安装引导
   - 桌面/Android Chrome/Edge：拦截 beforeinstallprompt，点「安装」触发原生安装弹窗
   - iOS Safari：不支持 beforeinstallprompt，改给「分享 → 添加到主屏幕」文字指引
   - 已以 standalone 运行时全部隐藏
   ============================================================ */
(function () {
  const $ = (id) => document.getElementById(id);
  let deferred = null;

  function isIOS() {
    const ua = navigator.userAgent || '';
    return /iP(hone|ad|od)/.test(ua)
      || (/Macintosh/.test(ua) && 'ontouchend' in document); // iPadOS 伪装成 Mac
  }

  function isStandalone() {
    return window.matchMedia?.('(display-mode: standalone)').matches
      || window.navigator.standalone === true; // iOS Safari 私有字段
  }

  // standalone 下给 <html> 打标记：CSS 据此把 .app 高度从 100dvh 换成 100%，
  // 否则装成 PWA 后 100dvh 常比实际屏幕矮，底部会露出一块空白。
  // （CSS 里另有 @media (display-mode: standalone) 兜底，iOS 支持不稳故再加一层 JS。）
  if (isStandalone()) {
    document.documentElement.classList.add('is-standalone');
  }

  function show(id) { $(id)?.classList.remove('hidden'); }
  function hide(id) { $(id)?.classList.add('hidden'); }

  // 浏览器判定可安装时触发（必须先 preventDefault，否则 Chrome 立刻弹自己的横幅）
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferred = event;
    show('pwaInstallCard');
    hide('pwaIosCard');
    console.info('[PWA] 可安装，已显示安装入口');
  });

  window.addEventListener('appinstalled', () => {
    deferred = null;
    hide('pwaInstallCard');
    console.info('[PWA] 已安装到桌面');
  });

  document.addEventListener('DOMContentLoaded', () => {
    // 已经装成应用在跑 → 什么都不显示
    if (isStandalone()) {
      hide('pwaInstallCard');
      hide('pwaIosCard');
      return;
    }

    // iOS 没有安装事件，给操作指引
    if (isIOS()) show('pwaIosCard');

    const btn = $('pwaInstallButton');
    if (!btn) return;
    btn.addEventListener('click', async () => {
      if (!deferred) {
        // 事件已消费或浏览器不支持：退化成提示
        const hint = $('pwaInstallHint');
        if (hint) hint.textContent = '当前浏览器未给出安装入口，请用 Chrome / Edge 打开，或在地址栏右侧点「安装」图标。';
        return;
      }
      btn.disabled = true;
      try {
        deferred.prompt();
        const choice = await deferred.userChoice;
        console.info('[PWA] 用户选择：', choice.outcome);
        if (choice.outcome === 'accepted') hide('pwaInstallCard');
      } catch (e) {
        console.warn('[PWA] 安装提示失败：', e.message);
      } finally {
        // prompt() 只能调用一次，无论结果如何都要丢弃
        deferred = null;
        btn.disabled = false;
      }
    });
  });
})();
