#!/usr/bin/env -S uv run --no-project python3
"""文章内容检查：python3 scripts/content-lint.py [--strict] [--drafts] [文章.md 或目录 ...]

检查 content/blog/ 下的 Markdown 源文件，管住几条只在本仓库成立、构建本身不会报错的约定：
主题已把 title 输出成 h1、typographer 关闭（直引号原样显示）、图片管线只处理 img.riba2534.cn、
description 同时用作首页卡片摘要和文章副标题。

输出两层：
  1. 全站每条规则一行总数（固定顺序、0 也打印，方便对比趋势）；
  2. 目标文件的逐条明细。目标文件：命令行给了路径就用这些路径；否则 CI 中取 HEAD~1..HEAD 新增或修改的文章
     （scripts/build.sh 已补全浅克隆），本机取相对 origin/main 的改动（含未提交）加未跟踪的文章。

草稿（draft: true）不计入全站总数，也不作为自动找到的目标文件，--drafts 时都包含；命令行直接给出的文件总会检查。
只用标准库、不联网。默认退出码为 0；--strict 时目标文件有 WARN 就返回 1（INFO 不算），供写作流程自查。
scripts/build.sh 在站内链接检查之后以 --strict 调用，非 0 时只打印警告横幅，不阻断构建。
"""
import argparse
import difflib
import json
import os
import re
import subprocess
import sys
import time
import unicodedata
import urllib.parse
from collections import Counter, defaultdict

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BLOG = os.path.join(ROOT, "content", "blog")
R2_HOST = "img.riba2534.cn"
DEFAULT_COVER = "9615a5cf_20210508201518.png"
DESC_MIN, DESC_MAX, DESC_LONG = 30, 100, 120
URL_MAX = 100
INTRO_LCS = 30
SAMPLES = 10  # 目标文件里每条规则最多列出的条数
DETAIL_FILES = 20  # 目标文件超过这么多篇（如批量修改旧文的提交）时只列每篇的规则计数，免得刷屏

# 规则名 → (级别, 说明)。顺序即全站汇总的输出顺序
RULES = {
    "desc-empty": ("WARN", "没有 description：首页卡片和文章副标题都空着"),
    "desc-length": ("WARN", f"description 不在 {DESC_MIN}–{DESC_MAX} 字"),
    "cover-empty": ("WARN", "没有 featured_image"),
    "cover-default": ("WARN", "featured_image 是 archetype 的通用横幅"),
    "cover-offr2": ("WARN", f"featured_image 不在 {R2_HOST}：没有 srcset 和宽高"),
    "taxonomy-placeholder": ("WARN", "tags / categories 还是占位的 xxx"),
    "body-h1": ("WARN", "正文用了 # 一级标题：主题已把 title 输出为 h1"),
    "heading-dup-title": ("WARN", "正文第一个标题重复文章标题"),
    "ascii-quote-cjk": ("WARN", "ASCII 直引号包中文：typographer 关闭，原样显示"),
    "img-noalt": ("WARN", "图片没有 alt"),
    "img-offr2": ("WARN", f"图片不在 {R2_HOST}：没有 srcset 和宽高"),
    "img-rawhtml": ("WARN", "裸 HTML <img>：绕过图片管线"),
    "code-nolang": ("INFO", "代码块没标语言（框线图、纯文本可标 text）"),
    "url-too-long": ("INFO", f"没写 slug，编码后路径超过 {URL_MAX} 字符"),
    "desc-dup-intro": ("INFO", f"description 与正文首段的最长公共子串超过 {INTRO_LCS} 字"),
}

CJK_RE = re.compile(r"[㐀-䶿一-鿿豈-﫿]")
FENCE_RE = re.compile(r"^[ \t]*(?:>[ \t]*)*(`{3,}|~{3,})(.*)$")
HEADING_RE = re.compile(r"^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$")
HR_RE = re.compile(r"^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$")
CODE_SPAN_RE = re.compile(r"(`+)(.+?)(?<!`)\1(?!`)")
HTML_TAG_RE = re.compile(r"<!--.*?-->|</?[A-Za-z][^>]*>")
LINK_TARGET_RE = re.compile(r"\]\([^)]*\)")
QUOTE_RE = re.compile(r'"([^"\n]*)"')
MD_IMG_RE = re.compile(r"!\[((?:[^\]\\]|\\.)*)\]\(\s*<?([^\s)>]*)")
RAW_IMG_RE = re.compile(r"<img\b", re.I)
KEY_RE = re.compile(r"^([A-Za-z_][\w-]*)[ \t]*:(?:[ \t]+(.*)|[ \t]*)$")


