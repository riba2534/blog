// 宽表格的键盘可达性：只有内容宽于容器、需要横向滚动的 .table-wrapper 才设为可聚焦的 region，
// 键盘用户聚焦后可以用方向键滚动，读屏会念出「表格，可横向滚动」。
// 不滚动的表格保持普通元素，不进 Tab 顺序（a11y.css 对 [tabindex] 统一设了手型光标）。
// 另外给首列的短标签和过长的行内代码打标记（见 markCells），在判断是否需要横滚之前完成。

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

// 首列多是「执行环境」「补丁」这类短标签，表格一挤就被拆成一字一行。连续汉字不超过 LABEL_RUN 个的首列单元格
// 标上 is-label，由 base/prose.css 按词不拆（keep-all）；整句式的首列（如「命令输出走旁路，只推给展开该行的客户端」）
// 照常逐字换行，免得首列被撑宽、原本放得下的表格出现横向滚动
// 超过 LONG_CODE 个字符的行内代码（长参数名、域名、JSON 片段）标上 is-long，允许任意位置断行：不可断的长代码会把所在列撑宽、
// 挤窄别的列或让表格比正文栏宽。短标识符（list_threads 之类）保持完整，全部放开会被表格压成「list_/thre/ads」
const LABEL_RUN = 6;
const LONG_CODE = 16;
const CJK_RUN = /[\u3400-\u9fff\uf900-\ufaff]+/g;

function markCells(wrapper) {
  for (const cell of wrapper.querySelectorAll(':scope > table > tbody > tr > td:first-child')) {
    const runs = cell.textContent.match(CJK_RUN);
    if (runs && runs.every((r) => r.length <= LABEL_RUN) && runs.some((r) => r.length > 1)) cell.classList.add('is-label');
  }
  for (const code of wrapper.querySelectorAll('code')) {
    if (code.textContent.length > LONG_CODE) code.classList.add('is-long');
  }
}

export function initTables() {
  const wrappers = document.querySelectorAll('.post-body .table-wrapper');
  if (!wrappers.length) return;
  wrappers.forEach(markCells);
  wrappers.forEach(sync);
  if ('ResizeObserver' in window) {
    // 视口变化（旋转、调整窗口）会改变是否需要横滚
    const ro = new ResizeObserver((entries) => entries.forEach((e) => sync(e.target)));
    wrappers.forEach((w) => ro.observe(w));
  }
}
