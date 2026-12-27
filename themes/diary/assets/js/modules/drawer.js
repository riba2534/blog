// 移动端抽屉菜单与侧栏 / 抽屉子菜单。
// 抽屉打开：#drawer 加 .single-column-drawer-container-active，遮罩 display:block，锁定页面滚动，焦点移入抽屉并在抽屉内循环；
// 关闭时还原，焦点还给汉堡按钮，并收起抽屉里展开的子菜单。点抽屉里的目录项跳转后自动关闭。

import { ESC, registerAction, registerEscape } from './actions.js';
import { trapTab } from './dom.js';

const ACTIVE = 'single-column-drawer-container-active';
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])';

function toggleSubmenu(btn) {
  const submenu = btn.querySelector('.sidebar-submenu, .drawer-submenu');
  if (!submenu) return;
  const isHidden = submenu.style.display === 'none';
  submenu.style.display = isHidden ? 'block' : 'none';
  submenu.setAttribute('aria-hidden', !isHidden);
  btn.setAttribute('aria-expanded', isHidden);
}

export function initDrawer() {
  registerAction('toggle-submenu', toggleSubmenu);

  const drawer = document.getElementById('drawer');
  if (!drawer) return;
  const overlay = document.getElementById('drawer-overlay');
  const navBtn = document.getElementById('nav_dropdown_btn');
  const mobile = matchMedia('(max-width: 1020px)');
  let isOpen = false;

  function toggle() {
    if (!isOpen && !mobile.matches) return;
    isOpen = !isOpen;
    navBtn?.setAttribute('aria-expanded', isOpen);
    drawer.classList.toggle(ACTIVE, isOpen);
    document.documentElement.classList.toggle('drawer-open', isOpen);

    if (overlay) overlay.style.display = isOpen ? 'block' : 'none';
    if (isOpen) {
      // 焦点移入抽屉（role=dialog），Tab 不再落到被遮挡的正文
      drawer.querySelector('a, [tabindex="0"]')?.focus();
      // 长文的当前章节可能在抽屉 1000px 以下：把抽屉滚到当前目录项居中，焦点仍在第一项（放在 focus 之后，
      // 免得 focus 的滚动入视把位置拉回顶部）。用 getBoundingClientRect 算差值而不用 scrollIntoView，
      // 原因见 toc-spy.js 的 centerTarget
      const box = drawer.querySelector('.drawer-content');
      const current = drawer.querySelector('.toc-current');
      if (box && current) {
        const delta = current.getBoundingClientRect().top - box.getBoundingClientRect().top;
        box.scrollTop = Math.max(0, box.scrollTop + delta - (box.clientHeight - current.offsetHeight) / 2);
      }
    } else {
      // 焦点还给汉堡按钮。必须 preventScroll：按钮在吸顶的 #navBar 里，落在 html 的 scroll-padding-top 避让区内，
      // Chromium 会判定它被遮挡而滚动整页让它入视（窄屏上跳约 400px），点目录跳到的位置随之丢失
      navBtn?.focus({ preventScroll: true });
      // 收起抽屉里的子菜单，同步 ARIA 状态。
      drawer.querySelectorAll('[aria-expanded="true"]').forEach(toggleSubmenu);
    }
  }

  registerAction('toggle-drawer', toggle);
  registerEscape(ESC.drawer, () => isOpen, toggle);

  // 跨到桌面或页面进入前进后退缓存前，清掉抽屉、遮罩和滚动锁。
  function close() {
    if (isOpen) toggle();
  }
  mobile.addEventListener('change', close);
  window.addEventListener('pagehide', close);

  // 点抽屉目录项：关闭抽屉，再由链接的默认行为跳到标题。
  drawer.addEventListener('click', (event) => {
    if (event.target instanceof Element && event.target.closest('.toc a')) close();
  });

  // 焦点陷阱：抽屉打开时 Tab 只在抽屉内循环，不落到遮罩和被遮住的页面
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Tab' && isOpen) trapTab(event, drawer, FOCUSABLE);
  });
}
