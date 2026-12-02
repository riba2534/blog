#!/usr/bin/env bash
# 站点构建入口：Cloudflare Workers Builds（Dashboard 构建命令）与 make build 共用这一份。
#
# 为什么要有这个脚本：
# - Workers Builds 镜像自带的 Hugo 是 extended 0.147.7，版本由镜像决定、仓库里看不到；
#   这里把版本号和官方 sha256 写死在 git 里，CI 每次下载标准包并校验，版本变化走代码审查。
# - Workers Builds 是浅克隆，GitInfo 拿到的 lastmod 全是 HEAD 提交时间；
#   中文文件名还会被 git 默认的 core.quotepath 转义，Hugo 匹配不上，干脆没有 GitInfo。
#
# 用法：bash scripts/build.sh [额外的 hugo 参数]，参数原样追加在 --gc --minify 之后，
#       相对路径按仓库根目录解释，例如 bash scripts/build.sh -d /tmp/out
# 升级 Hugo：改 HUGO_VERSION 和下面两个 sha256（取自 release 里的 hugo_<版本>_checksums.txt），
#            本机同步 brew upgrade hugo；同时对照 release notes 确认内置 KaTeX 的版本，变了就按 CLAUDE.md
#            「Hugo 版本策略」更新 themes/diary/static/vendor/katex/<版本>/ 与 _partials/head/styles.html 的路径和 integrity。
set -euo pipefail

HUGO_VERSION=0.170.1
# 标准包（非 extended）：0.170 起移除了 LibSass，extended 包只是同一文件的过渡别名
HUGO_SHA256_LINUX_AMD64=841a5462853aefc9942e4de1e8a5d75584b6a5181941e6ad3f1d745190e03cd8
HUGO_SHA256_LINUX_ARM64=6f57f13bc47c000c0d36c7f5a446d6c06f7956d8e102cc2a13735e0c0225b2d2

cd "$(dirname "${BASH_SOURCE[0]}")/.."

log() { printf '[build] %s\n' "$*" >&2; }
die() { printf '[build] 错误：%s\n' "$*" >&2; exit 1; }
banner() {
  printf '\n[build] ======================== 警告 ========================\n' >&2
  for line in "$@"; do printf '[build] %s\n' "$line" >&2; done
  printf '[build] ======================================================\n\n' >&2
}

is_ci() { [ "${CI:-}" = "true" ] || [ "${WORKERS_CI:-}" = "1" ]; }

# 从 `hugo version` 输出（如 "hugo v0.170.1-<hash> linux/amd64 ..."）里取出 x.y.z
version_of() {
  "$1" version 2>/dev/null | sed -nE 's/^hugo v([0-9]+\.[0-9]+\.[0-9]+).*/\1/p'
}

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  else
    shasum -a 256 "$1" | awk '{print $1}'
  fi
}

# 下载并校验锁定版本的 Linux 包，解压到仓库外的缓存目录，结果写入全局变量 HUGO。
# 不用 $(...) 取返回值：bash 在命令替换的子 shell 里会关掉 set -e，中途失败不会立即退出
fetch_hugo_linux() {
  local plat=$1 sha=$2
  local dir="${XDG_CACHE_HOME:-$HOME/.cache}/hugo-bin/${HUGO_VERSION}"
  local tarball="${dir}/hugo_${HUGO_VERSION}_${plat}.tar.gz"
  local url="https://github.com/gohugoio/hugo/releases/download/v${HUGO_VERSION}/hugo_${HUGO_VERSION}_${plat}.tar.gz"
  mkdir -p "$dir"

  if [ -f "$tarball" ] && [ "$(sha256_of "$tarball")" != "$sha" ]; then
    log "缓存的安装包校验不通过，重新下载"
    rm -f "$tarball" "${dir}/hugo"
  fi
  if [ ! -f "$tarball" ]; then
    log "下载 ${url}"
    curl -fsSL --retry 3 --proto '=https' -o "${tarball}.part" "$url"
    local got
    got=$(sha256_of "${tarball}.part")
    if [ "$got" != "$sha" ]; then
      rm -f "${tarball}.part"
      die "sha256 不匹配：期望 ${sha}，实际 ${got}"
    fi
    mv "${tarball}.part" "$tarball"
    rm -f "${dir}/hugo"
  fi
  if [ ! -x "${dir}/hugo" ]; then
    tar -xzf "$tarball" -C "$dir" hugo
  fi
  HUGO="${dir}/hugo"
}

