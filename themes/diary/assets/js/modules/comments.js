// Twikoo 评论区懒加载：评论深链直接加载；其他情况在页面 load 后的空闲时段开始观察，#tcomment 进入视口前约 1500px 时加载。
// envId / region 由 head/scripts.html 经 js.Build 的 @params 注入（对应 hugo.toml 的 twikooEnvId / twikooRegion）。

import * as params from '@params';

// 自建 Twikoo（envId 是服务地址）用不含腾讯云 SDK 的 twikoo.min.js：同版本，体积约为 all 版的六成。
// 若改回腾讯云环境 ID，需要换回 twikoo.all.min.js
// npm 包 twikoo 的 dist/twikoo.min.js 同源放在 static/vendor/twikoo/<版本>/（jsDelivr 在中国移动网络下被重置），升级时换版本目录。
// 客户端版本必须等于后端 GET_FUNC_VERSION（向 twikooEnvId POST {"event":"GET_FUNC_VERSION"}），否则新功能按钮失效；
// make verify-deploy 会比对两者，不一致时打印警告
const SCRIPT_SRC = '/vendor/twikoo/1.7.24/twikoo.min.js';
const ROOT_MARGIN = '1500px';

// 自建 Twikoo 的 envId 是服务地址，评论 API 就是这个源；腾讯云环境 ID 不是 URL，不预连接
function preconnectApi(envId) {
  let origin = '';
  try {
    origin = new URL(envId).origin;
  } catch (_) {
    return;
  }
  const link = document.createElement('link');
  link.rel = 'preconnect';
  link.href = origin;
  // 评论 API 是跨域 fetch，走匿名连接池
  link.crossOrigin = 'anonymous';
  document.head.appendChild(link);
}

function label(el, name) {
  if (el && name && !el.hasAttribute('aria-label')) el.setAttribute('aria-label', name);
}

// Twikoo 的点赞、踩、回复按钮只有图标，「昵称」「邮箱」等可见文字是 div 而不是 <label>，正文框和 Markdown 图标也没有名字，
// 读屏器读不出这些控件。这里只补 aria-label、不改结构；已有 aria-label 的跳过，可以反复调用
function labelTwikoo() {
  const root = document.getElementById('twikoo');
  if (!root) return;
  for (const bar of root.querySelectorAll('.tk-action')) {
    // 按钮依次是：删除（仅管理员）、点赞、踩（后台开启时）、回复，照组件实例（Vue 2 挂在根元素的 __vue__）上的两个开关判断。
    // 拿不到实例或个数对不上就不标，免得标错
    const vm = bar.__vue__;
    if (!vm) continue;
    const buttons = Array.from(bar.children).filter((el) => el.classList.contains('tk-action-link'));
    const names = [];
    if (vm.showDelete) names.push('删除');
    names.push('点赞');
    if (vm.showDislike) names.push('踩');
    names.push('回复');
    if (names.length !== buttons.length) continue;
    // 名字写在按钮里的图标上（role=img），不写在按钮上：按钮的可访问名称由「图标名 + 可见计数」组成（如「点赞 3」），
    // 读屏仍能听到计数。常规图标和悬停 / 已赞时的实心图标同一时刻只显示一个，两个都标
    buttons.forEach((btn, i) => {
      for (const svg of btn.querySelectorAll('.tk-action-icon svg')) {
        if (svg.hasAttribute('aria-label')) continue;
        svg.removeAttribute('aria-hidden');
        svg.setAttribute('role', 'img');
        svg.setAttribute('aria-label', names[i]);
      }
    });
  }
  for (const group of root.querySelectorAll('.el-input-group')) {
    const prepend = group.querySelector('.el-input-group__prepend');
    const input = group.querySelector('input:not([type="hidden"])');
    if (!prepend || !input) continue;
    const text = prepend.textContent.trim();
    label(input, input.placeholder ? `${text}（${input.placeholder}）` : text);
  }
  for (const textarea of root.querySelectorAll('.tk-submit textarea')) label(textarea, '评论内容');
  for (const link of root.querySelectorAll('a.__markdown')) label(link, '支持 Markdown 语法');
}

function load() {
  preconnectApi(params.twikooEnvId);
  const script = document.createElement('script');
  script.src = SCRIPT_SRC;
  script.async = true;
  script.onload = () => {
    // onCommentLoaded：评论列表首次加载、切换排序、展开更多后都会回调。表单先于评论列表渲染，init 完成后再补一次；
    // 点「回复」新插入的表单由 #twikoo 上的点击委托在下一帧补（Vue 在点击后的微任务里更新 DOM）
    const options = { envId: params.twikooEnvId, el: '#tcomment', onCommentLoaded: labelTwikoo };
    if (params.twikooRegion) options.region = params.twikooRegion;
    const existingAnchor = document.getElementById('twikoo');
    Promise.resolve(window.twikoo.init(options))
      .then(() => {
        labelTwikoo();
        const root = document.getElementById('twikoo');
        if (!root) return;
        // 仅补首次挂载前找不到目标的跳转，不打断同名标题或挂载期间的其他跳转。
        // 页尾高度还会随内容加载变化，平滑滚动会停在过期的终点。
        if (!existingAnchor && location.hash === '#twikoo') root.scrollIntoView({ behavior: 'instant' });
        root.addEventListener('click', () => requestAnimationFrame(labelTwikoo));
      })
      .catch((err) => console.error('[theme] Twikoo 初始化失败', err));
  };
  script.onerror = () => {
    const el = document.getElementById('tcomment');
    if (el) {
      el.innerHTML =
        '<p style="text-align:center;opacity:.6"><small>评论组件加载失败，请检查网络后刷新重试</small></p>';
    }
  };
  document.body.appendChild(script);
}

// Twikoo 的管理页链接是 #<原始评论 ID>，评论挂载后才会按 hash 定位。只认常见的 24/32 位十六进制 ID
// 和评论区容器；如果正文已有同名锚点，仍按普通文章链接处理。
function isCommentAnchor() {
  const id = location.hash.slice(1);
  return id === 'tcomment' || (/^(?:twikoo|[\da-f]{24}|[\da-f]{32})$/i.test(id) && !document.getElementById(id));
}

export function initComments() {
  const el = document.getElementById('tcomment');
  if (!el) return;
  if (!('IntersectionObserver' in window) || isCommentAnchor()) {
    load();
    return;
  }
  let observer = new IntersectionObserver(
    (entries) => {
      if (entries[0].isIntersecting) loadOnce();
    },
    { rootMargin: ROOT_MARGIN }
  );
  function loadOnce() {
    if (!observer) return;
    observer.disconnect();
    observer = null;
    window.removeEventListener('hashchange', onHashChange);
    load();
  }
  function onHashChange() {
    if (isCommentAnchor()) loadOnce();
  }
  window.addEventListener('hashchange', onHashChange);
  const observe = () => observer?.observe(el);
  // 页面 load 之后的空闲时段才开始观察：短文的评论区一打开就在预热范围内，原来会立刻下载 Twikoo（br 约 120KB）
  // 并发起 4 个评论 API 请求，和首屏资源抢带宽、占主线程
  const start = () => {
    if ('requestIdleCallback' in window) requestIdleCallback(observe, { timeout: 2000 });
    else setTimeout(observe, 0);
  };
  if (document.readyState === 'complete') start();
  else window.addEventListener('load', start, { once: true });
}
