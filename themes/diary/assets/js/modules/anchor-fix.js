// 锚点落点校正：html 设了 scroll-behavior:smooth，平滑滚动的终点在起步时就算定了；Mermaid 在图接近视口时才渲染，
// 滚动途中源码占位换成 SVG、高度改变，标题被推走，终点就对不上（含图的长文偏 60–260px，可能整个滚出视口）。
// 点页内锚点（目录、脚注等）或 hash 变化时记下目标和它在文档里的位置；滚动结束后，目标在文档里的位置变了
// 且离应停的位置（scroll-padding-top + 目标自身的 scroll-margin-top）超过 2px，就瞬时滚到位。
// 滚动期间用户自己动了（滚轮、触摸、按键、按下鼠标——拖滚动条、中键自动滚动都从这里开始）就放弃；跳转后短时间内页面没开始滚动
// （目标本来就在原位、跳转被取消）也直接放弃，免得记录留到之后用户自己的滚动，被误判成跳转结束拽回标题。
// 位置没变的不校正：前进后退恢复的滚动位置、滚不到的页尾锚点都保持原样。
// 只在有 Mermaid 的页面启用；量位置和滚动分别放在 scroll.js 同一帧的 read、write 阶段。

import { requestFrame, subscribe } from './scroll.js';

const TOLERANCE = 2;
// 不支持 scrollend 的浏览器（较早的 Safari）等这么久再校正：平滑滚动没结束时，瞬时滚动会直接把它截到终点
const FALLBACK_MS = 1000;
// 跳转后这么久（再加一帧）还没有任何 scroll 事件，说明这次跳转不会滚动，记录作废
const START_MS = 100;
// 兜底：迟迟等不到滚动结束的记录也作废
const EXPIRE_MS = 5000;

function targetOf(hash) {
  if (!hash || hash.length < 2) return null;
  try {
    return document.getElementById(decodeURIComponent(hash.slice(1)));
  } catch (_) {
    return null;
  }
}

export function initAnchorFix() {
  if (!document.querySelector('.mermaid')) return;

  const doc = document.documentElement;
  let pending = null; // { target, start, time, scrolled }
  let check = false;
  let fix = null;

  function track(target) {
    const p = { target, start: target.getBoundingClientRect().top + window.scrollY, time: performance.now(), scrolled: false };
    pending = p;
    setTimeout(() => {
      requestAnimationFrame(() => {
        if (pending === p && !p.scrolled) pending = null;
      });
    }, START_MS);
    if (!('onscrollend' in window)) {
      setTimeout(() => {
        if (pending !== p) return;
        check = true;
        requestFrame();
      }, FALLBACK_MS);
    }
  }

  // 捕获阶段：在链接的默认跳转（本次事件分发之后）开始前记下位置；抽屉等模块在冒泡阶段的处理不受影响
  document.addEventListener(
    'click',
    (event) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest('a[href^="#"]') : null;
      const target = link && targetOf(link.getAttribute('href'));
      if (target) track(target);
    },
    true
  );
  // 地址栏改 hash、脚本改 location.hash 等不经过点击的跳转；点击引起的 hashchange 已经记过
  window.addEventListener('hashchange', () => {
    const target = targetOf(location.hash);
    if (target && !(pending && pending.target === target)) track(target);
  });

  const cancel = () => {
    pending = null;
  };
  // 点目录本身的 pointerdown / mousedown 早于 click，那时还没有记录，不受影响
  for (const type of ['wheel', 'touchstart', 'keydown', 'pointerdown', 'mousedown']) {
    window.addEventListener(type, cancel, { passive: true });
  }
  window.addEventListener(
    'scroll',
    () => {
      if (pending) pending.scrolled = true;
    },
    { passive: true }
  );

  window.addEventListener('scrollend', () => {
    if (!pending) return;
    check = true;
    requestFrame();
  });

  subscribe({
    read() {
      if (!check) return;
      check = false;
      const p = pending;
      pending = null;
      if (!p || performance.now() - p.time > EXPIRE_MS) return;
      const top = p.target.getBoundingClientRect().top;
      const moved = Math.abs(top + window.scrollY - p.start) > TOLERANCE;
      const want =
        (parseFloat(getComputedStyle(doc).scrollPaddingTop) || 0) +
        (parseFloat(getComputedStyle(p.target).scrollMarginTop) || 0);
      if (moved && Math.abs(top - want) > TOLERANCE) fix = p.target;
    },
    write() {
      if (!fix) return;
      const target = fix;
      fix = null;
      target.scrollIntoView({ block: 'start', behavior: 'instant' });
    },
  });
}
