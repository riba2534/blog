#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.10"
# dependencies = [
#   "pillow>=10",
#   "playwright>=1.49",
# ]
# ///
"""逐像素视觉回归：同一组页面 × 视口，比较 base 与 head 两个构建的截图。

用法（在仓库任意目录执行均可）：
  scripts/visual-diff.py                                   # base=origin/main，head=HEAD
  scripts/visual-diff.py --base origin/main --head WORKTREE   # head 用当前工作区（含未提交、未跟踪的改动）
  scripts/visual-diff.py --base-dir /tmp/a/site --head-dir /tmp/b/site   # 直接比较两个已构建目录
  scripts/visual-diff.py --pages /,/archive/ --viewports 390x844 --fail-on-diff
  make visual-diff BASE=origin/main HEAD=HEAD PAGES=/,/archive/ VIEWPORTS=390x844

流程：
  1. 每个 git ref 用 git worktree add --detach 检出到运行目录，跑仓库自己的 scripts/build.sh 构建，
     完成后 git worktree remove。WORKTREE 先把工作区写成一个临时提交（独立 index，不动暂存区、stash 和分支）。
     构建时 XDG_CONFIG_HOME 指向只含 core.quotepath=false 的目录，中文文件名的文章才有 GitInfo。
  2. 两个构建各起一个本机静态服务（自动选空闲端口），用本机 Google Chrome（Playwright channel=chrome）打开。
  3. 稳定化：prefers-reduced-motion 并关掉所有过渡、关闭平滑滚动与光标、懒加载图片改 eager 并等加载解码、
     先滚动一遍触发懒加载的 Mermaid 并等出 svg、等 document.fonts.ready、页面高度稳定；
     拦截 Cloudflare Web Analytics 与 Twikoo 请求并隐藏 #tcomment，遮住 .post-last-mod（git 时间）。
     外部资源（图床、字体、CDN）经本地磁盘缓存回放，两边拿到同样的字节，重复运行也不重复请求图片变换。
  4. 不截整页长图（超长整页截图本身不稳定，同一构建两次能差几百万像素）：按视口高度分段滚动截图，
     相邻段重叠顶部固定导航的高度，导航下面的内容不会每段都被挡住。
  5. Pillow 逐像素求差，每段输出差异像素数与 bbox。Chrome 偶尔把个别字形画坏，所以有差异的段会换新上下文
     重新加载两边再拍一次，仍有差异才算（每个 页面×视口 最多重试 RETRIES 次，确认一处真差异后不再重试）。
     结果：终端汇总表 + <输出目录>/report.html（只列有差异的段，并排 base / head / diff）。

退出码：0 = 完成（不带 --fail-on-diff 时有差异也是 0）；1 = 有差异且带了 --fail-on-diff；2 = 构建或运行出错。
"""

from __future__ import annotations

import argparse
import asyncio
import contextlib
import datetime as dt
import functools
import hashlib
import html
import http.server
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unicodedata
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import quote, unquote, urlsplit

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageOps

REPO = Path(__file__).resolve().parent.parent
WORKTREE = "WORKTREE"
OUT_ROOT = Path("/tmp/visual-diff")
CACHE_DIR = OUT_ROOT / "cache"
CACHE_TTL = 7 * 86400

DEFAULT_PAGES = [
    "/",
    "/archive/",
    "/blog/2020/mysql基础学习笔记/",
    "/blog/2018/c-cpp-面试知识总结/",
    "/blog/2026/ark-invest-big-ideas-2026/",
    "/blog/2026/深入理解ai-agent的核心机制/",
    "/blog/2026/karpathy的llm知识库-用大模型编译你的个人wiki/",
    "/404.html",
]
DEFAULT_VIEWPORTS = "390x844,1100x800,1440x900"
# 窄于这个宽度的视口按手机模拟（触屏、hover: none、移动端视口规则）
MOBILE_MAX_WIDTH = 767
# 这些主机的请求直接中止：Cloudflare Web Analytics 与 Twikoo 后端
BLOCKED_HOSTS = ("static.cloudflareinsights.com", "twikoo.riba2534.cn")
# 随构建时间或 git 时间变化的元素：保留占位，只隐藏内容
DEFAULT_MASKS = [".post-last-mod"]
# 每个 页面×视口 最多重新加载几次来排除偶发绘制问题
RETRIES = 3

# 在任何页面脚本之前注入：样式尽早生效（#tcomment 一开始就是 display:none，评论懒加载永远不会触发）
INIT_JS = r"""
((css) => {
  const add = () => {
    if (document.getElementById('__visual_diff_style')) return true;
    const root = document.head || document.documentElement;
    if (!root) return false;
    const style = document.createElement('style');
    style.id = '__visual_diff_style';
    style.textContent = css;
    root.appendChild(style);
    return true;
  };
  if (!add()) {
    const mo = new MutationObserver(() => { if (add()) mo.disconnect(); });
    mo.observe(document, { childList: true, subtree: true });
  }
  document.addEventListener('DOMContentLoaded', () => {
    for (const img of document.querySelectorAll('img[loading="lazy"]')) img.loading = 'eager';
  }, { once: true });
})(%s);
"""

