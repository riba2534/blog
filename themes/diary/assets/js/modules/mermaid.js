// 按需加载的图表处理器：由 mermaid-loader.js 在首张图靠近视口时与 Mermaid 本体并行导入。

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
  if (zoomable === node.hasAttribute('data-action')) return;
  if (zoomable) {
    node.setAttribute('data-action', 'zoom-diagram');
    node.setAttribute('tabindex', '0');
    node.setAttribute('role', 'button');
    node.setAttribute('aria-label', '图表，按回车放大查看');
  } else {
    for (const name of ['data-action', 'tabindex', 'role', 'aria-label']) node.removeAttribute(name);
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

export function createRenderer(mermaid) {
  mermaid.initialize({ startOnLoad: false });
  return async (nodes) => {
    // run 会逐图处理并在批末抛出语法错误，不重试该批，也不影响下一批。
    try {
      await mermaid.run({ nodes, postRenderCallback: markWide });
    } catch (err) {
      console.error('Mermaid 渲染失败', err);
    }
  };
}
