// Twikoo 评论区懒加载：#tcomment 进入视口前约 1500px 时，先预连接评论 API，再插入 Twikoo 脚本并初始化。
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

function load() {
  preconnectApi(params.twikooEnvId);
  const script = document.createElement('script');
  script.src = SCRIPT_SRC;
  script.async = true;
  script.onload = () => {
    const options = { envId: params.twikooEnvId, el: '#tcomment' };
    if (params.twikooRegion) options.region = params.twikooRegion;
    window.twikoo.init(options);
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

export function initComments() {
  const el = document.getElementById('tcomment');
  if (!el) return;
  if (!('IntersectionObserver' in window)) {
    load();
    return;
  }
  const observer = new IntersectionObserver(
    (entries) => {
      if (!entries[0].isIntersecting) return;
      observer.disconnect();
      load();
    },
    { rootMargin: ROOT_MARGIN }
  );
  observer.observe(el);
}