# 页面加载后跑一次：滚一遍触发懒加载内容，等 Mermaid、图片、字体，回到顶部等高度稳定
PREPARE_JS = r"""
async (step) => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const frames = (n) => new Promise((r) => {
    const tick = () => (--n <= 0 ? r() : requestAnimationFrame(tick));
    requestAnimationFrame(tick);
  });
  const deadline = Date.now() + 30000;
  const doc = document.documentElement;
  for (const img of document.querySelectorAll('img[loading="lazy"]')) img.loading = 'eager';

  for (let y = 0; y < doc.scrollHeight; y += step) {
    window.scrollTo({ top: y, left: 0, behavior: 'instant' });
    await frames(2);
  }
  window.scrollTo({ top: doc.scrollHeight, left: 0, behavior: 'instant' });
  await frames(2);

  const mermaidPending = () =>
    [...document.querySelectorAll('.mermaid')].filter((n) => !n.querySelector('svg')).length;
  while (mermaidPending() && Date.now() < deadline) await sleep(100);

  const imgs = [...document.images];
  await Promise.race([
    Promise.all(imgs.map((img) => img.complete ? null : new Promise((r) => {
      img.addEventListener('load', r, { once: true });
      img.addEventListener('error', r, { once: true });
    }))),
    sleep(Math.max(0, deadline - Date.now())),
  ]);
  await Promise.all(imgs.map((img) => (img.complete && img.naturalWidth ? img.decode().catch(() => {}) : null)));
  await document.fonts.ready;

  // 顶部固定/吸顶的横条（移动端导航等）在滚动状态下的覆盖高度：分段时相邻段重叠这么多
  window.scrollTo({ top: Math.min(doc.scrollHeight / 2, 2000), left: 0, behavior: 'instant' });
  await frames(3);
  let cover = 0;
  const seen = new Set();
  for (const x of [0.1, 0.5, 0.9].map((f) => Math.floor(innerWidth * f))) {
    for (let el = document.elementFromPoint(x, 1); el && el !== document.body && el !== doc; el = el.parentElement) {
      if (seen.has(el)) continue;
      seen.add(el);
      const pos = getComputedStyle(el).position;
      if (pos !== 'fixed' && pos !== 'sticky') continue;
      const r = el.getBoundingClientRect();
      if (r.top <= 1 && r.bottom > 0 && r.width >= innerWidth * 0.6 && r.height < innerHeight * 0.3) {
        cover = Math.max(cover, Math.ceil(r.bottom));
      }
    }
  }

  window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
  let height = -1;
  for (let same = 0; same < 3 && Date.now() < deadline + 5000; ) {
    await frames(2);
    const h = doc.scrollHeight;
    if (h === height) same++;
    else { same = 0; height = h; }
  }
  await document.fonts.ready;
  return {
    height,
    cover,
    mermaidPending: mermaidPending(),
    brokenImages: imgs.filter((img) => img.isConnected && img.complete && !img.naturalWidth && img.getClientRects().length).length,
  };
}
"""

SCROLL_JS = r"""
async (y) => {
  window.scrollTo({ top: y, left: 0, behavior: 'instant' });
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  await document.fonts.ready;
  return window.scrollY;
}
"""


class Fail(Exception):
    """可预期的错误：打印信息后以退出码 2 结束"""


# ---------------------------------------------------------------- 参数


def parse_pages(value: str | None) -> list[str]:
    if not value:
        return list(DEFAULT_PAGES)
    path = Path(value).expanduser()
    if path.is_file():
        items = [ln.split("#", 1)[0].strip() for ln in path.read_text(encoding="utf-8").splitlines()]
    else:
        items = [s.strip() for s in value.split(",")]
    pages = []
    for p in filter(None, items):
        p = unquote(urlsplit(p).path or "/") if "://" in p else p
        pages.append(p if p.startswith("/") else "/" + p)
    if not pages:
        raise Fail(f"--pages 没有解析出页面：{value}")
    return pages


def parse_viewports(value: str | None) -> list[tuple[int, int]]:
    out = []
    for item in (value or DEFAULT_VIEWPORTS).split(","):
        item = item.strip().lower()
        if not item:
            continue
        try:
            w, h = (int(x) for x in item.split("x"))
        except ValueError:
            raise Fail(f"视口格式应为 宽x高，例如 390x844：{item}") from None
        out.append((w, h))
    if not out:
        raise Fail("--viewports 为空")
    return out


# ---------------------------------------------------------------- git 与构建


def git(*args: str, env: dict | None = None) -> str:
    r = subprocess.run(["git", *args], cwd=REPO, env=env, capture_output=True, text=True)
    if r.returncode:
        raise Fail(f"git {' '.join(args)} 失败：{r.stderr.strip() or r.stdout.strip()}")
    return r.stdout.strip()


