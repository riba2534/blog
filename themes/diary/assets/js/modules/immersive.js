// 沉浸式阅读：收起左侧导航、正文居中留白，仅文章页（html.can-immersive）可用。
// 偏好存 localStorage，由 head/styles.html 的内联脚本在首帧前恢复，这里负责切换、按钮的 ARIA / title 同步，
// 以及按当前模式改写图片的 sizes（两种模式的栏宽不同，sizes 决定下载哪一档）。

import { ESC, registerAction, registerEscape } from './actions.js';

const html = document.documentElement;
const STORAGE_KEY = 'immersive-reading';

// 沉浸模式下正文图的 sizes（头图的在它自己的 data-sizes-immersive 上）：正文卡片宽 960px、栏宽 890px；
// 1021–1280px 时卡片为视口 - 320px，栏宽为视口 - 390px（layout/immersive.css）。非沉浸的那份只在模板里
const BODY_SIZES_IMMERSIVE = 'auto, (max-width: 1020px) calc(100vw - 30px), (max-width: 1280px) calc(100vw - 390px), 890px';

const templateSizes = new WeakMap(); // 模板输出的非沉浸 sizes，第一次改写前记下，退出沉浸时换回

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
  document.querySelectorAll('.post-body img.post-img[sizes], img.post-head-img[data-sizes-immersive]').forEach((img) => {
    if (!templateSizes.has(img)) templateSizes.set(img, img.getAttribute('sizes'));
    setSizes(img, on ? img.dataset.sizesImmersive || BODY_SIZES_IMMERSIVE : templateSizes.get(img));
  });
}

// 栏宽过渡会让前文逐帧重排。只在切换时找一次视口中部的正文块，文首还露着时不挪动页面。
let activePin;
function pinReadingPosition() {
  activePin?.abort();
  const body = document.querySelector('.post-body');
  const rect = body?.getBoundingClientRect();
  const mid = window.innerHeight / 2;
  if (!rect || rect.top >= 0 || rect.bottom < mid) return;
  // 长列表和折行代码块内部也会重排，优先固定当前段落、列表项或行。
  const hit = document.elementFromPoint((rect.left + rect.right) / 2, mid);
  let anchor = hit?.closest('.post-body :is(p, li, ul, ol, tr, .is-wrap .line), .post-body > *');
  // 落在段间或列表项间的空白时，取同一容器里的下一块，而不是整张列表。
  if (!anchor || anchor.matches('ul, ol')) {
    for (const block of (anchor || body).children) {
      anchor = block;
      if (block.getBoundingClientRect().bottom >= mid) break;
    }
  }
  if (!anchor) return;
  const top = anchor.getBoundingClientRect().top;
  const stream = document.getElementById('streamContainer');
  let lastScroll = window.scrollY;

  // 只在这次过渡期间监听。捕获阶段不会误收本次退出沉浸的 Esc。
  const pin = new AbortController();
  activePin = pin;
  const { signal } = pin;
  const stop = () => pin.abort();
  for (const type of ['wheel', 'touchstart', 'pointerdown', 'keydown', 'resize', 'pagehide']) {
    window.addEventListener(type, stop, { capture: true, passive: true, signal });
  }

  // 跟随实际的 padding 过渡，不写死时长；减少动态效果时只校正一帧。
  requestAnimationFrame(function adjust() {
    if (signal.aborted) return;
    // 拖动原生滚动条等操作未必触发页面上的指针事件。
    if (window.scrollY !== lastScroll) return stop();
    const delta = anchor.getBoundingClientRect().top - top;
    if (Math.abs(delta) >= 1) {
      window.scrollBy({ top: delta, behavior: 'instant' });
      lastScroll = window.scrollY;
    }
    if (stream.getAnimations().length) requestAnimationFrame(adjust);
    else stop();
  });
}

function toggle() {
  // 单栏下只保留桌面偏好，Esc 不应改写它。
  if (!html.classList.contains('can-immersive') || matchMedia('(max-width: 1020px)').matches) return;
  pinReadingPosition();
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
