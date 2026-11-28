#!/usr/bin/env -S uv run --no-project python3
"""生成 data/images.json：content/ 里 img.riba2534.cn 图片的原始宽高。

模板（functions/image-attrs.html）按「原始 URL 字符串」查这份数据，给 <img> 输出 width/height，
浏览器在图片下载前就能按比例占位，避免布局偏移（CLS）。所以键必须与模板传入的字符串逐字一致：
  - 正文 Markdown 图片 ![alt](url "title")：render-image.html 传 .Destination，即括号里的 url 原文；
  - front matter 的 featured_image（文章头图）：模板传 featured_image | absURL，
    绝对 URL 经 absURL 不变，即字段值原文；
  - 正文里的 HTML <img src="…">：不经过 render hook，现在用不上，先一并收录，供以后使用。

宽高取自 Cloudflare Image Transformations 的 format=json 接口
（https://img.riba2534.cn/cdn-cgi/image/format=json/<路径>，返回 {"width":…,"height":…}）。
每张图算一次唯一变换，计入 CF 每月 5000 次免费额度，所以：
  - 平时用 --missing-only 只补缺失项（scripts/build.sh 在 CI 上就是这么调用的）；
  - 全量模式会重新请求所有图片，只在需要校正数据时手动跑。

只用 Python 标准库。用法：
  uv run --no-project python3 scripts/image-dims.py [--missing-only] [--dry-run]
                                                     [--jobs N] [--timeout 秒] [--deadline 秒]
退出码：0 全部成功；1 有图片没取到尺寸（已取到的照常写入）；2 参数或文件错误。
"""

from __future__ import annotations

import argparse
import concurrent.futures as cf
import json
import os
import re
import sys
import tempfile
import threading
import time
import http.client
import urllib.error
import urllib.parse
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HOST_RE = r"https?://img\.riba2534\.cn/"
JSON_ENDPOINT = "https://img.riba2534.cn/cdn-cgi/image/format=json/"
MAX_JOBS = 8
USER_AGENT = "blog-image-dims/1.0 (+https://blog.riba2534.cn/)"

# front matter：YAML（---）或 TOML（+++）
FRONT_MATTER_RE = re.compile(r"\A(---|\+\+\+)[ \t]*\r?\n(.*?)\r?\n\1[ \t]*(?:\r?\n|\Z)", re.S)
# 封面字段：featured_image: "url" / featured_image = 'url' / featured_image: url
COVER_RE = re.compile(r"""^featured_image[ \t]*[:=][ \t]*["']?([^"'\s#]+)""", re.M)
DRAFT_RE = re.compile(r"^draft[ \t]*[:=][ \t]*[\"']?true\b", re.M | re.I)
# 围栏代码块（``` 或 ~~~，允许缩进）：里面的图片语法不会被渲染成图片
FENCE_RE = re.compile(r"^[ \t]*(`{3,}|~{3,})[^\n]*\n.*?^[ \t]*\1[`~]*[ \t]*$", re.M | re.S)
# 行内代码 `…` / ``…``（不跨空行，落单的反引号不会吞掉后面整段）
INLINE_CODE_RE = re.compile(r"(`+)(?!`)(?:(?!\n[ \t]*\n).)+?(?<!`)\1(?!`)", re.S)
# 引用式链接定义：[id]: <url> "title"
REF_DEF_RE = re.compile(r"^[ \t]{0,3}\[[^\]\n]+\]:[ \t]*<?(" + HOST_RE + r"[^\s>]+)>?", re.M)
# HTML <img src="…">
HTML_IMG_RE = re.compile(r"""<img\b[^>]*?\bsrc[ \t]*=[ \t]*["']?(""" + HOST_RE + r"""[^"'\s>]+)""", re.I)
# 内联图片的目标部分：紧跟在 ![…] 之后的 (<url> "title") 或 (url "title")
IMG_DEST_RE = re.compile(r"\(\s*(?:<([^>\n]+)>|([^\s()<>]+(?:\([^\s()]*\)[^\s()<>]*)*))")


def log(msg: str) -> None:
    print(f"[image-dims] {msg}", file=sys.stderr)