def snapshot_worktree() -> tuple[str, bool]:
    """把当前工作区（含未提交与未跟踪文件，遵守 .gitignore）写成一个不挂在任何分支上的提交。
    用临时 index，不碰真实暂存区和 stash。返回 (提交, 是否有未提交改动)。"""
    head = git("rev-parse", "HEAD")
    with tempfile.TemporaryDirectory(prefix="visual-diff-index-") as tmp:
        index = Path(tmp) / "index"
        real = Path(git("rev-parse", "--path-format=absolute", "--git-path", "index"))
        env = {**os.environ, "GIT_INDEX_FILE": str(index)}
        if real.is_file():
            shutil.copyfile(real, index)  # 带着 stat 信息，add -A 只需重新哈希改过的文件
        else:
            git("read-tree", "HEAD", env=env)
        git("add", "-A", ":/", env=env)
        tree = git("write-tree", env=env)
    if tree == git("rev-parse", "HEAD^{tree}"):
        return head, False
    ident = {
        "GIT_AUTHOR_NAME": "visual-diff",
        "GIT_AUTHOR_EMAIL": "visual-diff@localhost",
        "GIT_COMMITTER_NAME": "visual-diff",
        "GIT_COMMITTER_EMAIL": "visual-diff@localhost",
    }
    return git("commit-tree", tree, "-p", head, "-m", "visual-diff: 工作区快照", env={**os.environ, **ident}), True


def resolve(ref: str) -> tuple[str, str]:
    """返回 (提交 sha, 展示用描述)"""
    if ref == WORKTREE:
        sha, dirty = snapshot_worktree()
        return sha, f"工作区（{'含未提交改动' if dirty else '无未提交改动'}，HEAD {git('rev-parse', '--short', 'HEAD')}）"
    r = subprocess.run(["git", "rev-parse", "--verify", "--quiet", f"{ref}^{{commit}}"], cwd=REPO, capture_output=True, text=True)
    if r.returncode:
        raise Fail(f"找不到 git ref：{ref}（要比较当前工作区用 --head {WORKTREE}）")
    sha = r.stdout.strip()
    return sha, f"{ref}（{sha[:12]}）"


def xdg_config_home() -> Path:
    """只含 core.quotepath=false 的 XDG 配置目录：Hugo 会过滤 git 子进程的 GIT_CONFIG_* 环境变量，
    但 git 仍会读 $XDG_CONFIG_HOME/git/config，这样不用改任何仓库或用户的 git 配置"""
    xdg = OUT_ROOT / "xdg"
    (xdg / "git").mkdir(parents=True, exist_ok=True)
    (xdg / "git" / "config").write_text("[core]\n\tquotepath = false\n", encoding="utf-8")
    return xdg


def build(src: Path, out: Path, log: Path) -> None:
    env = {**os.environ, "XDG_CONFIG_HOME": str(xdg_config_home())}
    # 不让 build.sh 走 CI 分支：CI 分支会 git config（写进共享的仓库配置）并请求图片尺寸
    for key in ("CI", "WORKERS_CI"):
        env.pop(key, None)
    with log.open("w", encoding="utf-8") as fh:
        r = subprocess.run(["bash", "scripts/build.sh", "-d", str(out)], cwd=src, env=env, stdout=fh, stderr=subprocess.STDOUT)
    if r.returncode:
        tail = "".join(log.read_text(encoding="utf-8", errors="replace").splitlines(keepends=True)[-15:])
        raise Fail(f"构建失败（{src}），日志 {log}：\n{tail}")


@dataclass
class Side:
    name: str
    desc: str
    site: Path
    url: str = ""


def prepare_sides(args, run_dir: Path, worktrees: list[Path], built: list[Path]) -> tuple[Side, Side]:
    """解析 base/head，必要时检出并构建。检出的 worktree 与构建目录追加到传入的列表里，由调用方清理"""
    specs = {}
    for name in ("base", "head"):
        d = getattr(args, f"{name}_dir")
        if d:
            site = Path(d).expanduser().resolve()
            if not (site / "index.html").is_file():
                raise Fail(f"--{name}-dir 不是构建好的站点（缺 index.html）：{site}")
            specs[name] = ("dir", site, f"目录 {site}")
        else:
            sha, desc = resolve(getattr(args, name))
            specs[name] = ("ref", sha, desc)

    jobs = {}  # sha -> (src, out, log)
    sites = {}
    for name, (kind, value, _desc) in specs.items():
        if kind == "dir":
            sites[name] = value
            continue
        if value not in jobs:
            src = run_dir / f"src-{name}"
            out = run_dir / f"site-{name}"
            git("worktree", "add", "--detach", "--quiet", str(src), value)
            worktrees.append(src)
            built.append(out)
            jobs[value] = (src, out, run_dir / f"build-{name}.log")
        sites[name] = jobs[value][1]

    if jobs:
        t0 = time.monotonic()
        print(f"构建 {len(jobs)} 个版本 …", flush=True)
        with ThreadPoolExecutor(max_workers=len(jobs)) as pool:
            for fut in [pool.submit(build, *job) for job in jobs.values()]:
                fut.result()
        print(f"构建完成，{time.monotonic() - t0:.1f}s", flush=True)
    return Side("base", specs["base"][2], sites["base"]), Side("head", specs["head"][2], sites["head"])