# ---------- front matter（YAML 的常用子集，够本仓库用） ----------

def unquote(s):
    s = s.strip()
    if len(s) >= 2 and s[0] == s[-1] == '"':
        try:
            return json.loads(s)
        except ValueError:
            return s[1:-1]
    if len(s) >= 2 and s[0] == s[-1] == "'":
        return s[1:-1].replace("''", "'")
    s = re.sub(r"\s+#.*$", "", s)
    return "" if s in ("~", "null") else s


def split_inline_list(s):
    """[a, "b, c", 'd'] → ['a', 'b, c', 'd']"""
    items, buf, quote = [], "", None
    for ch in s.strip()[1:-1]:
        if quote:
            buf += ch
            if ch == quote:
                quote = None
        elif ch in "\"'":
            buf += ch
            quote = ch
        elif ch == ",":
            items.append(buf)
            buf = ""
        else:
            buf += ch
    items.append(buf)
    return [unquote(x) for x in items if x.strip()]


def parse_front_matter(lines):
    """lines: front matter 各行（不含 --- 分隔线）。返回 {键: 值}、{键: 相对行号}；列表值为 list"""
    data, where = {}, {}
    i = 0
    while i < len(lines):
        m = KEY_RE.match(lines[i])
        if not m:
            i += 1
            continue
        key, rest = m.group(1), (m.group(2) or "").strip()
        j = i + 1
        while j < len(lines) and not KEY_RE.match(lines[j]) and not lines[j].startswith("#"):
            j += 1
        cont = lines[i + 1:j]
        where[key] = i
        if rest[:1] in ("|", ">"):
            parts = [c.strip() for c in cont]
            data[key] = ("\n" if rest[0] == "|" else " ").join(parts).strip()
        elif rest.startswith("["):
            data[key] = split_inline_list(" ".join([rest] + [c.strip() for c in cont]))
        elif not rest and any(c.strip().startswith("-") for c in cont):
            data[key] = [unquote(c.strip()[1:]) for c in cont if c.strip().startswith("-")]
        else:
            data[key] = unquote(" ".join([rest] + [c.strip() for c in cont if c.strip()]))
        i = j
    return data, where


def as_list(v):
    if v is None or v == "":
        return []
    return v if isinstance(v, list) else [v]


def is_true(v):
    return isinstance(v, str) and v.strip().lower() in ("true", "yes", "on")


# ---------- 文章 ----------

class Article:
    def __init__(self, path):
        self.path = path
        self.rel = os.path.relpath(path, ROOT) if path.startswith(ROOT + os.sep) else path
        with open(path, encoding="utf-8-sig", errors="replace") as fh:
            lines = fh.read().replace("\r\n", "\n").split("\n")
        self.fm, self.fm_line, self.body_start = {}, {}, 0
        if lines and lines[0].strip() == "---":
            for k in range(1, len(lines)):
                if lines[k].strip() in ("---", "..."):
                    self.fm, where = parse_front_matter(lines[1:k])
                    self.fm_line = {key: n + 2 for key, n in where.items()}
                    self.body_start = k + 1
                    break
        self.lines = lines
        self.draft = is_true(self.fm.get("draft"))

    def line_of(self, key):
        return self.fm_line.get(key, 1)

    def scalar(self, key):
        v = self.fm.get(key)
        return " ".join(v) if isinstance(v, list) else (v or "").strip()

    def body(self):
        """逐行产出 (行号, 文本, 类型)：类型为 fence（代码块开头，附带语言）、code、text"""
        fence = None
        for n in range(self.body_start, len(self.lines)):
            line = self.lines[n]
            m = FENCE_RE.match(line)
            if fence is None:
                if m and not (m.group(1)[0] == "`" and "`" in m.group(2)):
                    fence = m.group(1)
                    info = m.group(2).strip()
                    lang = "" if info.startswith("{") else (info.split() or [""])[0]
                    yield n + 1, lang, "fence"
                else:
                    yield n + 1, line, "text"
            else:
                if m and m.group(1)[0] == fence[0] and len(m.group(1)) >= len(fence) and not m.group(2).strip():
                    fence = None
                else:
                    yield n + 1, line, "code"


