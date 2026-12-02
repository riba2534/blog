// 正文图片灯箱：点击或回车 / 空格放大预览，点暗区、关闭按钮或按 Esc 关闭，关闭后焦点回到原图。
// 打开时先显示已缓存的正文图，再渐进换成高清档（data-lightbox-src，或外链本身指向的图片文件）。
// 快速关掉 A 再打开 B 时，A 的大图可能晚到：每次打开递增序号，预加载完成时只认最新一次打开发起的那张。
// Mermaid 宽图（mermaid.js 给缩得太小的图加 data-action="zoom-diagram"）也用这个灯箱：放进 SVG 的克隆，按 viewBox 原生尺寸显示，
// 遮罩直接进入触屏放大时的可滚动状态（is-zoomed），关闭时移除克隆。

import { ESC, registerAction, registerEscape } from './actions.js';
import { create } from './dom.js';

const IMAGE_FILE = /\.(png|jpe?g|gif|webp|avif|svg)(\?|#|$)/i;
const CLONE_SUFFIX = '-zoom';
const CLOSE_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M18.3 5.71a1 1 0 0 0-1.41 0L12 10.59 7.11 5.7a1 1 0 0 0-1.41 1.42L10.59 12l-4.9 4.89a1 1 0 1 0 1.41 1.42L12 13.41l4.89 4.9a1 1 0 0 0 1.42-1.41L13.41 12l4.9-4.89a1 1 0 0 0-.01-1.4Z"/></svg>';

// Mermaid 的 <style> 用 #图id 限定作用域，箭头 marker 用 url(#图id_…) 引用：克隆原样放进页面会出现重复 id，
// 只改根节点 id 又会丢样式和箭头。这里把图 id 连同所有引用整体加后缀；不带图 id 前缀的 id（时序图的 actorN 等）也加后缀去重
function cloneDiagram(svg, box) {
  let html = svg.outerHTML;
  if (svg.id) {
    const newId = svg.id + CLONE_SUFFIX;
    html = html
      .split(svg.id)
      .join(newId)
      .replace(/(\sid="|url\(#|href="#)([^")]+)/g, (m, prefix, ref) =>
        ref.includes(newId) ? m : prefix + ref + CLONE_SUFFIX
      );
  }
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  const clone = tpl.content.firstElementChild;
  clone.setAttribute('width', box.width);
  clone.setAttribute('height', box.height);
  clone.style.maxWidth = 'none';
  return clone;
}

export function initLightbox() {
  const images = document.querySelectorAll('.post-body img:not([data-lightbox="disabled"])');
  if (!images.length && !document.querySelector('.post-body .mermaid')) return;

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
  let diagram = null;
  const isOpen = () => overlay.classList.contains('is-visible');

  // 触屏放大：宽幅图在手机上按屏宽缩小后字只有几像素，灯箱里点一下图片切换到原图像素尺寸，
  // 灯箱自身变成滚动容器，手指拖动平移；再点一下图片恢复适配屏幕，点暗区或关闭按钮照常关闭。
  // 只在无悬停的触屏设备上生效，桌面点图片仍然什么都不做
  const touchOnly = window.matchMedia('(hover: none)');

  function unzoom() {
    overlay.classList.remove('is-zoomed');
    imgEl.style.removeProperty('width');
  }

  function toggleZoom(event) {
    if (!touchOnly.matches) return;
    if (overlay.classList.contains('is-zoomed')) {
      unzoom();
      return;
    }
    // 原图宽度取正文图的 width 属性（render-image 按原图像素输出），高清档还没换上时放大尺寸也不会跳变
    const fitW = imgEl.clientWidth;
    const zoomW = parseInt(activeTrigger && activeTrigger.getAttribute('width'), 10) || imgEl.naturalWidth;
    if (!fitW || zoomW <= fitW * 1.2) return;
    // 放大后让手指点到的位置仍停在手指下
    const rect = imgEl.getBoundingClientRect();
    const rx = (event.clientX - rect.left) / rect.width;
    const ry = (event.clientY - rect.top) / rect.height;
    imgEl.style.width = zoomW + 'px';
    overlay.classList.add('is-zoomed');
    const zr = imgEl.getBoundingClientRect();
    overlay.scrollLeft += zr.left + rx * zr.width - event.clientX;
    overlay.scrollTop += zr.top + ry * zr.height - event.clientY;
  }

  function close() {
    unzoom();
    if (diagram) {
      diagram.remove();
      diagram = null;
      imgEl.hidden = false;
      overlay.removeAttribute('tabindex');
    }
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
    // 外链指向图片文件时用它作为大图源；链接不指向图片文件的图（如 CC 协议徽章）在下面绑定时就跳过了
    const link = img.closest('a[href]');
    if (!hi && link) hi = link.href;
    imgEl.src = current;
    if (hi && hi !== current) {
      const pre = new Image();
      pre.onload = () => {
        if (seq === openSeq && isOpen()) imgEl.src = hi;
      };
      pre.src = hi;
    }
    imgEl.alt = img.alt || '';
    overlay.setAttribute('aria-label', '图片预览');
    overlay.classList.add('is-visible');
    document.body.classList.add('lightbox-open');
    closeBtn.focus({ preventScroll: true });
  }

  function openDiagram(node) {
    const svg = node.querySelector('svg');
    const box = svg && svg.viewBox && svg.viewBox.baseVal;
    if (!box || !box.width || !box.height) return;
    activeTrigger = node;
    ++openSeq;
    diagram = create('div', { class: 'image-lightbox__diagram' });
    diagram.appendChild(cloneDiagram(svg, box));
    imgEl.hidden = true;
    inner.appendChild(diagram);
    overlay.setAttribute('aria-label', '图表预览');
    overlay.classList.add('is-visible', 'is-zoomed');
    overlay.scrollTo(0, 0);
    document.body.classList.add('lightbox-open');
    // 焦点放在可滚动的遮罩上，方向键、翻页键直接滚动图表（放大态的关闭按钮是 fixed，焦点在它上面时方向键滚不动遮罩）
    overlay.setAttribute('tabindex', '-1');
    overlay.focus({ preventScroll: true });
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
  imgEl.addEventListener('click', toggleZoom);
  closeBtn.addEventListener('click', close);
  registerAction('zoom-diagram', openDiagram);
  registerEscape(ESC.lightbox, isOpen, close);
  // 焦点陷阱：dialog 内唯一可聚焦元素是关闭按钮，Tab 不允许逃逸到被遮挡的正文；
  // 看图表时在关闭按钮和可滚动的遮罩之间切换
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Tab' && isOpen()) {
      event.preventDefault();
      if (diagram && document.activeElement === closeBtn) overlay.focus({ preventScroll: true });
      else closeBtn.focus();
    }
  });
}
