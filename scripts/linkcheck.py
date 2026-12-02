#!/usr/bin/env -S uv run --no-project python3
"""站内链接与锚点检查：python3 scripts/linkcheck.py <站点目录> [--base https://blog.riba2534.cn/]

扫描构建产物里的所有 HTML，检查 href / src 中指向本站的地址（以 / 开头，或以 --base 开头）：
  - 目标存在：/a/b/ 对应 a/b/index.html，/a/b 对应文件 a/b 或目录 a/b/index.html；
    href 是相对路径（DataStructure/a.cpp、./conf/x.ini）时按所在页面的 URL 解析，同样要存在：
    从 GitHub README 转载的文章常带这种仓库内链接，线上全部 404；
  - 锚点存在：带 #片段 时，目标页（同页链接就是本页）里要有对应的 id；
  - <img> 的 src 是相对路径（img/a.png、./a.png）时，按所在页面的 URL 解析后目标要存在：
    文章不是页面包时这类图片线上一定 404，浏览器里只是静默裂图；
  - 指向目录的站内链接要带结尾斜杠（/tags/ 而不是 /tags）：Workers 静态资产对缺斜杠的地址先回 307，
    每次点击多一个往返。这一项只告警，不影响退出码。

只用标准库、不联网，不检查外链。srcset、/cdn-cgi/（Cloudflare 运行时路径）和 #top（浏览器内置回到顶部）不检查。
有断链、断锚点或找不到的相对路径图片时退出码为 1；scripts/build.sh 在冒烟阶段调用它，目前只告警、不阻断构建。
"""
import argparse
import os
import re
import sys
import urllib.parse
from collections import defaultdict
from html import unescape

# 产物经 minify，属性值可能不带引号
VALUE = r"""=(?:"([^"]*)"|'([^']*)'|([^\s>"']+))"""
ATTR_RE = re.compile(r"\s(?:href|src)" + VALUE)
ID_RE = re.compile(r"\sid" + VALUE)
IMG_RE = re.compile(r"<img\b[^>]*>", re.I)
SRC_RE = re.compile(r"\ssrc" + VALUE)
# 带协议（https:、data:）、以 / 开头（站内绝对路径、//协议相对）或 # 开头的都不是相对路径
NOT_RELATIVE_RE = re.compile(r"[a-zA-Z][a-zA-Z0-9+.-]*:|[/#]")
SAMPLES = 20


def first_group(m):
    return next(g for g in m.groups() if g is not None)


def resolve(site, path):
    """站内路径 → 产物里的文件路径；不存在时返回 None"""
    p = urllib.parse.unquote(path)
    full = os.path.join(site, p.lstrip("/"))
    if p.endswith("/"):
        full = os.path.join(full, "index.html")
    elif os.path.isdir(full):
        full = os.path.join(full, "index.html")
    return full if os.path.isfile(full) else None


def main():
    ap = argparse.ArgumentParser(description="站内链接与锚点检查")
    ap.add_argument("site", help="构建产物目录，例如 public")
    ap.add_argument("--base", default="https://blog.riba2534.cn/", help="站点根地址，以它开头的绝对链接按站内链接检查")
    args = ap.parse_args()
    site = os.path.abspath(args.site)
    base = args.base.rstrip("/")

    pages = {}  # 文件路径 → HTML 文本
    for root, _, files in os.walk(site):
        for f in files:
            if f.endswith(".html"):
                fp = os.path.join(root, f)
                with open(fp, encoding="utf-8", errors="replace") as fh:
                    pages[fp] = fh.read()
    ids = {fp: {first_group(m) for m in ID_RE.finditer(html)} for fp, html in pages.items()}

    missing = defaultdict(set)  # 目标 URL → 引用它的页面
    bad_anchor = defaultdict(set)  # 带锚点的 URL → 引用它的页面
    relative_img = defaultdict(set)  # 找不到的相对路径图片 src → 引用它的页面
    no_slash = defaultdict(set)  # 指向目录却缺结尾斜杠的站内路径 → 引用它的页面（只告警）
    checked = 0
    for fp, html in pages.items():
        rel = os.path.relpath(fp, site).replace(os.sep, "/")
        page = "/" + (rel[: -len("index.html")] if rel == "index.html" or rel.endswith("/index.html") else rel)
        for m in ATTR_RE.finditer(html):
            # 属性值是 HTML 文本：不压缩的产物里 + 写成 &#43;，只换 &amp; 的话 # 会被当成锚点
            url = unescape(first_group(m))
            if url.startswith(base + "/") or url == base:
                url = url[len(base):] or "/"
            if url.startswith("#"):
                target = fp
            elif url.startswith("/") and not url.startswith("//") and not url.startswith("/cdn-cgi/"):
                path = url.split("#", 1)[0].split("?", 1)[0]
                target = resolve(site, path or "/")
                checked += 1
                if target is None:
                    missing[path].add(page)
                    continue
                # 缺斜杠的目录链接：resolve 走了「目录 → index.html」分支，目标不是路径本身
                if not path.endswith("/") and target != os.path.join(site, urllib.parse.unquote(path).lstrip("/")):
                    no_slash[path].add(page)
            elif url and m.group(0).lstrip().startswith("href") and not NOT_RELATIVE_RE.match(url):
                # 相对链接按所在页面的 URL 解析，写法同下面的相对路径图片（<img> 的相对 src 由那里单独统计）
                path = urllib.parse.urljoin(page, url).split("#", 1)[0].split("?", 1)[0]
                target = resolve(site, path)
                checked += 1
                if target is None:
                    missing[path].add(page)
                    continue
            else:
                continue
            frag = url.split("#", 1)[1] if "#" in url else ""
            if not frag or frag == "top" or not target.endswith(".html"):
                continue
            # 片段可能是百分号编码（#%E4%B8%AD），也可能是原样的 UTF-8，两种写法都认
            if frag not in ids[target] and urllib.parse.unquote(frag) not in ids[target]:
                bad_anchor[url].add(page)
        for tag in IMG_RE.finditer(html):
            m = SRC_RE.search(tag.group(0))
            if not m:
                continue
            src = unescape(first_group(m))
            if not src or NOT_RELATIVE_RE.match(src):
                continue
            path = urllib.parse.urljoin(page, src).split("#", 1)[0].split("?", 1)[0]
            if resolve(site, path) is None:
                relative_img[src].add(page)

    print(f"[linkcheck] {len(pages)} 个 HTML，{checked} 条站内链接；"
          f"断链 {len(missing)} 个目标，断锚点 {len(bad_anchor)} 个，找不到的相对路径图片 {len(relative_img)} 个；"
          f"缺结尾斜杠 {len(no_slash)} 个目标（只告警）")
    for title, bucket in (("断链", missing), ("断锚点", bad_anchor), ("相对路径图片", relative_img),
                          ("缺结尾斜杠", no_slash)):
        for url, refs in sorted(bucket.items(), key=lambda x: (-len(x[1]), x[0]))[:SAMPLES]:
            print(f"[linkcheck]   {title} {url}  ← {len(refs)} 个页面，例如 {min(refs)}")
        if len(bucket) > SAMPLES:
            print(f"[linkcheck]   …… 另有 {len(bucket) - SAMPLES} 个{title}")
    return 1 if missing or bad_anchor or relative_img else 0


if __name__ == "__main__":
    sys.exit(main())
