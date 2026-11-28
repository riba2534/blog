.PHONY: help serve serve-lan server build check clean new preview deploy image-dims

# make check 的产物目录：只用于检查，放在仓库外
CHECK_DIR ?= /tmp/blog-check
# make image-dims 的参数，默认只补缺失项
IMAGE_DIMS_ARGS ?= --missing-only

# 默认目标：显示帮助信息
help:
	@echo "可用的命令："
	@echo "  make serve      - 启动本地开发服务器 (localhost:1313)"
	@echo "  make serve-lan  - 启动局域网可访问的服务器"
	@echo "  make build      - 构建静态网站（与 Cloudflare 相同的 scripts/build.sh）"
	@echo "  make check      - 构建期检查：路径冲突、未使用模板，任何 WARN 都视为失败（输出到 $(CHECK_DIR)）"
	@echo "  make image-dims - 补全 data/images.json 里缺的图片宽高（全量重取：make image-dims IMAGE_DIMS_ARGS=）"
	@echo "  make clean      - 清理生成的文件"
	@echo "  make new        - 创建新文章 (使用: make new title=\"文章标题\")"
	@echo "  make preview    - 构建并预览生产版本"
	@echo "  make deploy     - 推送 main 分支，由 Cloudflare Workers Builds 自动构建部署（需要先提交代码）"

# 启动本地开发服务器
serve:
	hugo server --disableFastRender

# 启动局域网可访问的服务器
serve-lan:
	hugo server --disableFastRender --bind 0.0.0.0

# 兼容旧命令
server: serve-lan

# 构建静态网站
build:
	bash scripts/build.sh

# 构建期检查
check:
	bash scripts/build.sh -d $(CHECK_DIR) --printPathWarnings --printUnusedTemplates --panicOnWarning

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

# 构建并预览生产版本
preview:
	@echo "构建生产版本..."
	HUGO_ENVIRONMENT=production hugo --minify
	@echo "启动预览服务器..."
	cd public && python3 -m http.server 8080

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
