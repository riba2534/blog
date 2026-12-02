// Mermaid 按需渲染：页面有图时才观察，图进入视口前约 800px 才动态 import Mermaid，并只渲染进入范围的这一批节点。
// 配置与改造前相同（默认主题，只关掉 startOnLoad）。是否启用由 hugo.toml 的 enableMermaid 经 @params 注入。

import * as params from '@params';

// npm 包 mermaid 的 dist/mermaid.esm.min.mjs 与 dist/chunks/mermaid.esm.min/ 原样放在 static/vendor/mermaid/<版本>/，
// 同源加载（jsDelivr 在中国移动网络下被重置），chunk 之间是相对 import，按图表类型只加载用到的 chunk；升级时换版本目录
const MODULE_SRC = '/vendor/mermaid/11.16.0/mermaid.esm.min.mjs';
const ROOT_MARGIN = '800px';
// 与 base/prose.css 里移动端 .mermaid.is-wide svg 的 min-width 一致：原生宽度超过它的图才在窄屏保持可读尺寸并横向滚动
const WIDE = 640;

// 显示比例（渲染尺寸 ÷ viewBox 尺寸，宽高取小）低于它的图可以点开灯箱按原生尺寸查看：
// 桌面正文栏 650px 时，1500px 宽的流程图字号只剩 7px 左右
const ZOOM_BELOW = 0.75;
let zoomObserver = null;

// 按当前渲染尺寸给 .mermaid 容器加上或撤掉放大入口（按钮语义、键盘可达；点击和回车由 lightbox.js 的 zoom-diagram 动作处理）。
// 窗口尺寸、沉浸模式改变栏宽后比例会变，所以用 ResizeObserver 跟踪，回调里的 contentRect 是现成的布局结果，不额外触发布局
function updateZoomable(svg, rect) {
  const node = svg.closest('.mermaid');
  const box = svg.viewBox && svg.viewBox.baseVal;
  if (!node || !box || !box.width || !box.height || !rect.width) return;
  const zoomable = Math.min(rect.width / box.width, rect.height / box.height) < ZOOM_BELOW;
  if (zoomable === node.hasAttribute('data-zoomable')) return;
  if (zoomable) {
    node.setAttribute('data-zoomable', '');
    node.setAttribute('data-action', 'zoom-diagram');
    node.setAttribute('tabindex', '0');
    node.setAttribute('role', 'button');
    node.setAttribute('aria-label', '图表，按回车放大查看');
  } else {
    for (const name of ['data-zoomable', 'data-action', 'tabindex', 'role', 'aria-label']) node.removeAttribute(name);
  }
}

function watchZoom(svg) {
  if (!('ResizeObserver' in window)) return;
  if (!zoomObserver) {
    zoomObserver = new ResizeObserver((entries) => {
      for (const entry of entries) updateZoomable(entry.target, entry.contentRect);
    });
  }
  zoomObserver.observe(svg);
}

// 每张图写入页面后立即（首次绘制前）按原生宽度打标记：Mermaid 输出的 svg 带 viewBox，没有时退回内联的 max-width。
// 作为 mermaid.run 的 postRenderCallback 调用，参数是刚插入的 svg 的 id
function markWide(id) {
  const svg = document.getElementById(id);
  const node = svg && svg.closest('.mermaid');
  if (!node) return;
  const box = svg.viewBox && svg.viewBox.baseVal;
  const width = (box && box.width) || parseFloat(svg.style.maxWidth) || 0;
  node.classList.toggle('is-wide', width > WIDE);
  watchZoom(svg);
}

// 用变量传入 import()，打包器不会尝试把 static/ 下的模块打进 bundle
const importRemote = (url) => import(url);

export function initMermaid() {
  if (!params.enableMermaid) return;
  const nodes = document.querySelectorAll('.mermaid');
  if (!nodes.length) return;

  let ready = null;
  let queue = Promise.resolve();
  const pending = [];

  const load = () => {
    if (!ready) {
      ready = importRemote(MODULE_SRC).then(({ default: mermaid }) => {
        mermaid.initialize({ startOnLoad: false });
        return mermaid;
      });
    }
    return ready;
  };

  // 渲染串行进行，后进入范围的图排在前一批之后
  const flush = () => {
    queue = queue
      .then(load)
      .then((mermaid) => {
        const batch = pending.splice(0);
        return batch.length ? mermaid.run({ nodes: batch, postRenderCallback: markWide }) : undefined;
      })
      .catch((err) => console.error('Mermaid 渲染失败', err));
  };

  if (!('IntersectionObserver' in window)) {
    pending.push(...nodes);
    flush();
    return;
  }
  const observer = new IntersectionObserver(
    (entries) => {
      let added = false;
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        observer.unobserve(entry.target);
        pending.push(entry.target);
        added = true;
      }
      if (added) flush();
    },
    { rootMargin: ROOT_MARGIN }
  );
  nodes.forEach((node) => observer.observe(node));
}
