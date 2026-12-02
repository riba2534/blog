// 沉浸式阅读：收起左侧导航、正文居中留白，仅文章页（html.can-immersive）可用。
// 偏好存 localStorage，由 head/styles.html 的内联脚本在首帧前恢复，这里负责切换、按钮的 ARIA / title 同步，
// 以及按当前模式改写图片的 sizes（两种模式的栏宽不同，sizes 决定下载哪一档）。

import { ESC, registerAction, registerEscape } from './actions.js';

const html = document.documentElement;
const STORAGE_KEY = 'immersive-reading';

// 正文图的 sizes，非沉浸那一份与 _markup/render-image.html 输出的一致，改动时两处一起改。
// 沉浸模式正文卡片宽 960px、栏宽 890px；1021–1280px 时卡片为视口 - 320px，栏宽为视口 - 390px（layout/immersive.css）
const BODY_SIZES = 'auto, (max-width: 1020px) calc(100vw - 30px), calc(50vw - 70px)';
const BODY_SIZES_IMMERSIVE = 'auto, (max-width: 1020px) calc(100vw - 30px), (max-width: 1280px) calc(100vw - 390px), 890px';

let headSizes = null; // 头图模板输出的非沉浸 sizes，第一次改写前记下

function syncButton() {
  const btn = document.getElementById('immersiveToggle');
  if (!btn) return;
  const on = html.classList.contains('immersive');
  btn.setAttribute('aria-pressed', on);
  btn.setAttribute('title', on ? '退出沉浸式阅读（Esc）' : '沉浸式阅读');
}

function setSizes(img, value) {
  // sizes 一变浏览器就重新选档；值相同时不写，免得白白触发一次选档
  if (value && img.getAttribute('sizes') !== value) img.setAttribute('sizes', value);
}

// 切到沉浸后栏宽变大，换上沉浸模式的 sizes，浏览器会补下更大的档，图不会被拉伸；退出时换回，已下载的大档继续用
function syncSizes() {
  const on = html.classList.contains('immersive');
  document.querySelectorAll('.post-body img.post-img[sizes]').forEach((img) => {
    setSizes(img, on ? BODY_SIZES_IMMERSIVE : BODY_SIZES);
  });
  const head = document.querySelector('img.post-head-img[data-sizes-immersive]');
  if (head) {
    if (headSizes === null) headSizes = head.getAttribute('sizes');
    setSizes(head, on ? head.dataset.sizesImmersive : headSizes);
  }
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
  syncSizes();
}

export function initImmersive() {
  registerAction('toggle-immersive', toggle);
  registerEscape(ESC.immersive, () => html.classList.contains('immersive'), toggle);
  syncButton();
  if (html.classList.contains('immersive')) syncSizes();
}
