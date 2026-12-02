// 站内搜索弹层：用 Pagefind 的 JS API 自绘结果，索引由 scripts/build.sh 在构建后生成到 /pagefind/。
// 这个文件单独打包（_partials/sidebar.html），由主脚本的 modules/search.js 在第一次打开搜索时才 import，主脚本不背这部分体积；
// 弹层创建后再动态 import pagefind.js：首屏不请求任何搜索资源。
// 弹层是原生 <dialog>，showModal 后背后的页面整体 inert。结果列表沿用归档页的 .archive-list / .archive-item 结构，
// 样式见 components/search.css。
// 键盘：输入框里 ↓ 进入结果，结果之间 ↑ ↓ 移动，回车打开；Tab 在弹层内循环，关闭后焦点回到入口。Esc 与快捷键在 modules/search.js。
// hugo server 不生成索引：dev 为真时不去加载，直接提示用 make preview。

import { create } from './modules/dom.js';

const BUNDLE = '/pagefind/pagefind.js';
const BATCH = 10; // 每批取多少条结果的详情：每条一个分片请求，一批约等于弹层一屏多一点
const DEBOUNCE_MS = 150;
const DRAWER_OPEN = 'single-column-drawer-container-active';

const ICON_SEARCH =
  '<svg class="material-icons" viewBox="0 0 24 24" aria-hidden="true"><path d="M15.5 14h-.79l-.28-.27C15.41 12.59 16 11.11 16 9.5 16 5.91 13.09 3 9.5 3S3 5.91 3 9.5 5.91 16 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z"/></svg>';
const ICON_CLOSE =
  '<svg class="material-icons" viewBox="0 0 24 24" aria-hidden="true"><path d="M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>';

const TEXT = {
  idle: '输入关键词，搜索全站文章',
  loading: '正在加载搜索索引…',
  found: (n) => `找到 ${n} 篇相关文章`,
  empty: (q) => `没有找到与「${q}」相关的文章`,
  error: '搜索暂不可用，请稍后再试',
  dev: '搜索暂不可用：hugo server 不生成搜索索引，用 make preview 构建预览后再试',
};

