// 目录高亮。标题的 offsetTop ≤ scrollY + scroll-padding-top（或已滚到页面底部）即为「已读」，
// 已读标题的目录链接加 .toc-active（已读集合，做进度感），最后一个已读标题（一个都没有时取第一个）的链接加 .toc-current（我在哪）。
// 只在滚动时更新（已有当前项后，标题位置变化也补算一次），当前标题没变就整帧跳过。
// 性能：标题位置缓存起来，只在 load、resize 和正文尺寸变化（懒加载图片、Mermaid 渲染、沉浸模式改变栏宽）后重算；
// 状态变化时只改已读状态变了的链接和「上一个」「当前」两组链接。
// 当前项变化后的下一帧把它滚到目录容器中间（读布局放在那一帧的 read 阶段，不和本帧的写入交替）。

import { requestFrame, subscribe } from './scroll.js';

const HEADINGS = '.post-body h1, .post-body h2, .post-body h3, .post-body h4, .post-body h5, .post-body h6';

// 只滚动目录自身的滚动容器：桌面端是 .toc-content（overflow:auto），旧版规则下是 .toc 本身，按谁真正可滚动来选。
// 不能用 scrollIntoView：它会连带滚动所有可滚祖先，把移动端抽屉（overflow:hidden）的菜单顶部滚出可视区且用户无法复原
function centerTarget(link) {
  const box = [link.closest('.toc-content'), link.closest('.toc')].find((c) => c && c.scrollHeight > c.clientHeight);
  if (!box) return null;
  const delta = link.getBoundingClientRect().top - box.getBoundingClientRect().top;
  return { box, top: Math.max(0, box.scrollTop + delta - (box.clientHeight - link.offsetHeight) / 2) };
}

export function initTocSpy() {
  const sections = [];
  for (const heading of document.querySelectorAll(HEADINGS)) {
    const id = heading.getAttribute('id');
    if (!id) continue;
    // 目录链接带 nav-<id> 类，桌面右栏和移动端抽屉各一份。
    // 目录只收 h1–h4，没有目录链接的标题（h5/h6）跳过，读到这些小节时当前项仍停在它所属的上级标题
    const links = Array.from(document.getElementsByClassName('nav-' + id));
    if (!links.length) continue;
    sections.push({ heading, id, top: 0, read: false, links });
  }
  if (!sections.length) return;

  const doc = document.documentElement;
  let dirty = true;
  let currentId = null; // 已应用到 DOM 的当前标题 id
  let current = null; // 已应用到 DOM 的当前标题
  let nextReads = null; // read 阶段算出、待 write 阶段应用的已读状态
  let next = null;
  let centerPending = false;
  let centers = [];
  // 锚点跳转让出的顶部空间（移动端吸顶导航的 scroll-padding-top，桌面为 0），随位置缓存一起重读
  let pad = 0;

  // 布局变了但之后没有滚动时（减少动态效果下瞬时跳转后 Mermaid 才渲染、锚点校正的瞬时滚动等），
  // 已有高亮会停在旧位置算出的那一节：已经有当前项时补一帧重算。还没有当前项（页面刚加载、没滚动过）时不补，
  // 不会凭空给第一项加高亮
  const markDirty = () => {
    dirty = true;
    if (current) requestFrame();
  };
  window.addEventListener('load', markDirty);
  window.addEventListener('resize', markDirty, { passive: true });
  if ('ResizeObserver' in window) {
    const ro = new ResizeObserver(markDirty);
    ro.observe(document.body);
    const body = sections[0].heading.closest('.post-body');
    if (body) ro.observe(body);
  }

  subscribe({
    read(frame) {
      if (centerPending) {
        centerPending = false;
        centers = current ? current.links.map(centerTarget).filter(Boolean) : [];
      }
      if (!frame.scroll && !(dirty && current)) return;

      if (dirty) {
        dirty = false;
        for (const s of sections) s.top = s.heading.offsetTop;
        pad = parseFloat(getComputedStyle(doc).scrollPaddingTop) || 0;
      }

      const currentTop = frame.y;
      const currentBottom = currentTop + (window.innerHeight || doc.clientHeight);
      const body = document.body;
      const pageBottom = Math.max(
        doc.scrollHeight,
        doc.offsetHeight,
        doc.clientHeight,
        body.scrollHeight,
        body.offsetHeight,
        body.clientHeight
      );
      const reachedBottom = currentBottom >= pageBottom;

      let active = sections[0];
      const reads = sections.map((s) => {
        // 锚点跳转后标题停在视口顶下 pad 处，算作已读；+1 吸收 offsetTop 取整与滚动位置的亚像素误差
        const read = reachedBottom || currentTop + pad + 1 >= s.top;
        if (read) active = s;
        return read;
      });
      if (active.id === currentId) return;
      next = active;
      nextReads = reads;
    },
    write() {
      if (!next) {
        for (const { box, top } of centers) box.scrollTop = top;
        centers = [];
        return;
      }
      // 当前项又变了：上一项的居中作废，下一帧改为居中新的当前项
      centers = [];
      sections.forEach((s, i) => {
        const read = nextReads[i];
        if (read === s.read) return;
        s.read = read;
        for (const link of s.links) link.classList.toggle('toc-active', read);
      });
      if (current) for (const link of current.links) link.classList.remove('toc-current');
      for (const link of next.links) link.classList.add('toc-current');
      current = next;
      currentId = next.id;
      next = null;
      nextReads = null;
      centerPending = true;
      requestFrame();
    },
  });
}
