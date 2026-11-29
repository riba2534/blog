// 滚动统一调度：window 上只有一个 passive scroll 和一个 resize 监听，每帧最多一次 rAF。
// 各模块用 subscribe 登记 read / write：同一帧里先跑完所有 read（只读布局），再跑所有 write（只写 DOM），
// 避免读写交替触发强制同步布局。frame 参数告诉模块这一帧因为什么而跑：
//   y      本帧的 window.scrollY
//   scroll 上一帧之后发生过滚动
//   resize 上一帧之后发生过窗口尺寸变化
// 模块也可以用 requestFrame 为自己补一帧（此时 scroll / resize 可能都为 false）。

const tasks = [];
const pending = { scroll: false, resize: false };
let ticking = false;

function each(phase, frame) {
  for (const task of tasks) {
    const fn = task[phase];
    if (!fn) continue;
    try {
      fn(frame);
    } catch (err) {
      console.error('[theme] 滚动处理出错', err);
    }
  }
}

function tick() {
  ticking = false;
  const frame = { y: window.scrollY, scroll: pending.scroll, resize: pending.resize };
  pending.scroll = false;
  pending.resize = false;
  each('read', frame);
  each('write', frame);
}

export function requestFrame() {
  if (ticking) return;
  ticking = true;
  requestAnimationFrame(tick);
}

export function subscribe(task) {
  tasks.push(task);
}

export function initScroll() {
  window.addEventListener(
    'scroll',
    () => {
      pending.scroll = true;
      requestFrame();
    },
    { passive: true }
  );
  window.addEventListener(
    'resize',
    () => {
      pending.resize = true;
      requestFrame();
    },
    { passive: true }
  );
}
