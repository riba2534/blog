// 站内搜索的入口：data-action="open-search" 的按钮（桌面侧栏站名下方、移动顶栏右侧）与快捷键 / 、⌘K / Ctrl+K。
// 弹层本身在 assets/js/search-panel.js，单独打包，地址由入口按钮的 data-search-src 给出，第一次打开时才 import；
// 主脚本里只留这几百字节的入口和 Esc 分层。

import { ESC, registerAction, registerEscape } from './actions.js';

export function initSearch() {
  const entry = document.querySelector('[data-search-src]');
  if (!entry) return;
  let panel = null; // search-panel.js 的弹层控制器，加载完成后才有
  let loading = null;
  let attempts = 0;

  function load() {
    if (!loading) {
      // 浏览器按 URL 记住失败的动态 import，重试时换个查询参数才会重新请求
      const url = new URL(entry.dataset.searchSrc, location.href);
      if (++attempts > 1) url.searchParams.set('retry', attempts);
      loading = import(url.href)
        .then((mod) => {
          panel = mod.createSearchPanel({ dev: entry.hasAttribute('data-search-dev') });
        })
        .catch((err) => {
          loading = null; // 下次点开再试
          console.error('[search] 搜索弹层加载失败', err);
        });
    }
    return loading;
  }

  // trigger：点击打开时的入口按钮。Safari 点按钮不会让它获得焦点，不能只靠 activeElement 记录关闭后焦点回到哪里
  function open(trigger) {
    const from = trigger || document.activeElement;
    if (panel) panel.open(from);
    else load().then(() => panel && panel.open(from));
  }

  const isOpen = () => panel !== null && panel.isOpen();

  registerAction('open-search', (el) => open(el));
  registerEscape(ESC.search, isOpen, () => panel.close());

  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.isComposing) return;
    if ((e.key === 'k' || e.key === 'K') && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey) {
      e.preventDefault();
      if (isOpen()) panel.close();
      else open();
    } else if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey && !isOpen() && !isEditable(e.target)) {
      e.preventDefault();
      open();
    }
  });
}

function isEditable(node) {
  return node instanceof Element && (node.isContentEditable || node.closest('input, textarea, select') !== null);
}