def remove_worktrees(paths: list[Path]) -> None:
    for p in paths:
        r = subprocess.run(["git", "worktree", "remove", "--force", str(p)], cwd=REPO, capture_output=True, text=True)
        if r.returncode:
            print(f"警告：git worktree remove {p} 失败：{r.stderr.strip()}", file=sys.stderr)


# ---------------------------------------------------------------- 本机静态服务


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript",
        ".mjs": "text/javascript",
        ".css": "text/css",
        ".json": "application/json",
        ".svg": "image/svg+xml",
        ".avif": "image/avif",
        ".webp": "image/webp",
        ".woff2": "font/woff2",
        ".xml": "application/xml",
        ".wasm": "application/wasm",
    }

    def log_message(self, *args) -> None:
        pass


class Server(http.server.ThreadingHTTPServer):
    daemon_threads = True

    def handle_error(self, request, client_address) -> None:
        pass  # 浏览器中途断开连接之类，不刷屏


def start_server(site: Path) -> tuple[Server, str]:
    srv = Server(("127.0.0.1", 0), functools.partial(Handler, directory=str(site)))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, f"http://127.0.0.1:{srv.server_address[1]}"


# ---------------------------------------------------------------- 外部资源缓存


class ExternalCache:
    """外部请求（图床、字体、CDN）走磁盘缓存回放：两边拿到同样的字节，重复运行不再请求 Cloudflare 图片变换。
    Playwright 开启路由后浏览器自带 HTTP 缓存失效，这里同时承担缓存的作用。"""

    DROP = {"content-encoding", "content-length", "transfer-encoding", "connection", "keep-alive"}

    def __init__(self, enabled: bool):
        self.enabled = enabled
        self.inflight: dict[str, asyncio.Future] = {}
        self.failed: dict[str, str] = {}
        self.fetched = 0
        if enabled:
            CACHE_DIR.mkdir(parents=True, exist_ok=True)

    def _load(self, key: str):
        meta, body = CACHE_DIR / f"{key}.json", CACHE_DIR / f"{key}.bin"
        try:
            if time.time() - meta.stat().st_mtime > CACHE_TTL:
                return None
            info = json.loads(meta.read_text(encoding="utf-8"))
            return info["status"], info["headers"], body.read_bytes()
        except (OSError, ValueError, KeyError):
            return None

    def _save(self, key: str, entry) -> None:
        status, headers, body = entry
        tmp = CACHE_DIR / f"{key}.bin.{os.getpid()}"
        tmp.write_bytes(body)
        tmp.replace(CACHE_DIR / f"{key}.bin")
        (CACHE_DIR / f"{key}.json").write_text(json.dumps({"status": status, "headers": headers}), encoding="utf-8")

    async def _fetch(self, route, key: str):
        entry = self._load(key) if self.enabled else None
        if entry is None:
            for attempt in range(3):  # CDN 偶发超时或断连时重试，两边共用这次结果，不会一边有一边没有
                try:
                    resp = await route.fetch(timeout=30000)
                    break
                except Exception:
                    if attempt == 2:
                        raise
                    await asyncio.sleep(1 + attempt)
            body = await resp.body()
            headers = {k: v for k, v in resp.headers.items() if k.lower() not in self.DROP}
            entry = (resp.status, headers, body)
            self.fetched += 1
            if self.enabled and resp.status == 200:
                await asyncio.to_thread(self._save, key, entry)
        return entry

    async def handle(self, route) -> None:
        request = route.request
        url = request.url
        host = urlsplit(url).hostname or ""
        if host in BLOCKED_HOSTS or "twikoo" in url:
            await route.abort()
            return
        if request.method != "GET":
            await route.continue_()
            return
        key = hashlib.sha256(f"{url}\n{request.headers.get('accept', '')}".encode()).hexdigest()
        fut = self.inflight.get(key)
        if fut is None:
            fut = asyncio.ensure_future(self._fetch(route, key))
            self.inflight[key] = fut
        try:
            status, headers, body = await asyncio.shield(fut)
        except Exception as exc:  # 失败结果也留在 inflight 里：本次运行里这个资源两边都一致地加载失败
            self.failed[url] = f"{type(exc).__name__}: {str(exc).splitlines()[0] if str(exc) else ''}"
            await route.abort()
            return
        await route.fulfill(status=status, headers=headers, body=body)


# ---------------------------------------------------------------- 截图与求差


@dataclass
class SegDiff:
    index: int
    y_base: int
    y_head: int
    pixels: int
    bbox: tuple[int, int, int, int]
    files: dict[str, str] = field(default_factory=dict)


@dataclass
class Result:
    page: str
    viewport: tuple[int, int]
    status: dict[str, int] = field(default_factory=dict)
    height: dict[str, int] = field(default_factory=dict)
    warnings: list[str] = field(default_factory=list)
    segments: int = 0
    diffs: list[SegDiff] = field(default_factory=list)
    unsaved: int = 0
    flaky: int = 0
    error: str = ""

    @property
    def pixels(self) -> int:
        return sum(d.pixels for d in self.diffs)

    @property
    def changed(self) -> bool:
        return bool(self.error or self.diffs or self.height.get("base") != self.height.get("head"))


