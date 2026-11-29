// 正文图片灯箱：点击或回车 / 空格放大预览，点暗区、关闭按钮或按 Esc 关闭，关闭后焦点回到原图。
// 打开时先显示已缓存的正文图，再渐进换成高清档（data-lightbox-src，或外链本身指向的图片文件）。
// 快速关掉 A 再打开 B 时，A 的大图可能晚到：每次打开递增序号，预加载完成时只认最新一次打开发起的那张。

import { ESC, registerEscape } from './actions.js';
import { create } from './dom.js';

const IMAGE_FILE = /\.(png|jpe?g|gif|webp|avif|svg)(\?|#|$)/i;
const CLOSE_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M18.3 5.71a1 1 0 0 0-1.41 0L12 10.59 7.11 5.7a1 1 0 0 0-1.41 1.42L10.59 12l-4.9 4.89a1 1 0 1 0 1.41 1.42L12 13.41l4.89 4.9a1 1 0 0 0 1.42-1.41L13.41 12l4.9-4.89a1 1 0 0 0-.01-1.4Z"/></svg>';

export function initLightbox() {
  const images = document.querySelectorAll('.post-body img:not([data-lightbox="disabled"])');
  if (!images.length) return;

  const overlay = create('div', { class: 'image-lightbox', role: 'dialog', 'aria-modal': 'true', 'aria-label': '图片预览' });
  const inner = create('div', { class: 'image-lightbox__inner' });
  const closeBtn = create('button', { class: 'image-lightbox__close', type: 'button', 'aria-label': '关闭图片预览' });
  closeBtn.innerHTML = CLOSE_ICON;
  const imgEl = create('img', { class: 'image-lightbox__img', alt: '' });
  inner.appendChild(closeBtn);
  inner.appendChild(imgEl);
  overlay.appendChild(inner);
  document.body.appendChild(overlay);

  let activeTrigger = null;
  let openSeq = 0;
  const isOpen = () => overlay.classList.contains('is-visible');

  function close() {
    overlay.classList.remove('is-visible');
    document.body.classList.remove('lightbox-open');
    imgEl.removeAttribute('src');
    if (activeTrigger) {
      activeTrigger.focus({ preventScroll: true });
      activeTrigger = null;
    }
  }

  function open(img) {
    activeTrigger = img;
    const seq = ++openSeq;
    const current = img.currentSrc || img.src;
    let hi = img.getAttribute('data-lightbox-src');
    const link = img.closest('a');
    // 仅当外链本身指向图片文件时才用它作为大图源，避免劫持普通链接（如 CC 协议徽章）
    if (!hi && link && link.href && IMAGE_FILE.test(link.href)) hi = link.href;
    imgEl.src = current;
    if (hi && hi !== current) {
      const pre = new Image();
      pre.onload = () => {
        if (seq === openSeq && isOpen()) imgEl.src = hi;
      };
      pre.src = hi;
    }
    imgEl.alt = img.alt || '';
    overlay.classList.add('is-visible');
    document.body.classList.add('lightbox-open');
    closeBtn.focus({ preventScroll: true });
  }

  function onActivate(event) {
    const target = event.currentTarget;
    if (target.dataset.lightbox === 'disabled') return;
    event.preventDefault();
    open(target);
  }

  images.forEach((img) => {
    // 套了链接、而链接不指向图片文件的图（徽章、跳转卡片）点击应当跟随链接：不绑定灯箱，标记 disabled 让光标不再显示放大镜
    const link = img.closest('a[href]');
    if (link && !IMAGE_FILE.test(link.href)) {
      img.setAttribute('data-lightbox', 'disabled');
      return;
    }
    img.addEventListener('click', onActivate);
    // alt="" 的图片只允许 role=none/presentation；要做成按钮就得有非空 alt（render-image 会把文件名式的 alt 置空）
    if (!img.getAttribute('alt')) img.setAttribute('alt', '图片');
    img.setAttribute('tabindex', '0');
    img.setAttribute('role', 'button');
    img.setAttribute('aria-label', (img.alt || '图片') + '，按回车放大预览');
    img.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        onActivate(event);
      }
    });
  });

  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) close();
  });
  closeBtn.addEventListener('click', close);
  registerEscape(ESC.lightbox, isOpen, close);
  // 焦点陷阱：dialog 内唯一可聚焦元素是关闭按钮，Tab 不允许逃逸到被遮挡的正文
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Tab' && isOpen()) {
      event.preventDefault();
      closeBtn.focus();
    }
  });
}
