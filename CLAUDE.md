# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 项目概述

这是一个使用 Hugo 静态网站生成器构建的个人博客项目。博客部署在 Cloudflare Workers（静态资产模式，Workers Builds 自动构建），前面挂腾讯云 EdgeOne 做全站加速（大陆走国内节点，海外走 EdgeOne 海外节点，见「EdgeOne 加速」），Twikoo 作为评论系统。

- **主站地址**: https://blog.riba2534.cn
- **主题**: hugo-theme-diary (已包含在项目中)
- **评论系统**: Twikoo (https://twikoo.riba2534.cn)

### 重要说明
- **本项目不使用根目录的 layouts 目录**，所有布局模板都在 `themes/diary/layouts/` 中
- 如需修改模板，直接编辑主题目录下的文件即可

## UI 修改原则

- 站点现有的视觉样式是作者认可的，**只做微调**。任何会改变观感的改动（布局、配色、字号、间距、菜单、图标、组件样式、动画、文案）都要先逐项列出、征得作者明确同意后再做，不能凭自己的判断重新设计
- 不改观感的工作（性能、构建、架构整理、缺陷修复）可以直接做，但要用逐像素的截图对比证明外观没有变化：`make visual-diff BASE=origin/main HEAD=HEAD`（未提交的改动用 `HEAD=WORKTREE`），差异为 0 才算不改观感。脚本关掉了过渡、隐藏了评论区、不测悬停，这几类改动另外截图核对
- 获批的观感改动每项只做到解决问题的最小幅度，一项一个提交，便于逐项回退

## 常用命令

### 使用 Makefile（推荐）
```bash
# 显示所有可用命令
make help

# 启动本地开发服务器 (localhost:1313)；启动前校验本机 Hugo 与 scripts/build.sh 锁定的版本一致，不一致直接退出
make serve

# 启动局域网可访问的服务器（同样先校验版本）
make serve-lan

# 构建静态网站（调用 scripts/build.sh，输出到 public/）
make build

# 构建期检查：路径冲突等，任何 WARN 都视为失败（输出到 /tmp）；内容检查只告警
make check

# 文章内容检查（不构建、不联网）：全站各规则总数，加相对 origin/main 改动过的文章明细；写完文章用 --strict 自查
make lint-content
make lint-content LINT_CONTENT_ARGS="--strict content/blog/2026/文章.md"

# 逐像素视觉回归：BASE 与 HEAD 各自构建，默认 8 页 × 3 视口分段截图对比，报告在 /tmp/visual-diff/<时间戳>/report.html
# HEAD=WORKTREE 对比未提交的改动；PAGES=/,/archive/ 与 VIEWPORTS=390x844,1440x900 可覆盖默认矩阵。首次运行由 uv 装依赖，用本机 Chrome
make visual-diff BASE=origin/main HEAD=HEAD

# 补全 data/images.json 里缺的图片宽高（全量重取：make image-dims IMAGE_DIMS_ARGS=）
make image-dims

# 清理生成的文件
make clean

# 创建新文章
make new title="文章标题"

# 构建并预览生产版本：走 scripts/build.sh 输出到 /tmp/blog-preview/site，再用 npx wrangler dev 在 localhost:8080 预览，
# _headers 响应头、404 页、缺结尾斜杠的 307 与线上一致（不含 Cloudflare 边缘压缩和 Web Analytics 注入）；
# 没有 npx 时退回 python 静态服务，这三项不模拟。目录和端口可改：make preview PREVIEW_DIR=… PREVIEW_PORT=…
make preview

# 推送 main 分支触发 Cloudflare 自动部署
make deploy

# 上线校验：push 后等构建完成再跑。Workers Builds 把提交 sha 写进首页的 <meta name="build">，
# 这里先查源站 blog-origin.riba2534.cn、再查读者访问的 EdgeOne，分别与本地的 origin/main 比对：
# 源站不一致是构建部署没完成或失败，源站一致而 EdgeOne 不一致是缓存没刷新；没有标记或不一致时退出码非 0（别处推送过的话先 git fetch）；
# 顺带比对 Twikoo 后端 GET_FUNC_VERSION 与客户端版本，不一致只告警
make verify-deploy
```

### 直接使用命令
```bash
# 启动本地开发服务器
hugo server --disableFastRender

# 与线上相同的构建（额外参数原样传给 hugo，例如输出到临时目录）
bash scripts/build.sh
bash scripts/build.sh -d /tmp/blog-out

# 创建新文章
hugo new blog/$(date +%Y)/文章标题.md
```

## 项目结构

### 核心配置
- `hugo.toml`: Hugo 配置文件，包含站点基本信息、菜单配置、评论系统配置等
- `scripts/build.sh`: 唯一的构建入口（Cloudflare Dashboard 构建命令与 `make build` 共用）。锁定 Hugo 版本并写死官方 sha256；Linux 上下载标准包到仓库外缓存并校验，macOS 上只核对本机版本；CI 中补全浅克隆、设置 `core.quotepath false`、补缺失的图片尺寸；构建后做冒烟检查（首页、404、generator 版本，不通过即失败）；再生成 Pagefind 搜索索引（锁版本并校验 sha256，下载、校验或建索引失败只打警告横幅、跳过索引，不阻断部署）；然后做站内链接与锚点检查、内容检查（content-lint）、体积预算（单个 CSS ≤ 80KB、JS ≤ 20KB、HTML ≤ 700KB，未压缩；不扫按需加载的 `pagefind/` 与 `vendor/`）和图片唯一变换数统计（页面里的变换 URL 超过 4000 时告警，Cloudflare Images 免费额度每月 5000），这几项都只打警告横幅，不阻断构建
- `scripts/linkcheck.py`: 站内链接与锚点检查（只用标准库、不联网），`python3 scripts/linkcheck.py <产物目录>`，有问题时退出码为 1。相对路径的 href 按页面地址解析后检查；站内目录型链接缺结尾斜杠（线上会多一次 307）只告警
- `scripts/content-lint.py`: 文章内容检查（只用标准库、不联网，约 0.1s），规则全部只告警：description 为空或不在 30–100 字、封面缺失/默认/不在 R2、正文 H1 与重复标题、包中文的 ASCII 直引号、紧挨中文标点而失效的 `**`/`*` 强调、行尾英文后下一行以链接或代码开头（东亚换行模式会吞掉换行）、段落中间的 `\[` 与 `$$`（会被当成块级公式）、图片无 alt/不在 R2/裸 `<img>`、代码块无语言等。目标文件在 CI 中取 HEAD~1..HEAD，本机取相对 origin/main 的改动加未跟踪文件，也可显式给路径；`--strict` 时目标文件有 WARN 返回非 0，命令行给出的草稿也会检查
- `scripts/visual-diff.py`: 逐像素视觉回归（见常用命令），外部资源缓存在 `/tmp/visual-diff/cache`（7 天）
- `scripts/image-dims.py` + `data/images.json`: 正文图与头图的像素宽高（R2 图经 Cloudflare `cdn-cgi/image/format=json` 获取，第三方图直接读文件头，SVG 读 viewBox 或 width/height），模板据此输出 width/height 与 srcset，图片加载时页面不跳动。新文章的图片在 CI 构建时自动补，本机可 `make image-dims` 后提交
- `wrangler.jsonc`: Cloudflare Workers 部署配置（静态资产目录 `public/`、404 处理）。不配 `build.command`，构建只由 Dashboard 的构建命令负责，避免 `wrangler deploy` 再构建一次；本地用 wrangler 部署前先 `make build`
- `scripts/edgeone-purge.py` + `.github/workflows/edgeone-purge.yml`: 推送 main 后由 GitHub Actions 等源站首页的 `<meta name="build">` 变成本次提交，再刷新 EdgeOne 上会变的内容（范围见「EdgeOne 加速」），最后确认 EdgeOne 返回的也是新版本（只用标准库；凭据是仓库 Secrets 里的 `TENCENTCLOUD_SECRET_ID`/`TENCENTCLOUD_SECRET_KEY`）。本机手动刷新：`set -a; . ~/.config/edgeone/main.env; set +a; python3 scripts/edgeone-purge.py`
- `static/_headers`: 响应头（安全头；带指纹的 `/css/*`、`/js/*`、路径带版本号的 `/vendor/*` 与文件名带哈希的 `/pagefind/index/*`、`/pagefind/fragment/*` 长缓存）
- `static/robots.txt`: 允许全部抓取；线上要在 Cloudflare（AI Crawl Control）关闭托管 robots.txt，否则会在前面拼接一段按 UA 禁止的规则

### Hugo 版本策略
- 版本以 `scripts/build.sh` 里的 `HUGO_VERSION` 为准。本机 Hugo 必须与它一致（`hugo version` 核对），Cloudflare 构建由该脚本自行下载，不依赖镜像自带的 Hugo
- 升级 Hugo：改 `HUGO_VERSION` 和两个 sha256（取自 release 里的 `hugo_<版本>_checksums.txt`），本机 `brew upgrade hugo`，对照 release notes 确认内置 KaTeX 的版本。版本变了就同步同源副本：
  - 从 npm 包 `katex@<新版本>` 的 `dist/` 取 `katex.min.css` 和 `fonts/*.woff2`，放进新目录 `themes/diary/static/vendor/katex/<新版本>/`，删掉旧版本目录（路径带版本号，`/vendor/*` 按 immutable 缓存，不能原地覆盖）
  - 删掉 CSS 里每个 `@font-face` 的 woff、ttf 回退源，只留 woff2
  - 更新 `_partials/head/styles.html` 里的路径，并用 `openssl dgst -sha384 -binary katex.min.css | openssl base64 -A` 重算 integrity
- 其他同源托管的第三方库同样一律换版本目录、不原地覆盖：`themes/diary/static/vendor/{twikoo,mermaid}/<版本>/`、`vendor/fonts/<字体>/<版本>/`（字体的 @font-face 在 `assets/css/base/fonts.css`；`css.Build` 把 `/vendor/*` 设为 externals，样式里引用它不会被打包）。Twikoo 客户端版本必须等于后端 `GET_FUNC_VERSION`（后端在 riba2534/twikoo 仓库，`package.json` 固定版本，Vercel 自动部署），两边一起升级，`make verify-deploy` 会提示不一致
- 升级 Pagefind：改 `scripts/build.sh` 的 `PAGEFIND_VERSION` 和四个 sha256（release 里每个包都有同名的 `.sha256` 文件），本机 `make preview` 试一遍搜索

### Cloudflare Workers Builds 设置（Dashboard → Settings → Build）
- Build command: `if [ -f scripts/build.sh ]; then bash scripts/build.sh; else hugo --minify; fi`
- Deploy command: 保持默认 `npx wrangler deploy`
- 不要再设置 `HUGO_VERSION` 构建变量，避免出现两个版本来源

### EdgeOne 加速
- 链路：读者 → EdgeOne（`blog.riba2534.cn`、`img.riba2534.cn`）→ Cloudflare 源站（`blog-origin.riba2534.cn` 是博客 Worker 的自定义域名，`img-origin.riba2534.cn` 是 R2 桶 img 的自定义域名）。`/cdn-cgi/image/` 图片变换仍由 Cloudflare 在源站完成
- EdgeOne：腾讯云主账号 riba2534 下的站点 `riba2534.cn`（`zone-3yt0w2vahros`），CNAME 接入、加速区域「全球（含中国大陆）」，依赖备案号陇ICP备17003541号-1；免费版套餐（不限流量，不支持 HTTP/3、无 SLA）。NS 仍在 Cloudflare，`blog`、`img` 两条记录是指向 `*.eo.dnse1.com` 的仅 DNS CNAME；`edgeonereclaim`（站点归属）与 `_dnsauth.blog`、`_dnsauth.img`（免费证书 DNS 委派，到期自动续）不能删
- 规则引擎三条：blog 回源 Host 跟随源站、节点缓存 30 天并忽略源站 Cache-Control（浏览器缓存仍跟随源站，HTML 是 max-age=0；404 只缓存 10 分钟）；img 同样回源、节点缓存 365 天；`/cdn-cgi/image/*` 开 Vary，按 Accept 分别缓存 AVIF/WebP
- 节点没命中时要跨境回源 Cloudflare（北京实测首次取 CSS 约 4 秒），所以发布后只刷新会变的内容：源站 sitemap 里的顶层目录加 `page/`、`pagefind/` 按前缀刷新，首页、`index.xml`、`sitemap.xml`、`robots.txt` 按 URL 刷新；`/css/`、`/js/`、`/vendor/`、`/cdn-cgi/image/` 不刷新。前缀刷新每天 50 个（每次发布约 10 个），不够时脚本退回刷新整个主机（每天 50 次）。新增顶层目录时要出现在 sitemap 里才会被刷新
- 图床文件名不复用，img 不刷新。删改 R2 里已有的图、或改了 `/css/` 等目录下没有指纹的文件，要手动按 URL 刷新
- 回退到纯 Cloudflare：删掉 `blog`、`img` 两条 CNAME，在 Workers 给 blog 重新绑定自定义域名 `blog.riba2534.cn`、在 R2 给桶 img 重新绑定 `img.riba2534.cn`
- 本机 API 密钥在 `~/.config/edgeone/main.env`（主账号密钥，权限 600）

### 内容组织
- `content/`: 所有内容文件
  - `content/blog/`: 博客文章，按年份组织（如 2021/, 2022/, 2024/）
  - `content/about.md`: 关于页面
  - `content/friends.md`: 友链页面
  - `content/archive.md`: 归档页面

### 主题配置
- 主题直接存储在 `themes/diary/` 目录中，基于 hugo-theme-diary
- 模板按 Hugo 新模板系统组织（`themes/diary/layouts/`）：
  - `baseof.html`、`home.html`（首页）、`rss.xml`（首页与 /blog/ 共用的全文 RSS）、`page.html`（文章）、`section.html`（分区列表）、`taxonomy.html`（`/tags/` 这类分类法总览）、`term.html`（`/tags/xxx/` 这类单个标签）、`404.html`
  - `about/`、`archive/`、`friends/` 下的 `page.html`：对应页面的专用模板
  - `_partials/`：局部模板（调用时写 `partial "head.html"`，不带 `_partials` 前缀）；`head/` 下按职责拆分 meta、seo、styles、scripts
  - `_markup/`：Markdown 渲染钩子（链接、图片、代码块、表格、公式等）；`*.rss.xml` 版本只作用于 RSS 输出（公式输出 MathML、代码块不带行号、Alert 改普通引用）
  - `_partials/functions/`：`summary.html`（description 为空时的清洗摘要，meta、og、twitter、JSON-LD 与列表卡片共用）、`reading-time.html`（排除代码块后按 400 字/分钟计）、`series.html`（系列导航；`$unordered` 里列的是没有阅读顺序的合集，目前只有 LeetCode题解）、`related.html`（文末相关文章，打分规则见 hugo.toml 的 `[related]`）、`image-cdn.html`（头图与卡片缩略图走主站同源 `/cdn-cgi/image/`，正文图传 `imgHost` 仍走 img 域）
  - `_shortcodes/`：短代码（文件名小写）
- 样式：`themes/diary/assets/css/` 下的原生 CSS，`main.css` 只放 `@import`（顺序即层叠顺序），由 Hugo 的 `css.Build` 打包成一个带指纹的文件，不需要 Dart Sass。设计变量集中在 `tokens.css`
- 脚本：`themes/diary/assets/js/main.js` 加 `modules/`（抽屉、沉浸模式、滚动效果、目录高亮、进度条、灯箱、复制按钮、Twikoo 与 Mermaid 懒加载等），由 `js.Build` 打包成一个带指纹的 defer 文件；模板里不写内联事件，交互元素用 `data-action` 属性，由 `modules/actions.js` 统一委托

## 重要特性

1. **评论系统**: 使用 Twikoo，配置在 hugo.toml 中的 `twikooEnvId`；客户端同源托管，页面 load 之后评论区滚动到附近时才加载
2. **代码高亮**: 使用 GitHub 主题，支持行号显示（单行代码块不显示行号），带复制按钮。显式标注 text、txt、markdown、prompt 且超长行以中文为主的代码块自动换行（框线图不换），任意代码块可写 ```` ```text {wrap=true} ```` 强制换行、`{wrap=false}` 关闭
3. **数学公式**: 构建期由 `_markup/render-passthrough.html` 调 `transform.ToMath` 渲染成 KaTeX HTML，浏览器端不加载 JS，只有含公式的页面引入 KaTeX 样式表（同源托管在 `themes/diary/static/vendor/katex/<版本>/`）
4. **Mermaid**: 页面有图时，滚动到图附近才加载并渲染；显示尺寸不到原生 0.75 的宽图可点击在灯箱里放大；有图的页面由 `modules/anchor-fix.js` 校正目录跳转落点
5. **图片**: 走 Cloudflare Image Transformations，正文图按实际栏宽输出 srcset 与 sizes，带宽高。正文 sizes 在 `_markup/render-image.html` 和 `modules/immersive.js`（沉浸模式切换时改写）各有一份，改栏宽要两处一起改
6. **自动部署**: 推送到 main 分支后，Cloudflare Workers Builds 运行 `scripts/build.sh` 构建，再用 `npx wrangler deploy` 部署到源站；GitHub Actions 等源站换成新版本后刷新 EdgeOne 缓存
7. **站内搜索**: Pagefind 在构建期建索引（只收录 blog 分区的 `.post-body`），入口在侧栏和移动顶栏，快捷键 `/`、⌘K/Ctrl+K；搜索脚本和弹层只在打开时加载。`make serve` 没有索引，看搜索用 `make preview`
8. **订阅**: 菜单 RSS 指向 `/subscribe/`（`content/subscribe.md`，套用关于页模板，`hidecomments: true` 不输出评论区）

## 注意事项

- 本机 Hugo 版本必须与 `scripts/build.sh` 锁定的版本一致
- 修改时间（文末「最后修改于」、sitemap `lastmod`、`dateModified`）以 front matter 的 `lastmod` 为准，没写才取 git 提交时间（hugo.toml 的 `[frontmatter]`）。全站机械修改（图床迁移、渲染修正、批量替换标点等）不动 lastmod；被批量修改触及、又没写 lastmod 的文章，提交时把 lastmod 固定为改动前的值；对旧文做实质性修正时手动把 lastmod 改成当天
- git 兜底依赖完整克隆：浅克隆会把所有文章算成同一时间，`core.quotepath` 未设为 false 时中文文件名的文章拿不到 GitInfo；`scripts/build.sh` 在 CI 中处理这两点。本机要得到与线上一致的修改时间，执行 `git config core.quotepath false`，或不改配置、用 `XDG_CONFIG_HOME=<含 git/config 的目录> bash scripts/build.sh`（Hugo 会过滤传给 git 的 `GIT_CONFIG_*` 环境变量，这种写法无效）
- 新文章（`make new`）默认是草稿，封面、描述、标签、分类留空，写完用 `make lint-content LINT_CONTENT_ARGS="--strict <文章.md>"` 自查
- 所有新文章应放在 `content/blog/` 目录下，按年份组织
- 部署是通过 Cloudflare Workers Builds 自动完成的，无需手动构建和推送
- **不要在根目录创建 layouts 目录**，所有模板修改都应在 `themes/diary/layouts/` 中进行

## Claude 操作规则

### Git 操作权限
- **重要**: 所有 Git 和 GitHub 相关操作（commit、push、pull、merge、创建分支等）必须得到明确授权才能执行
- 在执行这类操作前必须先询问许可

### 痕迹清理要求
每次完成修改后必须进行环境清理：
1. 删除生成的测试文件（如 `public/` 目录）
2. 删除临时文件和备份文件
3. 结束后台运行的程序（如开发服务器）
4. 确保不留下不必要的文件或进程