def compare(a: bytes, b: bytes):
    """返回 (差异像素数, bbox, 解码后的图)；完全一致时 bbox 为 None"""
    if a == b:
        return 0, None, None
    ia, ib = Image.open(io.BytesIO(a)).convert("RGB"), Image.open(io.BytesIO(b)).convert("RGB")
    if ia.size != ib.size:  # 正常不会发生（同一视口），保险起见按左上角对齐、空白处填品红
        size = (max(ia.width, ib.width), max(ia.height, ib.height))
        canvases = []
        for im in (ia, ib):
            canvas = Image.new("RGB", size, (255, 0, 255))
            canvas.paste(im, (0, 0))
            canvases.append(canvas)
        ia, ib = canvases
    r, g, bl = ImageChops.difference(ia, ib).split()
    mask = ImageChops.lighter(ImageChops.lighter(r, g), bl).point(lambda v: 255 if v else 0)
    bbox = mask.getbbox()
    if not bbox:
        return 0, None, None
    return mask.histogram()[255], bbox, (ia, ib, mask)


def save_diff(images, bbox, folder: Path, stem: str) -> dict[str, str]:
    ia, ib, mask = images
    folder.mkdir(parents=True, exist_ok=True)
    over = Image.blend(ImageOps.grayscale(ib).convert("RGB"), Image.new("RGB", ib.size, "white"), 0.65)
    over.paste((230, 0, 0), mask=mask.filter(ImageFilter.MaxFilter(3)))  # 加粗一圈，单像素差异也看得见
    x0, y0, x1, y1 = bbox
    ImageDraw.Draw(over).rectangle((x0 - 3, y0 - 3, x1 + 2, y1 + 2), outline=(255, 0, 255), width=2)
    files = {}
    for kind, im in (("base", ia), ("head", ib), ("diff", over)):
        path = folder / f"{stem}-{kind}.png"
        im.save(path, optimize=False, compress_level=3)
        files[kind] = str(path)
    return files


def slug(page: str) -> str:
    s = page.strip("/").replace("/", "_") or "home"
    return "".join(c if c.isalnum() or c in "-_." else "-" for c in s)[:80]