def strip_inline(line):
    """去掉行内代码、HTML 标签（含注释）和链接目标，剩下读者看到的文字"""
    line = CODE_SPAN_RE.sub("", line)
    line = HTML_TAG_RE.sub("", line)
    return LINK_TARGET_RE.sub("]", line)


def plain(text):
    """标题、首段的纯文本：图片去掉，链接只留文字，去掉强调与代码标记"""
    text = MD_IMG_RE.sub("", text)
    text = re.sub(r"\]\([^)]*\)", "", text)
    text = HTML_TAG_RE.sub("", text)
    return re.sub(r"[\[\]*_`]", "", text).strip()


def norm(s):
    return re.sub(r"[\W_]+", "", s).lower()


def hugo_sanitize(s):
    """Hugo 0.170 的路径规整：保留字母、数字、组合符号和 ._~-+#@/\\，每个空白换成一个连字符，其余删掉。
    例：「HihoCoder - 1044 状态压缩一 (状压dp)」→「HihoCoder---1044-状态压缩一-状压dp」"""
    out = []
    for i, ch in enumerate(s):
        cat = unicodedata.category(ch)
        if cat[0] in "LM" or cat == "Nd" or ch in "./\\_#+~-@" or (
                ch == "%" and re.match(r"[0-9a-fA-F]{2}", s[i + 1:i + 3])):
            out.append(ch)
        elif ch.isspace():
            out.append("-")
    return "".join(out)


def url_path(art):
    """没有 slug / url 时 Hugo 生成的相对路径（未编码）。页面包取目录名"""
    rel = os.path.relpath(art.path, os.path.join(ROOT, "content")).replace(os.sep, "/")
    stem = rel[: -len("/index.md")] if rel.endswith("/index.md") else rel[: -len(".md")]
    return "/" + hugo_sanitize(stem).lower() + "/"


def first_paragraph(art):
    """正文第一段文字：跳过标题、代码块、分隔线、表格、只有图片或 HTML 的行"""
    para = []
    for _, line, kind in art.body():
        if kind != "text":
            if para:
                break
            continue
        s = re.sub(r"^\s*(?:>\s*)+", "", line).strip()
        s = re.sub(r"^(?:[-*+]|\d+[.)])\s+", "", s)
        if not s or HEADING_RE.match(s) or HR_RE.match(s) or s.startswith("|") or not plain(s):
            if para:
                break
            continue
        para.append(plain(s))
    return "".join(para)


