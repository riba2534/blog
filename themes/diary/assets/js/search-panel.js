// 站内搜索弹层：用 Pagefind 的 JS API 自绘结果，索引由 scripts/build.sh 在构建后生成到 /pagefind/。
// 这个文件单独打包（_partials/sidebar.html），由主脚本的 modules/search.js 在第一次打开搜索时才 import，主脚本不背这部分体积；
// 弹层创建后再动态 import pagefind.js：首屏不请求任何搜索资源。
// 弹层是原生 <dialog>，showModal 后背后的页面整体 inert。结果列表沿用归档页的 .archive-list / .archive-item 结构，
// 样式见 components/search.css。
// 键盘：输入框里 ↓ 进入结果，结果之间 ↑ ↓ 移动，回车打开；Tab 在弹层内循环，关闭后焦点回到入口。Esc 与快捷键在 modules/search.js。
// hugo server 不生成索引：dev 为真时不去加载，直接提示用 make preview。

import { create, trapTab } from './modules/dom.js';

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
  let pagefind = null; // 加载中或已加载的 Pagefind 模块（Promise）；失败时清空，下次输入重试
  let attempts = 0;
  let returnFocus = null;
  let timer = 0;
  let seq = 0; // 每次查询自增，晚到的旧结果直接丢弃
  // 最近一次完成的查询：{ q, hits, terms, rendered, loading }。详情按批加载，每批都核对自己还是不是 view，
  // 查询换了就丢弃，不会把上一个查询的命中拼进新列表
  let view = null;
  let shownQuery = ''; // 列表里实际显示的是哪个查询的结果（第一批画上去时才更新）
  let pending = Promise.resolve(); // 最近一次开始的 run()，回车时等它
  let lastQuery = '';
  let uid = 0;
  let downOnBackdrop = false;

  const ui = build(); // 弹层的各个节点
  const isOpen = () => ui.dialog.open;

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
    view = null;
    shownQuery = '';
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
    returnFocus = trigger; // modules/search.js 传入：点击的入口按钮，快捷键打开时是当时的焦点元素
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
    if (ui.dialog.open || !document.documentElement.classList.contains('search-open')) return;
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
    timer = setTimeout(start, DEBOUNCE_MS);
  }

  function start() {
    pending = run();
    return pending;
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
    if (!found.results.length) {
      clearResults();
      setStatus(TEXT.empty(q));
      return;
    }
    const terms = q.split(/\s+/).filter(Boolean).sort((a, b) => b.length - a.length);
    view = { q, hits: found.results, terms, rendered: 0, loading: false };
    setStatus(TEXT.found(found.results.length));
    await renderMore(view);
  }

  // 加载 v 的下一批详情。v 不再是当前的 view（查询已经换了）时整批丢弃
  async function renderMore(v = view) {
    if (!v || v.loading || v.rendered >= v.hits.length) return;
    v.loading = true;
    try {
      const data = await Promise.all(v.hits.slice(v.rendered, v.rendered + BATCH).map((h) => h.data()));
      if (v !== view) return;
      const frag = document.createDocumentFragment();
      data.forEach((d) => frag.appendChild(renderItem(d, v.terms)));
      // 新查询的第一批整体替换上一次的结果（旧结果一直留到这时，不会先清空再闪出来），之后的批次往后追加
      if (v.rendered === 0) {
        ui.list.replaceChildren(frag);
        ui.body.scrollTop = 0;
        shownQuery = v.q;
      } else {
        ui.list.appendChild(frag);
      }
      ui.list.hidden = false;
      v.rendered += data.length;
    } catch (err) {
      if (v === view) {
        if (!v.rendered) clearResults();
        setStatus(TEXT.error);
      }
      return;
    } finally {
      v.loading = false;
    }
    maybeLoadMore();
  }

  // 结果区滚到离底部不到 200px（或一批没填满一屏）时加载下一批
  function maybeLoadMore() {
    const b = ui.body;
    if (view && view.rendered < view.hits.length && b.scrollTop + b.clientHeight > b.scrollHeight - 200) renderMore(view);
  }

  function renderItem(d, terms) {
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
    highlight(titleText, meta.title || d.url, terms);
    title.appendChild(titleText);
    const excerpt = create('p', { class: 'search-excerpt', id: id + '-excerpt' });
    appendExcerpt(excerpt, d.excerpt || '');
    main.append(hit, title, excerpt);
    li.append(time, main);
    return li;
  }

  // 标题不在 Pagefind 的摘要里，按输入的关键词自己标出来（逐段 textContent，不拼 HTML）
  function highlight(el, text, terms) {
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
      if (!text) return;
      if (node.nodeName !== 'MARK') {
        el.appendChild(document.createTextNode(text));
        return;
      }
      // \u4e2d\u6587\u547d\u4e2d\u8bcd\u4f1a\u88ab\u62c6\u6210\u9010\u5b57\uff08\u9010\u8bcd\uff09\u7684 <mark>\uff0c\u4e2d\u95f4\u53ea\u9694\u7740\u96f6\u5bbd\u7a7a\u683c\uff1a\u7d27\u6328\u7740\u7684\u5e76\u6210\u4e00\u6bb5\u9ad8\u4eae\uff0c
      // \u514d\u5f97\u6bcf\u6bb5\u5404\u5e26\u5185\u8fb9\u8ddd\u548c\u5706\u89d2\uff0c\u770b\u8d77\u6765\u65ad\u6210\u51e0\u622a\u3002mark \u672b\u5c3e\u7684\u7a7a\u767d\u632a\u5230\u5916\u9762\uff0c\u82f1\u6587\u8bcd\u4e4b\u95f4\u7167\u65e7\u5206\u5f00
      const [, body, tail] = text.match(/^([\s\S]*?)(\s*)$/);
      if (body) {
        const last = el.lastChild;
        if (last && last.nodeName === 'MARK') last.textContent += body;
        else el.appendChild(create('mark', {})).textContent = body;
      }
      if (tail) el.appendChild(document.createTextNode(tail));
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
      const q = ui.input.value.trim();
      const newTab = e.metaKey || e.ctrlKey;
      if (q && q === shownQuery && !timer) {
        goFirst(newTab);
        return;
      }
      // 列表里还是上一个查询的结果（防抖还没到，或者这次查询还在路上）：等这次输入搜完、第一批画出来再跳，
      // 不跳到旧列表的第一条。还没开始的先开始
      const job = timer || q !== lastQuery ? start() : pending;
      job.then(() => {
        if (isOpen() && ui.input.value.trim() === q && shownQuery === q) goFirst(newTab);
      });
    }
  }

  function goFirst(newTab) {
    const first = resultLinks()[0];
    if (!first) return;
    if (newTab) window.open(first.href, '_blank', 'noopener');
    else location.assign(first.href);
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
    if (i === links.length - 1) await renderMore(view);
    // 等待期间新查询的结果可能已经整体换掉了列表，这时不再按旧序号移焦点
    if (!links[i].isConnected) return;
    const next = resultLinks()[i + 1];
    if (next) next.focus();
  }

  // Tab 只在弹层内循环（焦点陷阱与抽屉共用 dom.js 的 trapTab）
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Tab' && isOpen()) trapTab(e, ui.dialog, 'input, button, a[href]');
  });
  return { open, close, isOpen };
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
