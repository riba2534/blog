// 沉浸式阅读：收起左侧导航、正文居中留白，仅文章页（html.can-immersive）可用。
// 偏好存 localStorage，由 head/styles.html 的内联脚本在首帧前恢复，这里只负责切换与按钮的 ARIA / title 同步。

import { ESC, registerAction, registerEscape } from './actions.js';

const html = document.documentElement;
const STORAGE_KEY = 'immersive-reading';

function syncButton() {
  const btn = document.getElementById('immersiveToggle');
  if (!btn) return;
  const on = html.classList.contains('immersive');
  btn.setAttribute('aria-pressed', on);
  btn.setAttribute('title', on ? '退出沉浸式阅读（Esc）' : '沉浸式阅读');
}

function toggle() {
  if (!html.classList.contains('can-immersive')) return;
  const on = html.classList.toggle('immersive');
  try {
    localStorage.setItem(STORAGE_KEY, on ? '1' : '0');
  } catch (_) {
    // 隐私模式等场景写不进去，只影响下次恢复
  }
  syncButton();
}

export function initImmersive() {
  registerAction('toggle-immersive', toggle);
  registerEscape(ESC.immersive, () => html.classList.contains('immersive'), toggle);
  syncButton();
}