class Runner:
    def __init__(self, args, base: Side, head: Side, run_dir: Path):
        self.args = args
        self.sides = {"base": base, "head": head}
        self.run_dir = run_dir
        self.cache = ExternalCache(not args.no_cache)
        masks = DEFAULT_MASKS + [m.strip() for m in (args.mask or "").split(",") if m.strip()]
        # :not(#…) 把特异性抬到 id 级，压过主题里带 !important 的同名声明。
        # 关掉所有过渡：主题的 reduced-motion 规则给每个元素 transition-duration: 0.01ms（transition-property 默认 all），
        # Mermaid 改完样式立刻量尺寸时量到的是过渡起点，图会渲染成一片空白；不开过渡时最终样式立即生效，终态与正常访问一致
        x = "*:not(#__visual_diff__)"
        css = "\n".join(
            [
                f"{x}, {x}::before, {x}::after {{ transition: none !important; caret-color: transparent !important; }}",
                f"html:not(#__visual_diff__), {x} {{ scroll-behavior: auto !important; }}",
                "#tcomment:not(#__visual_diff__) { display: none !important; }",
                *(f"{m}:not(#__visual_diff__) {{ visibility: hidden !important; }}" for m in masks),
            ]
        )
        self.init_js = INIT_JS % json.dumps(css)
        self.done = 0
        self.total = 0

    async def open(self, browser, side: str, vp: tuple[int, int], page_path: str):
        w, h = vp
        mobile = w <= MOBILE_MAX_WIDTH
        ctx = await browser.new_context(
            viewport={"width": w, "height": h},
            device_scale_factor=self.args.dpr,
            is_mobile=mobile,
            has_touch=mobile,
            reduced_motion="reduce",
            color_scheme="light",
            locale="zh-CN",
            timezone_id="Asia/Shanghai",
        )
        await ctx.add_init_script(self.init_js)
        local = self.sides[side].url
        await ctx.route(lambda u: not u.startswith(local), self.cache.handle)
        page = await ctx.new_page()
        resp = await page.goto(local + quote(page_path, safe="/%?=&#:"), wait_until="load", timeout=90000)
        return ctx, page, (resp.status if resp else 0)

    async def load(self, browser, vp: tuple[int, int], page_path: str, ctxs: list):
        """两边各开一个新上下文加载并稳定页面。上下文追加到 ctxs，由调用方关闭"""
        opened = await asyncio.gather(*(self.open(browser, s, vp, page_path) for s in ("base", "head")))
        ctxs.extend(c for c, _, _ in opened)
        pages = {"base": opened[0][1], "head": opened[1][1]}
        info = await asyncio.gather(*(p.evaluate(PREPARE_JS, vp[1]) for p in pages.values()))
        return pages, {"base": opened[0][2], "head": opened[1][2]}, dict(zip(("base", "head"), info))

    async def shoot(self, page, y: int):
        actual = await page.evaluate(SCROLL_JS, y)
        png = await page.screenshot(type="png", animations="disabled", caret="hide")
        return actual, png

    async def run_one(self, browser, page_path: str, vp: tuple[int, int]) -> Result:
        res = Result(page_path, vp)
        ctxs: list = []
        try:
            pages, res.status, info = await self.load(browser, vp, page_path, ctxs)
            vw, vh = vp
            for side, i in info.items():
                res.height[side] = i["height"]
                if i["mermaidPending"]:
                    res.warnings.append(f"{side} 有 {i['mermaidPending']} 张 Mermaid 图没渲染出来")
                if i["brokenImages"]:
                    res.warnings.append(f"{side} 有 {i['brokenImages']} 张图片加载失败")
                if res.status[side] != 200:
                    res.warnings.append(f"{side} HTTP {res.status[side]}")
            cover = max(i["cover"] for i in info.values())
            step = vh - cover if cover < vh // 3 else vh
            height = max(res.height.values())
            positions = [0]
            while positions[-1] + vh < height:
                positions.append(min(positions[-1] + step, height - vh))
            res.segments = len(positions)

            vp_dir = self.run_dir / "diffs" / f"{slug(page_path)}" / f"{vw}x{vh}"
            confirmed, retries = False, RETRIES
            for idx, y in enumerate(positions):
                (yb, pb), (yh, ph) = await asyncio.gather(self.shoot(pages["base"], y), self.shoot(pages["head"], y))
                pixels, bbox, images = await asyncio.to_thread(compare, pb, ph)
                if pixels > self.args.threshold and not confirmed and retries:
                    # Chrome 偶尔会把几个字形画坏（一小块深色方块），坏的瓦片原地重拍还在。
                    # 两边都换新上下文重新加载再拍这一段；仍有差异就是真差异，这一页之后不再重试
                    retries -= 1
                    for ctx in ctxs:
                        await ctx.close()
                    ctxs.clear()
                    pages, _, _ = await self.load(browser, vp, page_path, ctxs)
                    (yb, pb), (yh, ph) = await asyncio.gather(self.shoot(pages["base"], y), self.shoot(pages["head"], y))
                    pixels, bbox, images = await asyncio.to_thread(compare, pb, ph)
                    if pixels > self.args.threshold:
                        confirmed = True
                    else:
                        res.flaky += 1
                if pixels > self.args.threshold:
                    d = SegDiff(idx, yb, yh, pixels, bbox)
                    if len(res.diffs) < self.args.max_shots:
                        d.files = await asyncio.to_thread(save_diff, images, bbox, vp_dir, f"seg{idx:03d}")
                    else:
                        res.unsaved += 1
                    res.diffs.append(d)
        except Exception as exc:  # 单页失败不影响其他页
            res.error = f"{type(exc).__name__}: {str(exc).splitlines()[0] if str(exc) else ''}"
        finally:
            for ctx in ctxs:
                await ctx.close()
            self.done += 1
            mark = "错误" if res.error else (f"{len(res.diffs)} 段有差异" if res.changed else "一致")
            print(f"  [{self.done}/{self.total}] {page_path} {vp[0]}x{vp[1]}：{res.segments} 段，{mark}", flush=True)
        return res

    async def run(self, pages: list[str], viewports: list[tuple[int, int]]) -> list[Result]:
        from playwright.async_api import async_playwright

        tasks = [(p, vp) for p in pages for vp in viewports]
        self.total = len(tasks)
        sem = asyncio.Semaphore(self.args.jobs)
        async with async_playwright() as pw:
            try:
                browser = await pw.chromium.launch(channel="chrome", headless=True)
            except Exception as exc:
                raise Fail(f"启动本机 Google Chrome 失败（Playwright channel=chrome，不下载 Chromium）：{exc}") from None

            async def guarded(p, vp):
                async with sem:
                    return await self.run_one(browser, p, vp)

            try:
                return list(await asyncio.gather(*(guarded(p, vp) for p, vp in tasks)))
            finally:
                await browser.close()


# ---------------------------------------------------------------- 输出


def width_of(s: str) -> int:
    return sum(2 if unicodedata.east_asian_width(c) in "WF" else 1 for c in s)


def pad(s: str, w: int) -> str:
    return s + " " * max(0, w - width_of(s))


def print_table(results: list[Result]) -> None:
    rows = [("页面", "视口", "高度 base→head", "段数", "差异段", "差异像素")]
    for r in results:
        hb, hh = r.height.get("base", "?"), r.height.get("head", "?")
        rows.append(
            (
                r.page,
                f"{r.viewport[0]}x{r.viewport[1]}",
                f"{hb}" if hb == hh else f"{hb}→{hh}",
                str(r.segments),
                "错误" if r.error else str(len(r.diffs)),
                f"{r.pixels:,}",
            )
        )
    widths = [max(width_of(row[i]) for row in rows) for i in range(len(rows[0]))]
    for n, row in enumerate(rows):
        print("  ".join(pad(c, w) for c, w in zip(row, widths)).rstrip())
        if n == 0:
            print("  ".join("-" * w for w in widths))