def inline_image_dests(text: str):
    """找出 Markdown 内联图片 ![alt](dest …) 的 dest，alt 允许嵌套一层方括号。"""
    i = 0
    while True:
        i = text.find("![", i)
        if i < 0:
            return
        j, depth = i + 2, 1
        while j < len(text) and depth:
            c = text[j]
            if c == "\\":
                j += 2
                continue
            if c == "[":
                depth += 1
            elif c == "]":
                depth -= 1
            elif c == "\n" and text.startswith("\n\n", j):
                break  # 图片描述不跨段落
            j += 1
        if depth == 0:
            m = IMG_DEST_RE.match(text, j)
            if m:
                yield m.group(1) or m.group(2)
        i += 2


def collect(content_dir: str, include_drafts: bool = False) -> dict[str, list[str]]:
    """返回 {url: [引用它的文件, …]}，只收 img.riba2534.cn 的位图。"""
    found: dict[str, list[str]] = {}
    host = re.compile(HOST_RE)

    def add(url: str, path: str) -> None:
        if not host.match(url) or "/cdn-cgi/" in url or url.lower().endswith(".svg"):
            return  # 与 image-cdn.html 一致：SVG 与已变换的 URL 不走 CF 变换
        found.setdefault(url, [])
        if path not in found[url]:
            found[url].append(path)

    for root, dirs, files in os.walk(content_dir):
        dirs.sort()
        for name in sorted(files):
            if not name.endswith((".md", ".markdown")):
                continue
            path = os.path.join(root, name)
            rel = os.path.relpath(path, ROOT)
            with open(path, encoding="utf-8") as f:
                text = f.read()
            body = text
            fm = FRONT_MATTER_RE.match(text)
            if fm and not include_drafts and DRAFT_RE.search(fm.group(2)):
                continue  # 草稿不构建；发布后 CI 的 --missing-only 会补上
            if fm:
                for m in COVER_RE.finditer(fm.group(2)):
                    add(m.group(1), rel)
                body = text[fm.end():]
            body = FENCE_RE.sub("", body)
            body = INLINE_CODE_RE.sub("", body)
            for dest in inline_image_dests(body):
                add(dest, rel)
            for m in REF_DEF_RE.finditer(body):
                add(m.group(1), rel)
            for m in HTML_IMG_RE.finditer(body):
                add(m.group(1), rel)
    return found


def json_url(url: str) -> str:
    # 路径里可能有空格或中文文件名：urllib 不会自动编码，原样传入会抛 InvalidURL / UnicodeEncodeError。
    # 已经是 %xx 的部分保持不动（safe 含 %），避免二次编码
    path = re.sub("^" + HOST_RE, "", url)
    return JSON_ENDPOINT + urllib.parse.quote(path, safe="/%:@!$&'()*+,;=~")


class Fetcher:
    def __init__(self, timeout: float, retries: int, deadline: float | None):
        self.timeout = timeout
        self.retries = retries
        self.deadline = deadline
        self.requests = 0  # 实际发出的 HTTP 请求数（含重试）
        self._lock = threading.Lock()

    def expired(self) -> bool:
        return self.deadline is not None and time.monotonic() > self.deadline

    def fetch(self, url: str):
        """返回 (url, [宽, 高]) 或 (url, 错误说明)。"""
        req = urllib.request.Request(json_url(url), headers={"User-Agent": USER_AGENT, "Accept": "application/json"})
        err = "未请求"
        for attempt in range(self.retries + 1):
            if self.expired():
                return url, f"超出总时限（{err}）"
            if attempt:
                time.sleep(min(2 ** attempt, 8))
            with self._lock:
                self.requests += 1
            try:
                with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                    data = json.loads(resp.read().decode("utf-8"))
                w, h = int(data["width"]), int(data["height"])
                if w <= 0 or h <= 0:
                    return url, f"尺寸无效 {w}x{h}"
                return url, [w, h]
            except urllib.error.HTTPError as e:
                err = f"HTTP {e.code}"
                if e.code < 500 and e.code != 429:
                    return url, err  # 4xx（图片不存在、格式不支持）重试也没用
            except (urllib.error.URLError, http.client.HTTPException, TimeoutError, OSError) as e:
                err = f"网络错误 {getattr(e, 'reason', e)}"
            except (ValueError, KeyError, TypeError) as e:
                return url, f"响应不是预期的 JSON（{e}）"
        return url, err


