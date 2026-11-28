// 创建元素并按顺序设置属性（属性值原样交给 setAttribute）
export function create(tag, attrs) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}