# ---------- 选定 Hugo ----------
case "$(uname -s)" in
  Darwin)
    # 官方只给 macOS 发 .pkg，不在这里安装，只确认本机版本与锁定版本一致
    HUGO=$(command -v hugo || true)
    [ -n "$HUGO" ] || die "没找到 hugo，请先 brew install hugo（需要 v${HUGO_VERSION}）"
    local_ver=$(version_of "$HUGO" || true)
    [ "$local_ver" = "$HUGO_VERSION" ] ||
      die "本机 hugo 是 v${local_ver:-未知}，锁定版本是 v${HUGO_VERSION}。请 brew upgrade hugo；若要换锁定版本，改 scripts/build.sh"
    ;;
  Linux)
    case "$(uname -m)" in
      x86_64 | amd64) plat=linux-amd64 sha=$HUGO_SHA256_LINUX_AMD64 ;;
      aarch64 | arm64) plat=linux-arm64 sha=$HUGO_SHA256_LINUX_ARM64 ;;
      *) die "不支持的架构 $(uname -m)" ;;
    esac
    HUGO=$(command -v hugo || true)
    if [ -z "$HUGO" ] || [ "$(version_of "$HUGO")" != "$HUGO_VERSION" ]; then
      fetch_hugo_linux "$plat" "$sha"
    fi
    ;;
  *)
    die "不支持的系统 $(uname -s)"
    ;;
esac
[ "$(version_of "$HUGO")" = "$HUGO_VERSION" ] || die "${HUGO} 不是 v${HUGO_VERSION}"
log "使用 $("$HUGO" version)"

# ---------- GitInfo 前置条件 ----------
if is_ci; then
  if ! command -v git >/dev/null 2>&1 || ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    banner "构建目录不是 git 仓库，GitInfo 不可用。" \
      "已设置 HUGO_ENABLEGITINFO=false，lastmod 回退为 front matter 日期。"
    export HUGO_ENABLEGITINFO=false
  else
    if [ "$(git rev-parse --is-shallow-repository)" = "true" ]; then
      log "浅克隆，补全提交历史（git fetch --unshallow）"
      # 禁止交互式认证提示，取不到就立刻失败走兜底，而不是卡住构建
      if ! GIT_TERMINAL_PROMPT=0 git fetch --unshallow --quiet; then
        banner "git fetch --unshallow 失败，提交历史不完整。" \
          "已设置 HUGO_ENABLEGITINFO=false，lastmod / sitemap / dateModified 回退为 front matter 日期。" \
          "（浅克隆下的 GitInfo 会把所有文章的修改时间都算成最新一次提交，错误的日期比没有日期更糟）"
        export HUGO_ENABLEGITINFO=false
      fi
    fi
    # 中文文件名默认被转义成 "\346\226\207..."，Hugo 按路径匹配不上，这些文章就没有 GitInfo。
    # Hugo 会过滤传给 git 子进程的环境变量，GIT_CONFIG_* 不生效，只能写进仓库配置
    git config core.quotepath false
  fi
elif command -v git >/dev/null 2>&1 && git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  # 本机不改用户的 git 配置，只提示：不设的话中文文件名的文章本地拿不到 GitInfo，与线上不一致
  if [ "$(git config --get core.quotepath || true)" != "false" ]; then
    log "提示：core.quotepath 不是 false，中文文件名的文章本地构建没有 GitInfo（线上有）。可执行 git config core.quotepath false"
  fi
fi

