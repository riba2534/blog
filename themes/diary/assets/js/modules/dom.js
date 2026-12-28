// 组字期间快捷键交给输入法；部分浏览器只给出 keyCode 229。
export function isComposing(event) {
  return event.isComposing || event.keyCode === 229;
}

// 创建元素并按顺序设置属性（属性值原样交给 setAttribute）
export function create(tag, attrs) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

// 焦点陷阱（在 Tab 的 keydown 里调用）：Tab / Shift+Tab 只在 container 内可见的可聚焦元素（selector）之间循环，
// 焦点在容器外时拉回来。没有 client rect 的元素（display:none 的收起子菜单等）自然被排除
export function trapTab(event, container, selector) {
  const items = Array.from(container.querySelectorAll(selector)).filter((el) => el.getClientRects().length);
  if (!items.length) return;
  const first = items[0];
  const last = items[items.length - 1];
  const active = document.activeElement;
  const inside = container.contains(active);
  if (event.shiftKey ? active === first || !inside : active === last || !inside) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  }
}
