// Mermaid 按需渲染：页面有图时才观察，图进入视口前约 800px 才动态 import Mermaid，并只渲染进入范围的这一批节点。
// 配置与改造前相同（默认主题，只关掉 startOnLoad）。是否启用由 hugo.toml 的 enableMermaid 经 @params 注入。

import * as params from '@params';

const MODULE_SRC = 'https://cdn.jsdelivr.net/npm/mermaid@11.16.0/dist/mermaid.esm.min.mjs';
const ROOT_MARGIN = '800px';

// 用变量传入 import()，打包器不会尝试解析远程模块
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
        return batch.length ? mermaid.run({ nodes: batch }) : undefined;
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