# ---------- 图片尺寸 ----------
# 正文图和头图的宽高来自 data/images.json（本机用 make image-dims 维护并提交）。
# CI 上只补新文章里还没收录的图片；这一步失败不影响构建：缺尺寸的图片按原样输出单一 src，
# 只是没有 srcset 和宽高
if is_ci; then
  if command -v uv >/dev/null 2>&1; then
    py=(uv run --no-project python3)
  else
    py=(python3)
  fi
  if command -v "${py[0]}" >/dev/null 2>&1; then
    log "补全图片尺寸（scripts/image-dims.py --missing-only）"
    "${py[@]}" scripts/image-dims.py --missing-only --deadline 90 ||
      banner "图片尺寸没有补全，缺尺寸的图片不输出 srcset 和 width/height，加载时可能有布局偏移。" \
        "本机执行 make image-dims 并提交 data/images.json 即可修复。"
  else
    log "没有 python3，跳过图片尺寸补全"
  fi
fi

# ---------- 构建 ----------
# 不加 --panicOnWarning：render-passthrough.html 对写错的公式只 warnf，不应因一篇文章阻断上线
"$HUGO" --gc --minify "$@"

# ---------- 冒烟检查 ----------
out=public
prev=
for arg in "$@"; do
  case "$prev" in -d | --destination) out=$arg ;; esac
  case "$arg" in
    --destination=*) out=${arg#--destination=} ;;
    -d?*) out=${arg#-d} ;;
  esac
  prev=$arg
done
for f in index.html 404.html; do
  [ -s "${out}/${f}" ] || die "冒烟检查失败：${out}/${f} 不存在或为空"
done
ver_re=$(printf '%s' "$HUGO_VERSION" | sed 's/\./\\./g')
grep -Eq "<meta name=\"?generator\"? content=\"?Hugo ${ver_re}\"?>" "${out}/index.html" ||
  die "冒烟检查失败：${out}/index.html 的 generator 不是 Hugo ${HUGO_VERSION}"

# ---------- 站内搜索索引（Pagefind） ----------
# 在 hugo 产物上建索引，写到 ${out}/pagefind/；浏览器只在打开搜索框时才加载（assets/js/modules/search.js）。
# 收录范围由模板决定：page.html 里博客文章的正文带 data-pagefind-body，标题、日期、描述带 data-pagefind-meta。
# 与 Hugo 同样的做法：版本和官方 sha256 写死在这里，下载 pagefind_extended（带中文分词）到仓库外的缓存目录并校验；
# PATH 里已有同版本的 pagefind_extended 时直接用。不用 npx：每次构建都要联网解析 npm 包，版本和来源都不在仓库里。
# 失败策略：下载、校验、建索引任何一步失败，或者一篇都没收录，只打警告横幅并跳过索引，站点照常发布
# （Workers Builds 构建失败会阻断整站部署，搜索不是关键路径），页面上的搜索框显示「搜索暂不可用」。
# 升级：改 PAGEFIND_VERSION 和下面四个 sha256（release 里每个包都有同名的 .sha256 文件），本机 make preview 试一遍搜索
PAGEFIND_VERSION=1.6.0
PAGEFIND_SHA256_LINUX_AMD64=20a992fd64af2ee4fbf39b99245a1135303b6813f79af7ac72a5e27247919b07
PAGEFIND_SHA256_LINUX_ARM64=46bc248d9b9fa361044d90d7adce4e7fb42156da5256c16da3c7ca6fbc15c9eb
PAGEFIND_SHA256_DARWIN_ARM64=4b4b97af1ae233b53a388f1cb180f341c88f1e5e49b12406d9f2e725e8c4e6f8
PAGEFIND_SHA256_DARWIN_AMD64=9bc236d1551fe7fcd6f89eee37320246c2105bb3b8eb5aff58cf2e448b001056
# 正文里不参与检索的部分：每篇都有的修改时间和许可协议、Mermaid 图源码、KaTeX 公式（MathML 和 HTML 各一份）、代码块行号
PAGEFIND_EXCLUDE='.post-last-mod, .post-license, .mermaid, .katex, .lnt'

# 选定 pagefind_extended，路径写入全局变量 PAGEFIND，失败时返回非 0。
# 这个函数在 if 条件里调用，set -e 在里面不生效，每一步都要自己 || return
find_pagefind() {
  local target sha dir tarball url got
  PAGEFIND=$(command -v pagefind_extended || true)
  if [ -n "$PAGEFIND" ] && [ "$("$PAGEFIND" --version 2>/dev/null)" = "pagefind ${PAGEFIND_VERSION}" ]; then
    return 0
  fi
  case "$(uname -s)/$(uname -m)" in
    Linux/x86_64 | Linux/amd64) target=x86_64-unknown-linux-musl sha=$PAGEFIND_SHA256_LINUX_AMD64 ;;
    Linux/aarch64 | Linux/arm64) target=aarch64-unknown-linux-musl sha=$PAGEFIND_SHA256_LINUX_ARM64 ;;
    Darwin/arm64) target=aarch64-apple-darwin sha=$PAGEFIND_SHA256_DARWIN_ARM64 ;;
    Darwin/x86_64) target=x86_64-apple-darwin sha=$PAGEFIND_SHA256_DARWIN_AMD64 ;;
    *) log "Pagefind 没有 $(uname -s)/$(uname -m) 的预编译包"; return 1 ;;
  esac
  dir="${XDG_CACHE_HOME:-$HOME/.cache}/pagefind-bin/${PAGEFIND_VERSION}"
  tarball="${dir}/pagefind_extended-v${PAGEFIND_VERSION}-${target}.tar.gz"
  url="https://github.com/CloudCannon/pagefind/releases/download/v${PAGEFIND_VERSION}/${tarball##*/}"
  PAGEFIND="${dir}/pagefind_extended"
  mkdir -p "$dir" || return 1
  if [ -f "$tarball" ] && [ "$(sha256_of "$tarball")" != "$sha" ]; then
    log "缓存的 Pagefind 安装包校验不通过，重新下载"
    rm -f "$tarball" "$PAGEFIND"
  fi
  if [ ! -f "$tarball" ]; then
    log "下载 ${url}"
    curl -fsSL --retry 3 --connect-timeout 10 --max-time 180 --proto '=https' -o "${tarball}.part" "$url" || return 1
    got=$(sha256_of "${tarball}.part")
    if [ "$got" != "$sha" ]; then
      rm -f "${tarball}.part"
      log "Pagefind 安装包 sha256 不匹配：期望 ${sha}，实际 ${got}"
      return 1
    fi
    mv "${tarball}.part" "$tarball" || return 1
    rm -f "$PAGEFIND"
  fi
  if [ ! -x "$PAGEFIND" ]; then
    tar -xzf "$tarball" -C "$dir" pagefind_extended || return 1
  fi
  [ "$("$PAGEFIND" --version 2>/dev/null)" = "pagefind ${PAGEFIND_VERSION}" ]
}

