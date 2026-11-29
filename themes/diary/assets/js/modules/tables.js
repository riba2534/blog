// 宽表格的键盘可达性：只有内容宽于容器、需要横向滚动的 .table-wrapper 才设为可聚焦的 region，
// 键盘用户聚焦后可以用方向键滚动，读屏会念出「表格，可横向滚动」。
// 不滚动的表格保持普通元素，不进 Tab 顺序（a11y.css 对 [tabindex] 统一设了手型光标）。

function sync(wrapper) {
  const scrollable = wrapper.scrollWidth > wrapper.clientWidth + 1;
  if (scrollable) {
    wrapper.setAttribute('tabindex', '0');
    wrapper.setAttribute('role', 'region');
    wrapper.setAttribute('aria-label', '表格，可横向滚动');
  } else {
    wrapper.removeAttribute('tabindex');
    wrapper.removeAttribute('role');
    wrapper.removeAttribute('aria-label');
  }
}

export function initTables() {
  const wrappers = document.querySelectorAll('.post-body .table-wrapper');
  if (!wrappers.length) return;
  wrappers.forEach(sync);
  if ('ResizeObserver' in window) {
    // 视口变化（旋转、调整窗口）会改变是否需要横滚
    const ro = new ResizeObserver((entries) => entries.forEach((e) => sync(e.target)));
    wrappers.forEach((w) => ro.observe(w));
  }
}