def lint(art):
    """返回 [(规则, 行号, 说明, 计数)]"""
    out = []

    def add(rule, line, msg="", weight=1):
        out.append((rule, line, msg, weight))

    title = art.scalar("title")
    desc = art.scalar("description")
    if not desc:
        add("desc-empty", art.line_of("description"))
    elif not DESC_MIN <= len(desc) <= DESC_MAX:
        msg = f"{len(desc)} 字，建议 {DESC_MIN}–{DESC_MAX} 字"
        if len(desc) > DESC_LONG:
            msg += "；首页卡片只显示前约 40–50 字，文章页副标题会超过 4 行"
        add("desc-length", art.line_of("description"), msg)

    cover = art.scalar("featured_image")
    if not cover:
        add("cover-empty", art.line_of("featured_image"))
    elif DEFAULT_COVER in cover:
        add("cover-default", art.line_of("featured_image"))
    else:
        host = urllib.parse.urlsplit(cover).netloc
        if host != R2_HOST:
            add("cover-offr2", art.line_of("featured_image"), host or f"站内路径 {cover}")

    for key in ("tags", "categories"):
        if any(str(x).strip().lower() == "xxx" for x in as_list(art.fm.get(key))):
            add("taxonomy-placeholder", art.line_of(key), key)

    first_heading = True
    for n, line, kind in art.body():
        if kind == "fence":
            if not line:
                add("code-nolang", n)
            continue
        if kind == "code":
            continue
        h = HEADING_RE.match(line)
        if h:
            text = plain(h.group(2) or "")
            if h.group(1) == "#":
                add("body-h1", n, text[:40])
            if first_heading and norm(title) and (
                    norm(text) == norm(title)
                    or difflib.SequenceMatcher(None, norm(text), norm(title)).ratio() >= 0.8):
                add("heading-dup-title", n, text[:40])
            first_heading = False
        visible = strip_inline(line)
        pairs = [q for q in QUOTE_RE.findall(visible) if CJK_RE.search(q)]
        if pairs:
            sample = "、".join(f'"{q[:12]}…"' if len(q) > 12 else f'"{q}"' for q in pairs[:3])
            add("ascii-quote-cjk", n, f"{len(pairs)} 处：{sample}", len(pairs))
        no_code = CODE_SPAN_RE.sub("", line)
        for alt, src in MD_IMG_RE.findall(no_code):
            if not alt.strip():
                add("img-noalt", n, src[:80])
            host = urllib.parse.urlsplit(src).netloc
            if host != R2_HOST:
                add("img-offr2", n, host or ("data: URI" if src.startswith("data:") else f"相对路径 {src}"))
        for _ in RAW_IMG_RE.finditer(no_code):
            add("img-rawhtml", n)

    # 只有 content/ 下的文件才知道 URL
    if not art.fm.get("slug") and not art.fm.get("url") and art.path.startswith(os.path.join(ROOT, "content", "")):
        path = url_path(art)
        encoded = urllib.parse.quote(path, safe="/$&+,:;=@-_.~")
        if len(encoded) > URL_MAX:
            add("url-too-long", 1, f"{len(encoded)} 字符：{path}，可在 front matter 写英文 slug")

    if desc:
        intro = first_paragraph(art)
        if intro:
            m = difflib.SequenceMatcher(None, desc, intro, autojunk=False).find_longest_match(
                0, len(desc), 0, len(intro))
            if m.size > INTRO_LCS:
                add("desc-dup-intro", art.line_of("description"),
                    f"{m.size} 字相同：{desc[m.a:m.a + m.size][:40]}…")
    return out


# ---------- 文件集合 ----------

def is_article(path):
    p = os.path.abspath(path)
    return (p.startswith(BLOG + os.sep) and p.endswith(".md")
            and not os.path.basename(p).startswith("_index"))


def all_articles():
    found = []
    for root, _, files in os.walk(BLOG):
        found += [os.path.join(root, f) for f in files if is_article(os.path.join(root, f))]
    return sorted(found)


def git(*args):
    """成功时返回按 NUL 分隔的输出列表，失败返回 None"""
    try:
        r = subprocess.run(["git", "-C", ROOT] + list(args), capture_output=True, text=True)
    except OSError:
        return None
    return [x for x in r.stdout.split("\0") if x] if r.returncode == 0 else None


def changed_articles():
    """返回 (说明, 文章路径列表)；git 不可用时列表为空"""
    if os.environ.get("CI") == "true" or os.environ.get("WORKERS_CI") == "1":
        how = "CI：HEAD~1..HEAD 新增或修改的文章"
        names = git("diff", "-z", "--name-only", "--no-renames", "--diff-filter=AM", "HEAD~1", "HEAD", "--", "content/")
        if names is None:
            return how + "（取不到 HEAD~1，跳过）", []
    else:
        base = git("merge-base", "origin/main", "HEAD")
        how = "本机：相对 origin/main 新增或修改的文章，含未提交和未跟踪的"
        if base is None:
            base, how = ["HEAD"], "本机：没有 origin/main，只看未提交和未跟踪的文章"
        names = git("diff", "-z", "--name-only", "--no-renames", "--diff-filter=AM", base[0].strip(), "--", "content/")
        untracked = git("ls-files", "-z", "--others", "--exclude-standard", "--", "content/")
        if names is None:
            return how + "（git 不可用，跳过）", []
        names += untracked or []
    paths = sorted({os.path.join(ROOT, n) for n in names})
    return how, [p for p in paths if is_article(p) and os.path.isfile(p)]


