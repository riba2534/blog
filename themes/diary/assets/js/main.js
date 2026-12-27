// 主题脚本入口：由 head/scripts.html 用 js.Build 打包（es2020、minify、fingerprint + SRI），defer 加载。
// 各模块在自己的 init 里检查页面上有没有对应的 DOM，没有就直接返回；不往 window 上挂全局名。
// 初始化顺序决定 JS 追加到 body 的节点顺序（进度条、返回顶部 → 灯箱弹层），与改造前一致，不要随意调换。

import { initActions } from './modules/actions.js';
import { initDrawer } from './modules/drawer.js';
import { initImmersive } from './modules/immersive.js';
import { initScroll } from './modules/scroll.js';
import { initHeader } from './modules/header.js';
import { initTocSpy } from './modules/toc-spy.js';
import { initProgress } from './modules/progress.js';
import { initLightbox } from './modules/lightbox.js';
import { initCodeCopy } from './modules/code-copy.js';
import { initComments } from './modules/comments.js';
import { initMermaid } from './modules/mermaid-loader.js';
import { initTables } from './modules/tables.js';
import { initAnchorFix } from './modules/anchor-fix.js';
import { initSkipLinks } from './modules/skip-links.js';
import { initSearch } from './modules/search.js';

const modules = [
  ['actions', initActions],
  ['drawer', initDrawer],
  ['immersive', initImmersive],
  ['scroll', initScroll],
  ['header', initHeader],
  ['toc-spy', initTocSpy],
  ['progress', initProgress],
  ['lightbox', initLightbox],
  ['code-copy', initCodeCopy],
  ['comments', initComments],
  ['mermaid', initMermaid],
  ['tables', initTables],
  ['anchor-fix', initAnchorFix],
  ['skip-links', initSkipLinks],
  ['search', initSearch],
];

// 单个模块出错不影响其他模块
for (const [name, init] of modules) {
  try {
    init();
  } catch (err) {
    console.error(`[theme] ${name} 初始化失败`, err);
  }
}
