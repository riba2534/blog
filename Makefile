.PHONY: help serve serve-lan server build check lint-content clean new preview deploy image-dims check-hugo

# deploy 等目标用到 bash 语法（[[ ]]、read -n），Make 默认的 /bin/sh 不保证支持
SHELL := /bin/bash

# make check 的产物目录：只用于检查，放在仓库外
CHECK_DIR ?= /tmp/blog-check
# make image-dims 的参数，默认只补缺失项
IMAGE_DIMS_ARGS ?= --missing-only
# make lint-content 的参数：文章路径、--strict、--drafts，例如 make lint-content LINT_CONTENT_ARGS="--strict content/blog/2026/x.md"
LINT_CONTENT_ARGS ?=
# make preview 的产物目录与端口：放在仓库外，wrangler dev 的 .wrangler/ 缓存也落在这个目录
PREVIEW_DIR ?= /tmp/blog-preview
PREVIEW_PORT ?= 8080
# 锁定的 Hugo 版本只在 scripts/build.sh 里写一次，这里读出来给 serve 前的版本校验用
LOCKED_HUGO_VERSION := $(shell sed -nE 's/^HUGO_VERSION=([0-9.]+).*/\1/p' scripts/build.sh)

# 默认目标：显示帮助信息
help:
	@echo "可用的命令："
	@echo "  make serve      - 启动本地开发服务器 (localhost:1313)，先校验本机 Hugo 版本"
	@echo "  make serve-lan  - 启动局域网可访问的服务器，先校验本机 Hugo 版本"
	@echo "  make build      - 构建静态网站（与 Cloudflare 相同的 scripts/build.sh）"
	@echo "  make check      - 构建期检查：路径冲突等，任何 WARN 都视为失败（输出到 $(CHECK_DIR)）；内容检查只告警"
	@echo "  make lint-content - 文章内容检查：全站各规则总数，加改动文章的明细（参数：LINT_CONTENT_ARGS=\"--strict 文章.md\"）"
	@echo "  make image-dims - 补全 data/images.json 里缺的图片宽高（全量重取：make image-dims IMAGE_DIMS_ARGS=）"
	@echo "  make clean      - 清理生成的文件"
	@echo "  make new        - 创建新文章 (使用: make new title=\"文章标题\")"
	@echo "  make preview    - 用 scripts/build.sh 构建到 $(PREVIEW_DIR)，wrangler dev 按线上规则预览 (localhost:$(PREVIEW_PORT))"
	@echo "  make visual-diff - 逐像素视觉回归：BASE 与 HEAD 各自构建后分段截图对比（默认 BASE=origin/main HEAD=HEAD；HEAD=WORKTREE 含未提交改动；可加 PAGES=、VIEWPORTS=）"
	@echo "  make deploy     - 推送 main 分支，由 Cloudflare Workers Builds 自动构建部署（需要先提交代码）"
	@echo "  make verify-deploy - 上线校验：线上首页的构建标记与 origin/main 比对"

# 本机 Hugo 必须与 scripts/build.sh 锁定的版本一致，否则本地看到的和线上渲染的可能不同
check-hugo:
	@v=$$(hugo version 2>/dev/null | sed -nE 's/^hugo v([0-9]+\.[0-9]+\.[0-9]+).*/\1/p'); \
	if [ "$$v" != "$(LOCKED_HUGO_VERSION)" ]; then \
		echo "本机 hugo 是 v$${v:-未知}，scripts/build.sh 锁定的是 v$(LOCKED_HUGO_VERSION)。请 brew upgrade hugo；要换锁定版本，改 scripts/build.sh" >&2; \
		exit 1; \
	fi

# 启动本地开发服务器
serve: check-hugo
	hugo server --disableFastRender

# 启动局域网可访问的服务器
serve-lan: check-hugo
	hugo server --disableFastRender --bind 0.0.0.0

# 兼容旧命令
server: serve-lan

# 构建静态网站
build:
	bash scripts/build.sh

# 构建期检查。scripts/build.sh 构建后会跑内容检查（content-lint.py），只打横幅，不影响这里的退出码
check:
	bash scripts/build.sh -d $(CHECK_DIR) --printPathWarnings --panicOnWarning

# 文章内容检查：不构建、不联网。默认看相对 origin/main 改动过的文章；--strict 时有 WARN 退出码非 0
lint-content:
	python3 scripts/content-lint.py $(LINT_CONTENT_ARGS)

# 图片宽高数据：默认只请求新增的图片（每张图计一次 Cloudflare 图片变换额度）
image-dims:
	uv run --no-project python3 scripts/image-dims.py $(IMAGE_DIMS_ARGS)

# 清理生成的文件
clean:
	rm -rf public resources

# 创建新文章
new:
ifndef title
	@echo "请指定文章标题，例如: make new title=\"我的新文章\""
else
	hugo new blog/$(shell date +%Y)/$(title).md
	@echo "文章已创建: content/blog/$(shell date +%Y)/$(title).md"
endif

# 构建并预览生产版本：与线上同一个 scripts/build.sh（版本校验、冒烟与链接检查都在里面），产物放仓库外；
# 再用 wrangler dev 在本机跑 Workers 静态资产，_headers 响应头、404.html、缺结尾斜杠的 307 都与线上一致。
# wrangler.jsonc 复制到产物旁边再启动，.wrangler/ 缓存就不会落进仓库。没有 npx（Node.js）时退回静态服务，不模拟上面三项
preview:
	bash scripts/build.sh -d "$(PREVIEW_DIR)/site" --cleanDestinationDir
	cp wrangler.jsonc "$(PREVIEW_DIR)/wrangler.jsonc"
	@if command -v npx >/dev/null 2>&1; then \
		cd "$(PREVIEW_DIR)" && npx wrangler dev --assets site --ip 127.0.0.1 --port $(PREVIEW_PORT); \
	else \
		echo "没有 npx，改用静态服务预览：不模拟 _headers、404 页和结尾斜杠跳转"; \
		python3 -m http.server $(PREVIEW_PORT) --bind 127.0.0.1 --directory "$(PREVIEW_DIR)/site"; \
	fi