def write_report(path: Path, results: list[Result], base: Side, head: Side, meta: dict) -> None:
    def rel(p: str) -> str:
        return quote(os.path.relpath(p, path.parent))

    e = html.escape
    changed = [r for r in results if r.changed]
    out = [
        "<!doctype html><meta charset=utf-8><title>visual-diff</title>",
        "<style>body{font:14px/1.5 -apple-system,system-ui,sans-serif;margin:24px;color:#222}"
        "table{border-collapse:collapse;margin:12px 0}td,th{border:1px solid #ddd;padding:4px 8px;text-align:left}"
        "tr.diff td{background:#fff3f3}.seg{margin:20px 0;padding-top:12px;border-top:1px solid #eee}"
        ".row{display:flex;gap:8px;align-items:flex-start}.row figure{margin:0;flex:1;min-width:0}"
        ".row img{width:100%;border:1px solid #ccc}figcaption{color:#666;font-size:12px}code{background:#f5f5f5;padding:0 3px}"
        ".warn{color:#b45309}</style>",
        "<h1>visual-diff</h1>",
        f"<p>base：{e(base.desc)}<br>head：{e(head.desc)}<br>"
        f"阈值：每段差异像素 &gt; {meta['threshold']} 计为差异；DPR {meta['dpr']}；耗时 {meta['elapsed']:.0f}s；{e(meta['when'])}</p>",
        f"<p><b>{'有差异' if changed else '没有差异'}</b>：{len(changed)}/{len(results)} 个页面×视口，"
        f"差异段 {sum(len(r.diffs) for r in results)}，重拍后一致 {sum(r.flaky for r in results)} 段。</p>",
        "<table><tr><th>页面</th><th>视口</th><th>高度 base→head</th><th>段数</th><th>差异段</th><th>差异像素</th><th>备注</th></tr>",
    ]
    for r in results:
        hb, hh = r.height.get("base", "?"), r.height.get("head", "?")
        notes = ([f"错误：{r.error}"] if r.error else []) + r.warnings
        anchor = f"<a href='#{e(slug(r.page))}-{r.viewport[0]}'>{len(r.diffs)}</a>" if r.diffs else str(len(r.diffs))
        out.append(
            f"<tr class='{'diff' if r.changed else ''}'><td><code>{e(r.page)}</code></td><td>{r.viewport[0]}x{r.viewport[1]}</td>"
            f"<td>{hb if hb == hh else f'{hb}→{hh}'}</td><td>{r.segments}</td><td>{anchor}</td><td>{r.pixels:,}</td>"
            f"<td class=warn>{e('；'.join(notes))}</td></tr>"
        )
    out.append("</table>")
    for r in results:
        if not r.diffs:
            continue
        out.append(f"<h2 id='{e(slug(r.page))}-{r.viewport[0]}'><code>{e(r.page)}</code> {r.viewport[0]}x{r.viewport[1]}</h2>")
        if r.unsaved:
            out.append(f"<p class=warn>另有 {r.unsaved} 段有差异但没保存截图（--max-shots）。</p>")
        for d in r.diffs:
            x0, y0, x1, y1 = d.bbox
            pos = f"scrollY {d.y_base}" if d.y_base == d.y_head else f"scrollY base {d.y_base} / head {d.y_head}"
            out.append(
                f"<div class=seg><b>第 {d.index} 段</b>（{pos}）：{d.pixels:,} 像素，"
                f"bbox x {x0}–{x1}、y {y0}–{y1}（段内坐标，{x1 - x0}×{y1 - y0}）"
            )
            if d.files:
                out.append("<div class=row>")
                for kind in ("base", "head", "diff"):
                    src = rel(d.files[kind])
                    out.append(f"<figure><a href='{src}'><img src='{src}' loading=lazy></a><figcaption>{kind}</figcaption></figure>")
                out.append("</div>")
            out.append("</div>")
    path.write_text("\n".join(out), encoding="utf-8")


# ---------------------------------------------------------------- 入口


