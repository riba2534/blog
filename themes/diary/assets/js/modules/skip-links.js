// 桌面端的「跳到文章目录」「跳到导航」（baseof.html 里带 data-action="skip-to" 的 .skip-link）。
// 目标是右栏 #extraContainer、侧栏 #sideContainer，本身不可聚焦：只靠 #hash 跳转时焦点留在 body 上，
// 下一次 Tab 虽然会进到目标里，读屏器却不会跟过去。这里临时给目标加 tabindex=-1 再 focus，失焦后摘掉。
// 两个目标都是 fixed 的侧栏，不需要滚动，也不改地址栏的 hash；回车由 actions.js 转成同一个动作。

import { registerAction } from './actions.js';

function skipTo(link, event) {
  const target = document.getElementById(link.getAttribute('href').slice(1));
  if (!target) return;
  event.preventDefault();
  if (!target.hasAttribute('tabindex')) {
    target.setAttribute('tabindex', '-1');
    target.addEventListener('blur', () => target.removeAttribute('tabindex'), { once: true });
  }
  target.focus();
}

export function initSkipLinks() {
  registerAction('skip-to', skipTo);
}
