// 移动端顶部：站点标题块（#pageHead）随滚动视差下移并淡出，滚过标题块后导航栏背景与标题淡入。
// 只在滚动时更新（页面加载时不写），与改造前的行为一致。

import { subscribe } from './scroll.js';
import { reducedMotion } from './motion.js';

// 视差淡出的距离：滚过这段之后标题块完全透明
const FADE_DISTANCE = 300;

export function initHeader() {
  const pageHead = document.getElementById('pageHead');
  const navBar = document.getElementById('navBar');
  const navBackground = document.getElementById('navBackground');
  const navTitle = document.getElementById('navTitle');

  let pageHeadHeight = 1;
  let navBarHeight = 1;
  let lastNavShown = null;
  // 上一次写入视差时的 scrollY；null 表示还没写过
  let lastParallaxY = null;

  subscribe({
    read(frame) {
      if (!frame.scroll) return;
      pageHeadHeight = (pageHead && pageHead.offsetHeight) || 1;
      navBarHeight = (navBar && navBar.offsetHeight) || 1;
    },
    write(frame) {
      if (!frame.scroll) return;
      const y = frame.y;

      // 标题块完全透明（滚过 FADE_DISTANCE）后已经看不见，上一次写入时也已透明的话就不再写视差
      const hidden = y >= FADE_DISTANCE && lastParallaxY !== null && lastParallaxY >= FADE_DISTANCE;
      if (pageHead && !reducedMotion() && !hidden) {
        pageHead.style.transform = 'translateZ(0px) translateY(' + 0.3 * y + 'px)';
        pageHead.style.opacity = 1 - Math.min(y / FADE_DISTANCE, 1);
        lastParallaxY = y;
      }

      if (navBar && navBackground && navTitle) {
        const navShown = y >= pageHeadHeight - navBarHeight * 0.8;
        if (navShown !== lastNavShown) {
          lastNavShown = navShown;
          navBackground.style.opacity = navShown ? 1 : 0;
          navTitle.style.opacity = navShown ? 1 : 0;
        }
      }
    },
  });
}
