// 「减少动态效果」偏好：每次调用时实时读取，系统设置中途切换也能生效。
// CSS 的 reduced-motion 规则管不到 JS 写入的 transform / opacity 和平滑滚动，相关模块单独查询
const query = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;

export const reducedMotion = () => !!(query && query.matches);