def load(path: str) -> dict[str, list[int]]:
    if not os.path.exists(path):
        return {}
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    if not isinstance(data, dict):
        raise ValueError(f"{path} 顶层不是对象")
    return {k: v for k, v in data.items() if isinstance(v, list) and len(v) == 2}


def dump(path: str, data: dict[str, list[int]]) -> None:
    """一行一个条目、按键排序，方便 diff 和合并冲突。先写临时文件再改名，中途失败不留半个文件。"""
    lines = [f"  {json.dumps(k, ensure_ascii=False)}: [{v[0]}, {v[1]}]" for k, v in sorted(data.items())]
    text = "{\n" + ",\n".join(lines) + ("\n" if lines else "") + "}\n"
    os.makedirs(os.path.dirname(path), exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path), prefix=".images.", suffix=".json")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(text)
        os.replace(tmp, path)
    except BaseException:
        os.unlink(tmp)
        raise


def main() -> int:
    ap = argparse.ArgumentParser(description="生成 data/images.json（img.riba2534.cn 图片的原始宽高）")
    ap.add_argument("--missing-only", action="store_true", help="只请求 data/images.json 里还没有的图片，已有条目原样保留")
    ap.add_argument("--dry-run", action="store_true", help="只列出要请求的图片，不发请求、不写文件")
    ap.add_argument("--jobs", type=int, default=MAX_JOBS, help=f"并发数，上限 {MAX_JOBS}（默认 {MAX_JOBS}）")
    ap.add_argument("--timeout", type=float, default=15, help="单次请求超时秒数（默认 15）")
    ap.add_argument("--retries", type=int, default=2, help="网络错误、5xx、429 的重试次数（默认 2）")
    ap.add_argument("--deadline", type=float, default=None, help="总时限秒数，到点后不再发新请求，已取到的照常写入")
    ap.add_argument("--include-drafts", action="store_true", help="草稿（draft: true）也收录，默认跳过")
    ap.add_argument("--content", default=os.path.join(ROOT, "content"), help="内容目录（默认 content/）")
    ap.add_argument("--output", default=os.path.join(ROOT, "data", "images.json"), help="输出文件（默认 data/images.json）")
    args = ap.parse_args()

    if not os.path.isdir(args.content):
        log(f"内容目录不存在：{args.content}")
        return 2
    try:
        existing = load(args.output)
    except (OSError, ValueError) as e:
        log(f"读取 {args.output} 失败：{e}")
        return 2

    refs = collect(args.content, args.include_drafts)
    todo = [u for u in sorted(refs) if not (args.missing_only and u in existing)]
    log(f"引用 {len(refs)} 张图，已有 {sum(u in existing for u in refs)} 条，待请求 {len(todo)} 张")
    if args.dry_run:
        for u in todo:
            print(f"{u}\t{', '.join(refs[u])}")
        return 0
    if not todo:
        return 0

    deadline = time.monotonic() + args.deadline if args.deadline else None
    fetcher = Fetcher(args.timeout, max(0, args.retries), deadline)
    got: dict[str, list[int]] = {}
    failed: dict[str, str] = {}
    with cf.ThreadPoolExecutor(max_workers=max(1, min(args.jobs, MAX_JOBS))) as pool:
        for url, res in pool.map(fetcher.fetch, todo):
            if isinstance(res, list):
                got[url] = res
            else:
                failed[url] = res

    if args.missing_only:
        result = {**existing, **got}
    else:
        # 全量模式只保留仍被引用的图片；本次没取到的沿用旧值
        result = {u: got.get(u) or existing[u] for u in refs if u in got or u in existing}
    if result != existing:
        dump(args.output, result)

    log(f"json 接口请求 {fetcher.requests} 次（含重试），成功 {len(got)}，失败 {len(failed)}，写入 {len(result)} 条 -> {os.path.relpath(args.output, ROOT)}")
    for url, why in sorted(failed.items())[:20]:
        log(f"  失败 {why}：{url}（{', '.join(refs[url])}）")
    if len(failed) > 20:
        log(f"  ……另有 {len(failed) - 20} 张失败，未列出")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