// 返回 { open(trigger), close(), isOpen() }；调用时就创建弹层（还不显示）
export function createSearchPanel({ dev: isDev = false } = {}) {
  let ui = null; // 弹层的各个节点
  let pagefind = null; // 加载中或已加载的 Pagefind 模块（Promise）；失败时清空，下次输入重试
  let attempts = 0;
  let returnFocus = null;
  let timer = 0;
  let seq = 0; // 每次查询自增，晚到的旧结果直接丢弃
  let hits = []; // 当前查询的全部命中（详情按批加载）
  let rendered = 0;
  let batchOf = 0; // 正在加载详情的查询序号，同一查询不并发加载
  let terms = [];
  let lastQuery = '';
  let uid = 0;
  let downOnBackdrop = false;

  const isOpen = () => ui !== null && ui.dialog.open;

  // ---------- 弹层 ----------
  function build() {
    const dialog = create('dialog', { class: 'search-dialog', 'aria-label': '站内搜索' });
    dialog.innerHTML =
      '<div class="search-bar">' +
      ICON_SEARCH +
      '<input class="search-input" type="search" placeholder="搜索文章" aria-label="搜索文章" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="search">' +
      '<button class="search-close" type="button" aria-label="关闭搜索">' +
      ICON_CLOSE +
      '</button></div>' +
      '<div class="search-body"><p class="search-status" role="status"></p>' +
      '<ul class="archive-list search-results" aria-label="搜索结果" hidden></ul></div>';
    document.body.appendChild(dialog);
    const parts = {
      dialog,
      input: dialog.querySelector('.search-input'),
      body: dialog.querySelector('.search-body'),
      status: dialog.querySelector('.search-status'),
      list: dialog.querySelector('.search-results'),
    };

    parts.input.addEventListener('input', (e) => {
      if (!e.isComposing) schedule();
    });
    parts.input.addEventListener('compositionend', schedule);
    parts.input.addEventListener('keydown', onInputKey);
    parts.list.addEventListener('keydown', onListKey);
    parts.body.addEventListener('scroll', maybeLoadMore, { passive: true });
    dialog.querySelector('.search-close').addEventListener('click', close);
    // 点遮罩关闭：按下和松开都在遮罩上才算（弹层没有内边距，点到 dialog 本身就是点在 ::backdrop 上），
    // 免得在输入框里拖选文字、松手落到弹层外时误关
    dialog.addEventListener('pointerdown', (e) => {
      downOnBackdrop = e.target === dialog;
    });
    dialog.addEventListener('click', (e) => {
      if (e.target === dialog && downOnBackdrop) close();
      downOnBackdrop = false;
    });
    // 不经过 close() 的关闭方式（浏览器自带的 Esc、移动端返回手势）也要收尾
    dialog.addEventListener('close', afterClose);
    return parts;
  }

  function setStatus(text) {
    ui.status.textContent = text;
  }

  function clearResults() {
    hits = [];
    rendered = 0;
    ui.list.replaceChildren();
    ui.list.hidden = true;
  }

  // ---------- 开关 ----------
  function open(trigger) {
    if (isOpen()) {
      ui.input.focus();
      ui.input.select();
      return;
    }
    // 灯箱、抽屉打开时不叠加：它们各有焦点陷阱，叠在一起 Tab 会被抢到弹层背后
    const drawer = document.getElementById('drawer');
    if (document.body.classList.contains('lightbox-open') || (drawer && drawer.classList.contains(DRAWER_OPEN))) return;
    returnFocus = trigger instanceof Element ? trigger : document.activeElement;
    ui.dialog.showModal();
    document.documentElement.classList.add('search-open');
    ui.input.focus();
    ui.input.select();
    if (isDev) {
      setStatus(TEXT.dev);
      return;
    }
    const q = ui.input.value.trim();
    if (!q) setStatus(TEXT.idle);
    else if (q !== lastQuery) schedule();
    // 打开就开始加载索引，用户打字的同时下载；失败时立刻告诉用户，下次输入再重试
    loadPagefind().catch(() => {
      if (isOpen() && !timer) setStatus(TEXT.error);
    });
  }

  function close() {
    if (isOpen()) ui.dialog.close();
    afterClose();
  }

  function afterClose() {
    if (!ui || ui.dialog.open || !document.documentElement.classList.contains('search-open')) return;
    document.documentElement.classList.remove('search-open');
    clearTimeout(timer);
    timer = 0;
    const el = returnFocus;
    returnFocus = null;
    if (el && el.isConnected && typeof el.focus === 'function') el.focus({ preventScroll: true });
  }

  // ---------- 加载 Pagefind ----------
  function loadPagefind() {
    if (!pagefind) {
      // 浏览器按 URL 记住失败的动态 import，重试时换个查询参数才会重新请求
      attempts += 1;
      const url = new URL(BUNDLE + (attempts > 1 ? '?retry=' + attempts : ''), location.href).href;
      pagefind = import(url).then(async (pf) => {
        await pf.options({ excerptLength: 30 });
        await pf.init();
        return pf;
      });
      pagefind.catch((err) => {
        pagefind = null;
        console.error('[search] 索引加载失败', err);
      });
    }
    return pagefind;
  }

  // ---------- 查询 ----------
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(run, DEBOUNCE_MS);
  }

  async function run() {
    clearTimeout(timer);
    timer = 0;
    if (isDev) return;
    const q = ui.input.value.trim();
    const id = ++seq;
    lastQuery = q;
    if (!q) {
      clearResults();
      setStatus(TEXT.idle);
      return;
    }
    // 已有结果时先留着，新结果到了再替换，免得每敲一个字整块闪一下
    if (!ui.list.childElementCount) setStatus(TEXT.loading);
    let found;
    try {
      const pf = await loadPagefind();
      found = await pf.search(q);
    } catch (err) {
      if (id === seq) {
        clearResults();
        setStatus(TEXT.error);
      }
      return;
    }
    if (id !== seq || !found) return;
    hits = found.results;
    rendered = 0;
    terms = q.split(/\s+/).filter(Boolean).sort((a, b) => b.length - a.length);
    if (!hits.length) {
      clearResults();
      setStatus(TEXT.empty(q));
      return;
    }
    setStatus(TEXT.found(hits.length));
    await renderMore(id);
  }

  async function renderMore(id = seq) {
    if (batchOf === id || rendered >= hits.length) return;
    batchOf = id;
    try {
      const data = await Promise.all(hits.slice(rendered, rendered + BATCH).map((h) => h.data()));
      if (id !== seq) return;
      const frag = document.createDocumentFragment();
      data.forEach((d) => frag.appendChild(renderItem(d)));
      // 新查询的第一批整体替换上一次的结果（旧结果一直留到这时，不会先清空再闪出来），之后的批次往后追加
      if (rendered === 0) {
        ui.list.replaceChildren(frag);
        ui.body.scrollTop = 0;
      } else {
        ui.list.appendChild(frag);
      }
      ui.list.hidden = false;
      rendered += data.length;
    } catch (err) {
      if (id === seq) {
        if (!rendered) clearResults();
        setStatus(TEXT.error);
      }
      return;
    } finally {
      if (batchOf === id) batchOf = 0;
    }
    maybeLoadMore();
  }

  // 结果区滚到离底部不到 200px（或一批没填满一屏）时加载下一批
  function maybeLoadMore() {
    const b = ui.body;
    if (rendered < hits.length && b.scrollTop + b.clientHeight > b.scrollHeight - 200) renderMore();
  }

  function renderItem(d) {
    const meta = d.meta || {};
    const id = 'search-hit-' + ++uid;
    const li = create('li', { class: 'archive-item' });
    const date = (meta.date || '').slice(0, 10);
    const time = create('time', { class: 'archive-item-date' });
    if (date) {
      time.setAttribute('datetime', date);
      time.textContent = date;
    }
    const main = create('div', { class: 'archive-item-main' });
    const hit = create('a', { class: 'archive-item-hit', href: d.url, 'aria-labelledby': id, 'aria-describedby': id + '-excerpt' });
    // 标题包一层 span：.archive-item-title 是 inline-flex，<mark> 直接放进去会把标题拆成几个弹性项目，换行错乱
    const title = create('span', { class: 'archive-item-title', id });
    const titleText = create('span', {});
    highlight(titleText, meta.title || d.url);
    title.appendChild(titleText);
    const excerpt = create('p', { class: 'search-excerpt', id: id + '-excerpt' });
    appendExcerpt(excerpt, d.excerpt || '');
    main.append(hit, title, excerpt);
    li.append(time, main);
    return li;
  }

  // 标题不在 Pagefind 的摘要里，按输入的关键词自己标出来（逐段 textContent，不拼 HTML）
  function highlight(el, text) {
    if (!terms.length) {
      el.textContent = text;
      return;
    }
    const re = new RegExp('(' + terms.map(escapeRegExp).join('|') + ')', 'gi');
    text.split(re).forEach((part, i) => {
      if (!part) return;
      if (i % 2) el.appendChild(create('mark', {})).textContent = part;
      else el.appendChild(document.createTextNode(part));
    });
  }

  // Pagefind 的摘要是带 <mark> 的 HTML 片段：放进 <template> 解析（惰性，不执行脚本、不加载资源），只取文字和 <mark>。
  // 中文分词的词边界在索引里是零宽空格（U+200B），去掉免得复制摘要时带出来
  function appendExcerpt(el, html) {
    const tpl = document.createElement('template');
    tpl.innerHTML = html;
    tpl.content.childNodes.forEach((node) => {
      const text = node.textContent.replace(/\u200b/g, '');
      if (node.nodeName === 'MARK') el.appendChild(create('mark', {})).textContent = text;
      else el.appendChild(document.createTextNode(text));
    });
  }

  // ---------- 键盘 ----------
  function resultLinks() {
    return Array.from(ui.list.querySelectorAll('.archive-item-hit'));
  }

  function onInputKey(e) {
    if (e.isComposing || e.keyCode === 229) return; // 输入法选词中，方向键和回车归输入法
    if (e.key === 'ArrowDown') {
      const first = resultLinks()[0];
      if (first) {
        e.preventDefault();
        first.focus();
      }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      // 还在防抖等待：先把这次输入搜出来，不跳到上一次查询的结果
      if (timer || ui.input.value.trim() !== lastQuery) {
        run();
        return;
      }
      const first = resultLinks()[0];
      if (!first) return;
      if (e.metaKey || e.ctrlKey) window.open(first.href, '_blank', 'noopener');
      else location.assign(first.href);
    }
  }

  async function onListKey(e) {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const links = resultLinks();
    const i = links.indexOf(document.activeElement);
    if (i < 0) return;
    e.preventDefault();
    if (e.key === 'ArrowUp') {
      (i === 0 ? ui.input : links[i - 1]).focus();
      return;
    }
    if (i === links.length - 1 && rendered < hits.length) await renderMore();
    const next = resultLinks()[i + 1];
    if (next) next.focus();
  }

  // Tab 只在弹层内可见的可聚焦元素之间循环（与 drawer.js 的焦点陷阱同一写法）
  function trapTab(e) {
    const items = Array.from(ui.dialog.querySelectorAll('input, button, a[href]')).filter((el) => el.getClientRects().length);
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;
    const inside = ui.dialog.contains(active);
    if (e.shiftKey ? active === first || !inside : active === last || !inside) {
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
    }
  }

  ui = build();
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Tab' && isOpen()) trapTab(e);
  });
  return { open, close, isOpen };
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
