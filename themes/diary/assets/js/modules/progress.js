// 阅读进度条（#reading-progress）与返回顶部：单栏布局的浮动按钮 #backToTop 由这里创建，
// 桌面三栏的 #globalBackToTop 在模板里，这里只切换它的 invisible。
// 进度条只写 transform: scaleX()（components/progress.css 对 transform 做 .15s 过渡），滚动时不触发布局。

import { requestFrame, subscribe } from './scroll.js';
import { reducedMotion } from './motion.js';
import { create } from './dom.js';

const SHOW_AFTER = 360;
const ARROW_UP =
  '<svg class="material-icons" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M4 12l1.41 1.41L11 7.83V20h2V7.83l5.58 5.59L20 12l-8-8-8 8z"/></svg>';

function scrollToTop() {
  if (reducedMotion()) {
    window.scrollTo(0, 0);
  } else {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
}

function ensureWidgets() {
  let bar = document.getElementById('reading-progress');
  if (!bar) {
    bar = create('div', { id: 'reading-progress', 'aria-hidden': 'true' });
    document.body.appendChild(bar);
  }
  let btn = document.getElementById('backToTop');
  if (!btn) {
    btn = create('button', { id: 'backToTop', title: '返回顶部', 'aria-label': '返回顶部', type: 'button' });
    btn.innerHTML = ARROW_UP;
    btn.addEventListener('click', scrollToTop);
    document.body.appendChild(btn);
  }
  return { bar, btn };
}

export function initProgress() {
  const { bar, btn } = ensureWidgets();
  const globalBtn = document.getElementById('globalBackToTop');
  const doc = document.documentElement;

  let progress = 0;
  let show = false;
  let lastProgress = null;
  let lastShow = null;

  function read() {
    const scrollTop = doc.scrollTop || document.body.scrollTop;
    const height = doc.scrollHeight - doc.clientHeight;
    const ratio = height > 0 ? scrollTop / height : 0;
    // 右缘对齐到整 CSS 像素：原来按百分比改 width 时，Chrome 绘制背景会把色条右缘吸附到整 CSS 像素，
    // scaleX 不吸附、右缘会多出一列半透明像素；这里先取整，两者逐像素一致
    const width = doc.clientWidth;
    progress = width > 0 ? Math.round(ratio * width) / width : ratio;
    show = (window.scrollY || doc.scrollTop) > SHOW_AFTER;
  }

  function write() {
    if (progress !== lastProgress) {
      lastProgress = progress;
      bar.style.transform = 'scaleX(' + progress + ')';
    }
    if (show !== lastShow) {
      lastShow = show;
      btn.classList.toggle('show', show);
      if (globalBtn) globalBtn.classList.toggle('invisible', !show);
    }
  }

  // 初始化时不当场 read()：刚插入进度条就读 scrollHeight 会强制同步布局（长文 4× CPU 下约 56ms），
  // 改为请求一帧，在第一帧的 read 阶段读取（带滚动位置恢复时进度条晚一帧填充）
  let initial = true;
  subscribe({
    read(frame) {
      if (initial || frame.scroll || frame.resize) read();
    },
    write(frame) {
      if (initial || frame.scroll || frame.resize) {
        initial = false;
        write();
      }
    },
  });
  requestFrame();
}
