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
  let createIndex;
  let pagefind = null; // 当前索引的就绪 Promise，失败时清空，下次输入或回车重试
  let attempts = 0;
  let returnFocus = null;
  let timer = 0;
  let composing = false;
  let keySeq = 0; // 等待分片时再次按键或移走焦点，以最后一次操作为准
  // 从查询开始到逐批渲染共用一个快照；换词时立即作废，不等防抖结束
  let view = null;
  let uid = 0;
  let downOnBackdrop = false;

  const ui = build(); // 弹层的各个节点
  const isOpen = () => ui.dialog.open;
  const current = (v) => v && v === view && isOpen() && v.q === ui.input.value.trim();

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

    parts.input.addEventListener('compositionstart', () => {
      composing = true;
      schedule();
    });
    parts.input.addEventListener('compositionend', () => {
      composing = false;
      schedule();
    });
    parts.input.addEventListener('input', schedule);
    dialog.addEventListener('cancel', (e) => {
      if (composing) e.preventDefault();
    });
    dialog.addEventListener('focusout', () => keySeq++);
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

  function clearResults(text) {
    view = null;
    ui.list.replaceChildren();
    ui.list.hidden = true;
    setStatus(text);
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
    if (current(view)) {
      // 保留已画好的列表和分页位置。上一次打开时没完成的请求不能再修改这次的列表
      view = { ...view, loading: null };
      if (!view.rendered || view.failed) renderMore(view);
      else maybeLoadMore();
    } else if (ui.input.value.trim()) {
      start();
    } else {
      clearResults(TEXT.idle);
      // 用户打字的同时预加载索引，有查询后由查询自己报告失败
      loadPagefind().catch(() => {
        if (isOpen() && !ui.input.value.trim()) setStatus(TEXT.error);
      });
    }
  }

  function close() {
    if (isOpen()) ui.dialog.close();
    afterClose();
  }

  function afterClose() {
    if (ui.dialog.open || !document.documentElement.classList.contains('search-open')) return;
    document.documentElement.classList.remove('search-open');
    clearTimeout(timer);
    composing = false;
    const el = returnFocus;
    returnFocus = null;
    if (el && el.isConnected && typeof el.focus === 'function') el.focus({ preventScroll: true });
  }

  // ---------- 加载 Pagefind ----------
  async function initPagefind() {
    if (!createIndex) {
      // 浏览器按 URL 记住失败的动态 import。只有模块本身没加载成功才需要换 URL
      const url = new URL(BUNDLE, location.href);
      if (++attempts > 1) url.searchParams.set('retry', attempts);
      createIndex = (await import(url.href)).createInstance;
    }
    const pf = createIndex({ excerptLength: 30 });
    try {
      // 1.6.0 的 init() 只启动初始化；空词预加载会等到索引和 WASM 可用，不下载词条分片
      await pf.preload('');
      return pf;
    } catch (err) {
      await pf.destroy(); // 初始化错误会保存在实例里，重试必须换实例
      throw err;
    }
  }

  function loadPagefind() {
    if (!pagefind) {
      pagefind = initPagefind().catch((err) => {
        pagefind = null;
        console.error('[search] 索引加载失败', err);
        throw err;
      });
    }
    return pagefind;
  }

  // ---------- 查询 ----------
  function schedule(e) {
    clearTimeout(timer);
    view = null;
    ui.list.inert = true; // 旧结果留到第一批新结果到达，避免闪烁，但不能再点击或聚焦
    if (isOpen() && !composing && !e?.isComposing) timer = setTimeout(start, DEBOUNCE_MS);
  }

  function start() {
    clearTimeout(timer);
    if (isDev || !isOpen()) return;
    const q = ui.input.value.trim();
    if (!q) return clearResults(TEXT.idle);
    if (!ui.list.childElementCount) setStatus(TEXT.loading);
    view = { q, rendered: 0 };
    renderMore(view);
  }

  // 同一批只加载一次，滚动和键盘都等这个 Promise
  function renderMore(v) {
    if (!current(v) || v.rendered === v.hits?.length) return;
    if (!v.loading) {
      v.loading = loadBatch(v).finally(() => {
        v.loading = null;
        if (current(v) && !v.failed) maybeLoadMore();
      });
    }
    return v.loading;
  }

  async function loadBatch(v) {
    let pf;
    try {
      if (!v.hits) {
        pf = await loadPagefind();
        if (!current(v)) return;
        const { results } = await pf.search(v.q);
        if (!current(v)) return;
        // 词条分片下载失败也可能返回零命中，不缓存空结果，允许原词回车重试
        if (!results.length) return clearResults(TEXT.empty(v.q));
        v.hits = results;
        v.terms = v.q.split(/\s+/).sort((a, b) => b.length - a.length);
        setStatus(TEXT.found(results.length));
      }
      const data = await Promise.all(v.hits.slice(v.rendered, v.rendered + BATCH).map((h) => h.data()));
      if (!current(v)) return;
      const frag = document.createDocumentFragment();
      data.forEach((d) => frag.appendChild(renderItem(d, v.terms)));
      if (v.failed) setStatus(TEXT.found(v.hits.length));
      if (!v.rendered) {
        ui.list.replaceChildren(frag);
        ui.list.hidden = false;
        ui.list.inert = false;
        ui.body.scrollTop = 0;
      } else {
        ui.list.appendChild(frag);
      }
      v.rendered += data.length;
      v.failed = false;
    } catch {
      if (!current(v)) return;
      if (v.rendered) {
        v.failed = true; // 后续分片失败保留已显示的结果，下次从同一批继续
        setStatus(TEXT.error);
      } else {
        clearResults(TEXT.error);
        // 查询本身抛错可能是工作线程已退出。详情分片失败则只需重试分片
        if (pf && !v.hits) {
          pagefind = null;
          await pf.destroy();
        }
      }
    }
  }

  // 结果区滚到离底部不到 200px（或一批没填满一屏）时加载下一批
  function maybeLoadMore() {
    const b = ui.body;
    if (current(view) && b.clientHeight && b.scrollTop + b.clientHeight > b.scrollHeight - 200) renderMore(view);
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
      // 中文命中词会被拆成逐字（逐词）的 <mark>，中间只隔着零宽空格：紧挨着的并成一段高亮，
      // 免得每段各带内边距和圆角，看起来断成几截。mark 末尾的空白挪到外面，英文词之间照旧分开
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

  async function onInputKey(e) {
    const id = ++keySeq;
    if (composing || e.isComposing || e.keyCode === 229) return; // 选词中方向键和回车归输入法
    if (e.key === 'ArrowDown' && current(view) && view.rendered) {
      e.preventDefault();
      resultLinks()[0].focus();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      // 防抖未到或上次查询失败就立即开始；在途查询复用第一批，后续分片失败则重试该批
      if (!current(view)) start();
      const v = view;
      if (!v) return;
      if (!v.rendered || v.failed) await renderMore(v);
      if (!current(v) || v.failed || id !== keySeq || document.activeElement !== ui.input) return;
      const first = resultLinks()[0];
      if (e.metaKey || e.ctrlKey) window.open(first.href, '_blank', 'noopener');
      else location.assign(first.href);
    }
  }

  async function onListKey(e) {
    const id = ++keySeq;
    const v = view;
    if (!current(v) || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
    const links = resultLinks();
    const i = links.indexOf(document.activeElement);
    if (i < 0) return;
    e.preventDefault();
    if (e.key === 'ArrowUp') {
      (i === 0 ? ui.input : links[i - 1]).focus();
      return;
    }
    if (i === links.length - 1) await renderMore(v);
    if (!current(v) || id !== keySeq || document.activeElement !== links[i]) return;
    resultLinks()[i + 1]?.focus();
  }

  // Tab 只在弹层内循环（焦点陷阱与抽屉共用 dom.js 的 trapTab）
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Tab' && isOpen()) trapTab(e, ui.dialog, ui.list.inert ? 'input, button' : 'input, button, a[href]');
  });
  return { open, close, isOpen };
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