# 先清掉上次的索引：分片文件名带内容哈希，复用输出目录（如本机的 public/）时不清会越积越多
rm -rf "${out:?}/pagefind"
pagefind_skip="本次构建跳过站内搜索索引，站点照常发布，搜索框会显示「搜索暂不可用」。"
if ! find_pagefind; then
  banner "没有拿到 Pagefind ${PAGEFIND_VERSION}（下载或 sha256 校验失败，详见上方日志）。" "$pagefind_skip"
elif ! "$PAGEFIND" --site "$out" --force-language zh --exclude-selectors "$PAGEFIND_EXCLUDE" --quiet >&2; then
  rm -rf "${out:?}/pagefind"
  banner "Pagefind 建索引失败（详见上方输出）。" "$pagefind_skip"
elif ! grep -Eq '"page_count":[1-9]' "${out}/pagefind/pagefind-entry.json" 2>/dev/null; then
  rm -rf "${out:?}/pagefind"
  banner "站内搜索索引是空的：一篇文章都没收录，检查 page.html 正文容器上的 data-pagefind-body。" "$pagefind_skip"
else
  # 搜索界面是 search.js 用 JS API 自绘的，Pagefind 自带的几套 UI 和高亮脚本用不到，不发布
  rm -f "${out}/pagefind/"pagefind-{ui,modular-ui,component-ui}.{js,css} "${out}/pagefind/pagefind-highlight.js"
  log "站内搜索索引：Pagefind ${PAGEFIND_VERSION}，收录 $(sed -nE 's/.*"page_count":([0-9]+).*/\1/p' "${out}/pagefind/pagefind-entry.json") 篇文章"
