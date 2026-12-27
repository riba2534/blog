// 移动端顶部：站点标题块（#pageHead）随滚动视差下移并淡出，滚过标题块后导航栏背景与标题淡入。
// 切换单双栏时标题块和导航栏高度也会变，窗口尺寸变化时重新判断。

import { subscribe } from './scroll.js';
import { reducedMotion } from './motion.js';

// 视差淡出的距离：滚过这段之后标题块完全透明
const FADE_DISTANCE = 300;

export function initHeader() {
  const pageHead = document.getElementById('pageHead');
  const navBar = document.getElementById('navBar');
  if (!pageHead || !navBar) return;

  let showTitle, lastY;
  subscribe({
    read(frame) {
      if (frame.scroll || frame.resize) {
        const height = pageHead.offsetHeight;
        showTitle = height > 0 && frame.y >= height - navBar.offsetHeight * 0.8;
      }
    },
    write(frame) {
      if (!frame.scroll && !frame.resize) return;
      navBar.classList.toggle('has-title', showTitle);

      // 完全透明后不再写视差，且链接不能再响应点击和 Tab。关闭动效时还原标题块。
      const y = reducedMotion() ? 0 : Math.min(frame.y, FADE_DISTANCE);
      if (y === lastY) return;
      lastY = y;
      pageHead.style.transform = y ? 'translateZ(0px) translateY(' + 0.3 * y + 'px)' : '';
      pageHead.style.opacity = 1 - y / FADE_DISTANCE;
      pageHead.inert = y === FADE_DISTANCE;
    },
  });
}
