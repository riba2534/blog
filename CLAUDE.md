# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 项目概述

这是一个使用 Hugo 静态网站生成器构建的个人博客项目。博客部署在 Cloudflare Workers（静态资产模式，Workers Builds 自动构建），Twikoo 作为评论系统。

- **主站地址**: https://blog.riba2534.cn
- **主题**: hugo-theme-diary (已包含在项目中)
- **评论系统**: Twikoo (https://twikoo.riba2534.cn)

### 重要说明
- **本项目不使用根目录的 layouts 目录**，所有布局模板都在 `themes/diary/layouts/` 中
- 如需修改模板，直接编辑主题目录下的文件即可

## UI 修改原则

- 站点现有的视觉样式是作者认可的，**只做微调**。任何会改变观感的改动（布局、配色、字号、间距、菜单、图标、组件样式、动画、文案）都要先逐项列出、征得作者明确同意后再做，不能凭自己的判断重新设计
- 不改观感的工作（性能、构建、架构整理、缺陷修复）可以直接做，但要用逐像素的截图对比证明外观没有变化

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

# 构建期检查：路径冲突等，任何 WARN 都视为失败（输出到 /tmp）
make check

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

# 上线校验：push 后等构建完成再跑。Workers Builds 把提交 sha 写进线上首页的 <meta name="build">，
# 这里与本地的 origin/main 比对，不一致或没有标记时退出码非 0（别处推送过的话先 git fetch）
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
- `scripts/build.sh`: 唯一的构建入口（Cloudflare Dashboard 构建命令与 `make build` 共用）。锁定 Hugo 版本并写死官方 sha256；Linux 上下载标准包到仓库外缓存并校验，macOS 上只核对本机版本；CI 中补全浅克隆、设置 `core.quotepath false`、补缺失的图片尺寸；构建后做冒烟检查（首页、404、generator 版本，不通过即失败），再做站内链接与锚点检查、体积预算（单个 CSS ≤ 80KB、JS ≤ 20KB、HTML ≤ 700KB，未压缩），这两项目前只在日志里打警告横幅，不阻断构建
- `scripts/linkcheck.py`: 站内链接与锚点检查（只用标准库、不联网），`python3 scripts/linkcheck.py <产物目录>`，有问题时退出码为 1
- `scripts/image-dims.py` + `data/images.json`: 正文图与头图的像素宽高（经 Cloudflare `cdn-cgi/image/format=json` 获取），模板据此输出 width/height 与 srcset，图片加载时页面不跳动。新文章的图片在 CI 构建时自动补，本机可 `make image-dims` 后提交
- `wrangler.jsonc`: Cloudflare Workers 部署配置（静态资产目录 `public/`、404 处理）。不配 `build.command`，构建只由 Dashboard 的构建命令负责，避免 `wrangler deploy` 再构建一次；本地用 wrangler 部署前先 `make build`
- `static/_headers`: 响应头（安全头；带指纹的 `/css/*`、`/js/*` 与路径带版本号的 `/vendor/*` 长缓存）

### Hugo 版本策略
- 版本以 `scripts/build.sh` 里的 `HUGO_VERSION` 为准。本机 Hugo 必须与它一致（`hugo version` 核对），Cloudflare 构建由该脚本自行下载，不依赖镜像自带的 Hugo
- 升级 Hugo：改 `HUGO_VERSION` 和两个 sha256（取自 release 里的 `hugo_<版本>_checksums.txt`），本机 `brew upgrade hugo`，对照 release notes 确认内置 KaTeX 的版本。版本变了就同步同源副本：
  - 从 npm 包 `katex@<新版本>` 的 `dist/` 取 `katex.min.css` 和 `fonts/*.woff2`，放进新目录 `themes/diary/static/vendor/katex/<新版本>/`，删掉旧版本目录（路径带版本号，`/vendor/*` 按 immutable 缓存，不能原地覆盖）
  - 删掉 CSS 里每个 `@font-face` 的 woff、ttf 回退源，只留 woff2
  - 更新 `_partials/head/styles.html` 里的路径，并用 `openssl dgst -sha384 -binary katex.min.css | openssl base64 -A` 重算 integrity

### Cloudflare Workers Builds 设置（Dashboard → Settings → Build）
- Build command: `if [ -f scripts/build.sh ]; then bash scripts/build.sh; else hugo --minify; fi`
- Deploy command: 保持默认 `npx wrangler deploy`
- 不要再设置 `HUGO_VERSION` 构建变量，避免出现两个版本来源

### 内容组织
- `content/`: 所有内容文件
  - `content/blog/`: 博客文章，按年份组织（如 2021/, 2022/, 2024/）
  - `content/about.md`: 关于页面
  - `content/friends.md`: 友链页面
  - `content/archive.md`: 归档页面

### 主题配置
- 主题直接存储在 `themes/diary/` 目录中，基于 hugo-theme-diary
- 模板按 Hugo 新模板系统组织（`themes/diary/layouts/`）：
  - `baseof.html`、`home.html`（首页）、`home.rss.xml`（首页 RSS）、`page.html`（文章）、`section.html`（分区列表）、`taxonomy.html`（`/tags/` 这类分类法总览）、`term.html`（`/tags/xxx/` 这类单个标签）、`404.html`
  - `about/`、`archive/`、`friends/` 下的 `page.html`：对应页面的专用模板
  - `_partials/`：局部模板（调用时写 `partial "head.html"`，不带 `_partials` 前缀）；`head/` 下按职责拆分 meta、seo、styles、scripts
  - `_markup/`：Markdown 渲染钩子（链接、图片、代码块、表格、公式等）
  - `_shortcodes/`：短代码（文件名小写）
- 样式：`themes/diary/assets/css/` 下的原生 CSS，`main.css` 只放 `@import`（顺序即层叠顺序），由 Hugo 的 `css.Build` 打包成一个带指纹的文件，不需要 Dart Sass。设计变量集中在 `tokens.css`
- 脚本：`themes/diary/assets/js/main.js` 加 `modules/`（抽屉、沉浸模式、滚动效果、目录高亮、进度条、灯箱、复制按钮、Twikoo 与 Mermaid 懒加载等），由 `js.Build` 打包成一个带指纹的 defer 文件；模板里不写内联事件，交互元素用 `data-action` 属性，由 `modules/actions.js` 统一委托

## 重要特性

1. **评论系统**: 使用 Twikoo，配置在 hugo.toml 中的 `twikooEnvId`；评论区滚动到附近时才加载
2. **代码高亮**: 使用 GitHub 主题，支持行号显示，带复制按钮
3. **数学公式**: 构建期由 `_markup/render-passthrough.html` 调 `transform.ToMath` 渲染成 KaTeX HTML，浏览器端不加载 JS，只有含公式的页面引入 KaTeX 样式表（同源托管在 `themes/diary/static/vendor/katex/<版本>/`）
4. **Mermaid**: 页面有图时，滚动到图附近才加载并渲染
5. **图片**: 走 Cloudflare Image Transformations，正文图按屏幕输出 srcset，带宽高
6. **自动部署**: 推送到 main 分支后，Cloudflare Workers Builds 运行 `scripts/build.sh` 构建，再用 `npx wrangler deploy` 部署

## 注意事项

- 本机 Hugo 版本必须与 `scripts/build.sh` 锁定的版本一致
- GitInfo 依赖完整克隆：文章的最后修改时间、sitemap `lastmod`、`dateModified` 都来自 git 提交时间。浅克隆会把所有文章算成同一时间，`core.quotepath` 未设为 false 时中文文件名的文章拿不到 GitInfo；`scripts/build.sh` 在 CI 中处理这两点。本机要得到与线上一致的修改时间，需执行 `git config core.quotepath false`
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