def main() -> int:
    ap = argparse.ArgumentParser(
        description="逐像素视觉回归：比较 base 与 head 两个构建在多个页面 × 视口下的截图",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="默认页面：\n  " + "\n  ".join(DEFAULT_PAGES) + f"\n默认视口：{DEFAULT_VIEWPORTS}",
    )
    ap.add_argument("--base", default="origin/main", help="基线 git ref（默认 origin/main）")
    ap.add_argument("--head", default="HEAD", help=f"对比 git ref（默认 HEAD）；{WORKTREE} 表示当前工作区，含未提交和未跟踪的改动")
    ap.add_argument("--base-dir", help="直接用已构建的基线站点目录（替代 --base）")
    ap.add_argument("--head-dir", help="直接用已构建的对比站点目录（替代 --head）")
    ap.add_argument("--pages", help="页面路径，逗号分隔，或每行一个路径的文件（# 开头为注释）")
    ap.add_argument("--viewports", help=f"视口，逗号分隔的 宽x高（默认 {DEFAULT_VIEWPORTS}）；宽 ≤{MOBILE_MAX_WIDTH} 按手机模拟")
    ap.add_argument("--threshold", type=int, default=0, help="每段允许的差异像素数，超过才算差异（默认 0）")
    ap.add_argument("--fail-on-diff", action="store_true", help="有差异时退出码为 1")
    ap.add_argument("--jobs", type=int, default=4, help="同时比较的 页面×视口 数（默认 4，每个占两个标签页）")
    ap.add_argument("--dpr", type=float, default=1, help="devicePixelRatio（默认 1；2 更接近视网膜屏，但更慢，图片也会取更大的档位（可能产生新的图片变换））")
    ap.add_argument("--mask", help=f"额外要遮住的 CSS 选择器，逗号分隔（默认已遮 {', '.join(DEFAULT_MASKS)}）")
    ap.add_argument("--max-shots", type=int, default=20, help="每个 页面×视口 最多保存多少段差异截图（默认 20）")
    ap.add_argument("--out", help="输出目录（默认 /tmp/visual-diff/<时间戳>）")
    ap.add_argument("--keep-sites", action="store_true", help="保留从 git ref 构建出的站点目录（默认结束时删除）")
    ap.add_argument("--no-cache", action="store_true", help=f"外部资源不读写磁盘缓存（{CACHE_DIR}）")
    args = ap.parse_args()

    t0 = time.monotonic()
    stamp = dt.datetime.now().strftime("%Y%m%d-%H%M%S")
    run_dir = Path(args.out).expanduser().resolve() if args.out else OUT_ROOT / stamp
    if not args.out:
        n = 1
        while run_dir.exists():
            n += 1
            run_dir = OUT_ROOT / f"{stamp}-{n}"
    run_dir.mkdir(parents=True, exist_ok=True)

    worktrees: list[Path] = []
    built: list[Path] = []
    servers: list[Server] = []
    try:
        pages = parse_pages(args.pages)
        viewports = parse_viewports(args.viewports)
        try:
            base, head = prepare_sides(args, run_dir, worktrees, built)
        finally:
            remove_worktrees(worktrees)  # 构建产物在 worktree 外，构建完就可以移除
        for side in (base, head):
            srv, side.url = start_server(side.site)
            servers.append(srv)
        print(f"base：{base.desc} → {base.url}\nhead：{head.desc} → {head.url}")
        print(f"截图：{len(pages)} 页 × {len(viewports)} 视口，并发 {args.jobs}", flush=True)
        runner = Runner(args, base, head, run_dir)
        results = asyncio.run(runner.run(pages, viewports))
    except Fail as exc:
        print(f"错误：{exc}", file=sys.stderr)
        with contextlib.suppress(OSError):
            run_dir.rmdir()  # 只在还是空目录时删掉；有构建日志就留着
        return 2
    except KeyboardInterrupt:
        print("已中断", file=sys.stderr)
        return 130
    finally:
        for srv in servers:
            srv.shutdown()
            srv.server_close()
        if not args.keep_sites:
            for p in built:
                shutil.rmtree(p, ignore_errors=True)

    elapsed = time.monotonic() - t0
    report = run_dir / "report.html"
    write_report(
        report,
        results,
        base,
        head,
        {"threshold": args.threshold, "dpr": args.dpr, "elapsed": elapsed, "when": dt.datetime.now().isoformat(timespec="seconds")},
    )
    print()
    print_table(results)
    print()
    for r in results:
        for d in r.diffs[:5]:
            x0, y0, x1, y1 = d.bbox
            print(
                f"  {r.page} {r.viewport[0]}x{r.viewport[1]} 第 {d.index} 段 scrollY {d.y_head}：{d.pixels:,} 像素，bbox ({x0},{y0})–({x1},{y1})"
            )
        if len(r.diffs) > 5:
            print(f"  {r.page} {r.viewport[0]}x{r.viewport[1]} 另有 {len(r.diffs) - 5} 段")
        for w in ([f"错误：{r.error}"] if r.error else []) + r.warnings:
            print(f"  {r.page} {r.viewport[0]}x{r.viewport[1]}：{w}")
    if runner.cache.failed:
        url, err = next(iter(runner.cache.failed.items()))
        print(f"  外部资源请求失败 {len(runner.cache.failed)} 个，例如 {url}：{err}")
    changed = [r for r in results if r.changed]
    flaky = sum(r.flaky for r in results)
    print(
        f"\n{'有差异' if changed else '没有差异'}：{len(changed)}/{len(results)} 个页面×视口；"
        f"差异段 {sum(len(r.diffs) for r in results)}，重拍后一致 {flaky} 段；外部资源新请求 {runner.cache.fetched} 个；耗时 {elapsed:.0f}s"
    )
    print(f"报告：{report}")
    if any(r.error for r in results):
        return 2
    return 1 if changed and args.fail_on_diff else 0


if __name__ == "__main__":
    sys.exit(main())
