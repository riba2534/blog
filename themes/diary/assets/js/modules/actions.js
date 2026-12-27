// data-action 事件委托与 Esc 分层处理。
// 模板里的交互钩子写成 data-action="动作名"，各模块用 registerAction 登记处理函数，这里在 document 上统一分发。
// 键盘：原生 <button> 的回车 / 空格由浏览器转成 click；role="button" 的 div（子菜单、抽屉遮罩）
// 在这里把回车 / 空格转成同一个动作，并阻止默认行为，与改造前的内联 onkeydown 一致。

const handlers = new Map();
const escapeLayers = [];

// Esc 只处理最上面打开的一层，数字越小越靠上：搜索弹层 → 灯箱 → 抽屉 → 沉浸模式
export const ESC = { search: 5, lightbox: 10, drawer: 20, immersive: 30 };

export function registerAction(name, handler) {
  handlers.set(name, handler);
}

export function registerEscape(priority, isOpen, close) {
  escapeLayers.push({ priority, isOpen, close });
  escapeLayers.sort((a, b) => a.priority - b.priority);
}

function actionTarget(event) {
  return event.target instanceof Element ? event.target.closest('[data-action]') : null;
}

function run(el, event) {
  const handler = handlers.get(el.dataset.action);
  if (handler) handler(el, event);
}

function onClick(event) {
  const el = actionTarget(event);
  if (el) run(el, event);
}

function onKeydown(event) {
  // 输入法选词时，Esc、回车、空格都交给输入法。
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key === 'Escape') {
    const layer = escapeLayers.find((l) => l.isOpen());
    if (layer) layer.close();
    return;
  }
  if (event.key !== 'Enter' && event.key !== ' ') return;
  const el = actionTarget(event);
  if (!el || el.tagName === 'BUTTON') return;
  event.preventDefault();
  run(el, event);
}

export function initActions() {
  document.addEventListener('click', onClick);
  document.addEventListener('keydown', onKeydown);
}