fi

# ---------- 构建期检查（目前只告警，不让构建失败） ----------
# 站内链接与锚点：不联网，整站约 0.2s
if command -v python3 >/dev/null 2>&1; then
  python3 scripts/linkcheck.py "$out" >&2 ||
    banner "站内链接检查发现断链、断锚点或找不到的相对路径图片，详见上方 [linkcheck] 输出。" \
      "本机复查：python3 scripts/linkcheck.py ${out}"
else
  log "没有 python3，跳过站内链接检查"
fi

# 文章内容：全站各规则的总数，加本次改动文章（CI 中为 HEAD~1..HEAD）的明细；只读源文件、不联网，约 0.1s。
# --strict 让改动文章有 WARN 时返回非 0，这里只据此打印横幅
if command -v python3 >/dev/null 2>&1; then
  python3 scripts/content-lint.py --strict >&2 ||
    banner "内容检查：本次改动的文章有 WARN，详见上方 [content-lint] 输出。" \
      "本机复查：python3 scripts/content-lint.py --strict <文章.md>"
else
  log "没有 python3，跳过内容检查"
fi

# 体积预算（单个文件、未压缩，1KB = 1024 字节）：防止又引入一个大依赖或把整份数据内联进页面。
# 不扫 pagefind/ 与 vendor/：前者是搜索索引，后者是同源托管的第三方库（Twikoo、Mermaid、字体），都只在用到时才加载
budget_over=()
check_budget() { # <说明> <文件名模式> <上限 KB>
  local f
  while IFS= read -r f; do
    budget_over+=("$1 ${f#"${out}"/}：$(($(wc -c <"$f") / 1024))KB，预算 $3KB")
  done < <(find "$out" -type f -name "$2" -size +"$3"k -not -path "${out}/pagefind/*" -not -path "${out}/vendor/*")
}
check_budget CSS '*.css' 80
check_budget JS '*.js' 20
check_budget HTML '*.html' 700
if [ ${#budget_over[@]} -gt 0 ]; then
  banner "体积超出预算（${#budget_over[@]} 个文件）：" "${budget_over[@]}"
else
  log "体积预算：CSS ≤ 80KB、JS ≤ 20KB、单页 HTML ≤ 700KB，全部通过"
fi

# 图片变换额度：Cloudflare Images 免费计划每月 5000 个唯一变换（format、quality 不计入唯一性），超额后新变换回退原图。
# 统计产物里 /cdn-cgi/image/ 的「源图 + 其余参数」组合数（主站同源与 img 域两种写法按同一张源图算），
# 再加 data/images.json 里 img 域位图的条目数（image-dims 每张一次 format=json）。这是全站被访问一遍的上限
tf_pages=$({ grep -rhoIE "https://[a-z0-9.]+/cdn-cgi/image/[^/\"' ]+/[^\"' <>]+" "$out" || true; } | awk '{
  sub(/^https:\/\/[^\/]+\/cdn-cgi\/image\//, ""); i = index($0, "/"); s = substr($0, i + 1)
  n = split(substr($0, 1, i - 1), a, ","); k = ""
  for (j = 1; j <= n; j++) if (a[j] !~ /^(format|quality|f|q)=/) k = k "," a[j]
  sub(/^https:\/\/img\.riba2534\.cn\//, "", s); print s " " k }' | sort -u | wc -l | tr -d ' ')
tf_dims=$({ grep -E '^  "https://img\.riba2534\.cn/' data/images.json || true; } | { grep -vciE '\.svg": \[' || true; })
if [ $((tf_pages + tf_dims)) -gt 4000 ]; then
  banner "图片唯一变换数 $((tf_pages + tf_dims)) 超过 4000（每月免费额度 5000）：页面 ${tf_pages} 个 + 尺寸查询 ${tf_dims} 个。" \
    "新增档位或换变换 URL 前先到 Dashboard → Images → Transformations 看本月用量。"
else
  log "图片唯一变换数：页面 ${tf_pages} 个 + 尺寸查询 ${tf_dims} 个，每月免费额度 5000"
fi

log "完成：${out}/（Hugo ${HUGO_VERSION}）"
