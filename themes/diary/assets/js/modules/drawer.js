// 移动端抽屉菜单与侧栏 / 抽屉子菜单。
// 抽屉打开：#drawer 加 .single-column-drawer-container-active，遮罩 display:block，锁定页面滚动，焦点移入抽屉并在抽屉内循环；
// 关闭时还原，焦点还给汉堡按钮，并收起抽屉里展开的子菜单。点抽屉里的目录项跳转后自动关闭。

import { ESC, registerAction, registerEscape } from './actions.js';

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
  const overlay = document.getElementById('drawer-overlay');
  let isOpen = false;

  function toggle() {
    // 先判空再翻转状态：无抽屉的页面上状态一旦翻反便无法复原，之后 Esc 会一直命中"先关抽屉"分支空转
    if (!drawer) return;
    isOpen = !isOpen;

    const navBtn = document.getElementById('nav_dropdown_btn');
    if (navBtn) navBtn.setAttribute('aria-expanded', isOpen);

    if (isOpen) {
      drawer.classList.add(ACTIVE);
      // html + body 双保险：iOS Safari 上只锁 html 不生效
      document.documentElement.style.overflow = 'hidden';
      document.body.style.overflow = 'hidden';
      if (overlay) {
        overlay.style.display = 'block';
        // 强制一次布局，遮罩从 display:none 切出后再参与过渡
        overlay.getBoundingClientRect();
      }
      // 焦点移入抽屉（role=dialog），Tab 不再落到被遮挡的正文
      const firstFocusable = drawer.querySelector('a, [tabindex="0"]');
      if (firstFocusable) firstFocusable.focus();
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
      drawer.classList.remove(ACTIVE);
      document.documentElement.style.overflow = '';
      document.body.style.overflow = '';
      if (overlay) overlay.style.display = 'none';
      // 焦点还给汉堡按钮。必须 preventScroll：按钮在吸顶的 #navBar 里，落在 html 的 scroll-padding-top 避让区内，
      // Chromium 会判定它被遮挡而滚动整页让它入视（窄屏上跳约 400px），点目录跳到的位置随之丢失
      if (navBtn) navBtn.focus({ preventScroll: true });
      // 收起抽屉里的子菜单，同步 ARIA 状态，避免读屏器与实际显示不一致
      document.querySelectorAll('.drawer-submenu').forEach((el) => {
        el.style.display = 'none';
        el.setAttribute('aria-hidden', 'true');
        const btn = el.closest('[aria-expanded]');
        if (btn) btn.setAttribute('aria-expanded', 'false');
      });
    }
  }

  registerAction('toggle-drawer', toggle);
  registerEscape(ESC.drawer, () => isOpen, toggle);

  // 点抽屉里的目录项：页面照常跳到标题（链接的默认行为在本次事件分发之后执行），抽屉随之关闭，
  // 否则抽屉、遮罩和滚动锁都还在，跳到的标题被抽屉盖住
  if (drawer) {
    drawer.addEventListener('click', (event) => {
      if (isOpen && event.target instanceof Element && event.target.closest('.toc a')) toggle();
    });
  }

  // 焦点陷阱：抽屉打开时 Tab / Shift+Tab 只在抽屉内可见的可聚焦元素之间循环，不落到遮罩和被遮住的页面
  // （收起的子菜单是 display:none，没有 client rect，自然被排除）
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Tab' || !isOpen) return;
    const items = Array.from(drawer.querySelectorAll(FOCUSABLE)).filter((el) => el.getClientRects().length);
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;
    const inside = drawer.contains(active);
    if (event.shiftKey ? active === first || !inside : active === last || !inside) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    }
  });
}
