// 加载器随主脚本运行，按实际 DOM 观察代码块和手写容器。首张图靠近视口时才下载两个入口。
import * as params from '@params';

// npm 包 mermaid 的 dist/mermaid.esm.min.mjs 和相对导入的 chunks/mermaid.esm.min/ 同源托管；升级时换版本目录。
const MODULE_SRC = '/vendor/mermaid/11.16.0/mermaid.esm.min.mjs';
const ROOT_MARGIN = '800px';

async function loadVendor(url) {
  const { default: api } = await import(url);
  // 本体自带 window.load 监听，不能等处理器下载完才关闭整页自动渲染。
  api.startOnLoad = false;
  return api;
}

export function initMermaid() {
  if (!params.enableMermaid) return;
  const nodes = document.querySelectorAll('.mermaid');
  if (!nodes.length) return;

  const pending = new Set();
  let observer;
  let render;
  let retries = 0;
  let running = false;
  let retryRequested = false;

  async function flush() {
    if (running) {
      // 导入中网络恢复或又有图进入：若本次失败，合并这些信号再试一次。
      retryRequested = !render;
      return;
    }
    running = true;
    if (!render) {
      window.addEventListener('online', flush);
      do {
        retryRequested = false;
        try {
          // 浏览器可能按 URL 缓存失败的 import，重试时两个入口都换 URL。
          const suffix = retries ? `?retry=${retries}` : '';
          const [{ createRenderer }, api] = await Promise.all([
            import(params.mermaidSrc + suffix),
            loadVendor(MODULE_SRC + suffix),
          ]);
          render = createRenderer(api);
          window.removeEventListener('online', flush);
        } catch (err) {
          retries++;
          console.error('Mermaid 加载失败', err);
        }
      } while (!render && retryRequested);
    }
    // 加载失败的节点保留在集合中并继续观察；渲染期间新进入的图排在下一批。
    while (render && pending.size) {
      const batch = [...pending];
      pending.clear();
      for (const node of batch) observer?.unobserve(node);
      await render(batch);
    }
    running = false;
  }

  if (!('IntersectionObserver' in window)) {
    for (const node of nodes) pending.add(node);
    flush();
    return;
  }
  observer = new IntersectionObserver(
    (entries) => {
      const visible = entries.filter((entry) => entry.isIntersecting);
      for (const entry of visible) pending.add(entry.target);
      if (visible.length) flush();
    },
    { rootMargin: ROOT_MARGIN }
  );
  nodes.forEach((node) => observer.observe(node));
}