# 逐像素视觉回归（不改观感的改动用它证明外观没变）：BASE、HEAD 各用 git worktree 检出并构建，
# 本机 Chrome 按视口高度分段截图逐像素对比，报告写到 /tmp/visual-diff/<时间戳>/report.html。
# HEAD=WORKTREE 表示当前工作区（含未提交改动）；PAGES、VIEWPORTS 逗号分隔，留空用脚本默认的 8 页 × 3 视口；
# 其他参数放 VISUAL_DIFF_ARGS，例如 VISUAL_DIFF_ARGS=--fail-on-diff，完整参数见 scripts/visual-diff.py --help
.PHONY: visual-diff
BASE ?= origin/main
HEAD ?= HEAD
PAGES ?=
VIEWPORTS ?=
VISUAL_DIFF_ARGS ?=
visual-diff:
	uv run --script scripts/visual-diff.py --base "$(BASE)" --head "$(HEAD)" \
		$(if $(PAGES),--pages "$(PAGES)") $(if $(VIEWPORTS),--viewports "$(VIEWPORTS)") $(VISUAL_DIFF_ARGS)

# 部署到 Cloudflare Workers（推送 main 后由 Workers Builds 自动构建部署）
deploy:
	@echo "确保所有更改已提交..."
	@git status
	@echo ""
	@echo "如果以上显示有未提交的更改，请先提交。"
	@echo "准备推送到 main 分支触发自动部署..."
	@read -p "确认推送? (y/n) " -n 1 -r; \
	echo ""; \
	if [[ $$REPLY =~ ^[Yy]$$ ]]; then \
		git push origin main; \
		echo "已推送，Cloudflare Workers Builds 将自动构建部署"; \
	else \
		echo "已取消"; \
	fi

# 上线校验：Workers Builds 构建时把提交 sha 写进线上首页的 <meta name="build">（见 head/meta.html），
# 这里先取源站（Cloudflare Workers）、再取读者实际访问的 EdgeOne，各自和本地记录的 origin/main 比对：
# 源站不对是构建部署的问题，源站对而 EdgeOne 不对是发布后没刷新缓存。
# origin/main 不会自动更新，别处推送过的话先 git fetch。
# 先顺带核对 Twikoo：comments.js 里的客户端版本必须等于后端 GET_FUNC_VERSION（后端在 Vercel 上单独升级），
# 不一致或取不到只打印警告，不影响上线校验的结果。两次请求都是只读的
.PHONY: verify-deploy
SITE_URL ?= https://blog.riba2534.cn/
ORIGIN_URL ?= https://blog-origin.riba2534.cn/
verify-deploy:
	@env_id=$$(sed -nE 's/^twikooEnvId *= *"([^"]+)".*/\1/p' hugo.toml); \
	client=$$(sed -nE 's|.*/vendor/twikoo/([0-9][0-9.]*)/twikoo\.min\.js.*|\1|p' themes/diary/assets/js/modules/comments.js | head -n 1); \
	backend=$$(curl -fsS --max-time 20 -X POST -H 'Content-Type: application/json' -d '{"event":"GET_FUNC_VERSION"}' "$$env_id" 2>/dev/null | sed -nE 's/.*"VERSION":"([^"]+)".*/\1/p'); \
	if [ -z "$$env_id" ] || [ -z "$$client" ] || [ -z "$$backend" ]; then \
		echo "警告：没能核对 Twikoo 版本（后端 $${env_id:-未配置}：$${backend:-取不到}，comments.js 客户端：$${client:-找不到}）" >&2; \
	elif [ "$$backend" != "$$client" ]; then \
		echo "警告：Twikoo 后端是 $${backend}，comments.js 的客户端是 $${client}，两者必须一致。升级后端，或把 static/vendor/twikoo/ 换成对应版本目录" >&2; \
	else \
		echo "Twikoo 前后端版本一致：$${client}"; \
	fi
	@want=$$(git rev-parse origin/main) || exit 1; \
	short_want=$$(printf '%.12s' "$$want"); \
	build_of() { curl -fsS --compressed --max-time 60 -H 'Cache-Control: no-cache' "$$1" | sed -nE 's/.*<meta name="?build"? content="?([0-9a-fA-F]+)"?>.*/\1/p' | head -n 1; }; \
	origin=$$(build_of "$(ORIGIN_URL)"); \
	case "$$want" in \
		"$${origin:-none}"*) ;; \
		*) echo "未部署：源站 $(ORIGIN_URL) 首页是 $${origin:-取不到或没有 build 标记}，origin/main 是 $${short_want}。构建可能还在排队或已失败，到 Cloudflare Dashboard → Workers & Pages → blog → Deployments 看构建日志" >&2; exit 1 ;; \
	esac; \
	edge=$$(build_of "$(SITE_URL)"); \
	case "$$want" in \
		"$${edge:-none}"*) echo "已上线：源站与 EdgeOne 首页都是 $${short_want}" ;; \
		*) echo "未刷新：源站已是 $${short_want}，EdgeOne（$(SITE_URL)）还是 $${edge:-取不到}。看 GitHub Actions 的「EdgeOne 刷新缓存」是否成功，或在本机执行 set -a; . ~/.config/edgeone/main.env; set +a; python3 scripts/edgeone-purge.py" >&2; exit 1 ;; \
	esac