def expand(paths):
    out = []
    for p in paths:
        if os.path.isdir(p):
            for root, _, files in os.walk(p):
                out += [os.path.join(root, f) for f in files if f.endswith(".md") and not f.startswith("_index")]
        elif os.path.isfile(p):
            out.append(p)
        else:
            print(f"[content-lint] 找不到 {p}，跳过", file=sys.stderr)
    return sorted({os.path.abspath(p) for p in out})


# ---------- 输出 ----------

def main():
    ap = argparse.ArgumentParser(description="文章内容检查（只告警）")
    ap.add_argument("paths", nargs="*", help="要看明细的文章或目录；不给时自动取改动过的文章")
    ap.add_argument("--strict", action="store_true", help="目标文件有 WARN 时退出码为 1")
    ap.add_argument("--drafts", action="store_true", help="全站总数和自动找到的目标文件也包含草稿")
    args = ap.parse_args()
    t0 = time.time()

    results = {}

    def check(path):
        if path not in results:
            art = Article(path)
            results[path] = (art, lint(art))
        return results[path]

    total, files_hit, weight = Counter(), defaultdict(set), Counter()
    drafts = 0
    paths = all_articles()
    for p in paths:
        art, found = check(p)
        if art.draft and not args.drafts:
            drafts += 1
            continue
        for rule, _, _, w in found:
            total[rule] += 1
            weight[rule] += w
            files_hit[rule].add(p)

    if args.paths:
        how, targets = "命令行指定", expand(args.paths)
    else:
        how, targets = changed_articles()
    skipped = []
    if not args.paths and not args.drafts:
        skipped = [p for p in targets if check(p)[0].draft]
        targets = [p for p in targets if p not in skipped]
    target_results = [(p,) + check(p) for p in targets]
    elapsed = time.time() - t0

    print(f"[content-lint] 全站 {len(paths) - drafts} 篇文章" + (f"（不含 {drafts} 篇草稿）" if drafts else "")
          + f"：WARN {sum(total[r] for r in RULES if RULES[r][0] == 'WARN')} 条，"
          f"INFO {sum(total[r] for r in RULES if RULES[r][0] == 'INFO')} 条，耗时 {elapsed:.2f}s")
    for rule, (level, desc) in RULES.items():
        extra = f"，计 {weight[rule]} 处" if weight[rule] != total[rule] else ""
        print(f"[content-lint]   {level} {rule:<21}{total[rule]:>5} 条{extra}  {len(files_hit[rule]):>3} 篇  {desc}")

    print(f"[content-lint] 目标文件 {len(targets)} 篇（{how}）"
          + (f"；另有 {len(skipped)} 篇草稿未检查，加 --drafts 包含" if skipped else ""))
    if len(targets) > DETAIL_FILES:
        print(f"[content-lint] 目标文件超过 {DETAIL_FILES} 篇，只列每篇的规则计数；看明细请在命令行给出文章路径")
    warn = info = 0
    for path, art, found in target_results:
        w = sum(1 for r, *_ in found if RULES[r][0] == "WARN")
        warn += w
        info += len(found) - w
        tag = "（草稿）" if art.draft else ""
        if not found:
            print(f"[content-lint]   {art.rel}{tag}：通过")
            continue
        by_rule = defaultdict(list)
        for item in found:
            by_rule[item[0]].append(item)
        counts = "、".join(f"{r} {len(by_rule[r])}" for r in RULES if r in by_rule)
        print(f"[content-lint]   {art.rel}{tag}：WARN {w} 条，INFO {len(found) - w} 条（{counts}）")
        if len(targets) > DETAIL_FILES:
            continue
        for rule in RULES:
            items = by_rule.get(rule, [])
            for _, line, msg, _ in sorted(items, key=lambda x: x[1])[:SAMPLES]:
                print(f"[content-lint]     {art.rel}:{line}: {RULES[rule][0]} {rule}"
                      + (f"：{msg}" if msg else f"：{RULES[rule][1]}"))
            if len(items) > SAMPLES:
                print(f"[content-lint]     …… 另有 {len(items) - SAMPLES} 条 {rule}")
    if targets:
        print(f"[content-lint] 目标文件合计 WARN {warn} 条，INFO {info} 条")
    return 1 if args.strict and warn else 0


if __name__ == "__main__":
    sys.exit(main())
