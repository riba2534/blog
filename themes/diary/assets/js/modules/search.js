// 站内搜索的入口：data-action="open-search" 的按钮（桌面侧栏站名下方、移动顶栏右侧）与快捷键 / 、⌘K / Ctrl+K。
// 弹层本身在 assets/js/search-panel.js，单独打包，地址由入口按钮的 data-search-src 给出，第一次打开时才 import；
// 主脚本里只留这几百字节的入口和 Esc 分层。

import { ESC, registerAction, registerEscape } from './actions.js';
import { isComposing } from './dom.js';

export function initSearch() {
  const entry = document.querySelector('[data-search-src]');
  if (!entry) return;
  let panel = null; // search-panel.js 的弹层控制器，加载完成后才有
  let loading = false;
  let pending = null; // 加载期间记录最后一个入口，Esc 或再次按快捷键可取消打开
  let attempts = 0;

  // 灯箱和抽屉各有焦点陷阱，加载前和加载完成时都要避免叠加
  const blocked = () => document.body.classList.contains('lightbox-open') || document.documentElement.classList.contains('drawer-open');

  // Safari 点按钮不会让它获得焦点，不能只靠 activeElement 记录关闭后焦点回到哪里
  async function open(trigger = document.activeElement) {
    if (blocked()) return;
    if (panel) return panel.open(trigger);
    pending = trigger;
    if (loading) return;
    loading = true;
    // 浏览器按 URL 记住失败的动态 import，重试时换个查询参数才会重新请求
    const url = new URL(entry.dataset.searchSrc, location.href);
    if (++attempts > 1) url.searchParams.set('retry', attempts);
    try {
      const mod = await import(url.href);
      panel = mod.createSearchPanel({ dev: entry.hasAttribute('data-search-dev') });
    } catch (err) {
      console.error('[search] 搜索弹层加载失败', err);
    }
    loading = false;
    if (pending && !blocked()) panel?.open(pending);
    pending = null;
  }

  function isOpen() {
    // 下载期间若打开了别的弹层，撤销待打开的搜索，让本次 Esc 交给可见弹层
    if (pending && blocked()) pending = null;
    return pending || panel?.isOpen();
  }

  function close() {
    pending = null;
    panel?.close();
  }

  registerAction('open-search', open);
  registerEscape(ESC.search, isOpen, close);

  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || isComposing(e)) return;
    if ((e.key === 'k' || e.key === 'K') && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey) {
      e.preventDefault();
      if (isOpen()) close();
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
