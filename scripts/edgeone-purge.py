#!/usr/bin/env -S uv run --no-project python3
"""发布后刷新 EdgeOne 缓存：等源站换成指定提交，刷新会变的内容，最后确认 EdgeOne 返回的也是新版本。

  python3 scripts/edgeone-purge.py --sha <提交 sha>    # GitHub Actions 里的用法
  python3 scripts/edgeone-purge.py                      # 不等源站，直接刷新

链路：读者 → EdgeOne（blog.riba2534.cn，节点缓存 30 天）→ Cloudflare Workers（blog-origin.riba2534.cn）。
Workers Builds 部署完成后，源站首页 <meta name="build"> 变成新提交；EdgeOne 节点里还是旧页面，
要刷新才会回源取新版本。

只刷新会变的内容：源站 sitemap 里出现的顶层目录，加上 page/、pagefind/，按前缀刷新；首页、index.xml、
sitemap.xml、robots.txt 按 URL 刷新。/css/、/js/ 文件名带指纹，/vendor/ 路径带版本号，/cdn-cgi/image/ 是图片变换，
内容不变，留在节点里，免得发布后第一批读者要跨境回源。前缀刷新当天额度（50 个）不够时退回刷新整个主机。
img.riba2534.cn 的图片文件名不复用，不刷新。

凭据从环境变量读：TENCENTCLOUD_SECRET_ID、TENCENTCLOUD_SECRET_KEY（腾讯云主账号 API 密钥；
GitHub Actions 里取自仓库 Secrets，本机在 ~/.config/edgeone/main.env）。只用标准库。
"""
import argparse
import hashlib
import hmac
import json
import os
import re
import sys
import time
import urllib.request
from datetime import datetime, timezone

ZONE_ID = "zone-3yt0w2vahros"
HOST = "blog.riba2534.cn"
ORIGIN = "https://blog-origin.riba2534.cn/"
EDGE = f"https://{HOST}/"
API_HOST, SERVICE, VERSION = "teo.tencentcloudapi.com", "teo", "2022-09-01"


def teo(action, body):
    """调用 TEO API（TC3-HMAC-SHA256 签名），出错时抛异常。"""
    sid, skey = os.environ["TENCENTCLOUD_SECRET_ID"], os.environ["TENCENTCLOUD_SECRET_KEY"]
    payload = json.dumps(body).encode()
    ts = int(time.time())
    date = datetime.fromtimestamp(ts, timezone.utc).strftime("%Y-%m-%d")
    ctype = "application/json; charset=utf-8"
    canonical = "\n".join([
        "POST", "/", "",
        f"content-type:{ctype}\nhost:{API_HOST}\nx-tc-action:{action.lower()}\n",
        "content-type;host;x-tc-action",
        hashlib.sha256(payload).hexdigest(),
    ])
    scope = f"{date}/{SERVICE}/tc3_request"
    to_sign = "\n".join(["TC3-HMAC-SHA256", str(ts), scope, hashlib.sha256(canonical.encode()).hexdigest()])

    def mac(key, msg):
        return hmac.new(key, msg.encode(), hashlib.sha256).digest()

    signing_key = mac(mac(mac(("TC3" + skey).encode(), date), SERVICE), "tc3_request")
    signature = hmac.new(signing_key, to_sign.encode(), hashlib.sha256).hexdigest()
    req = urllib.request.Request(f"https://{API_HOST}", data=payload, method="POST", headers={
        "Authorization": f"TC3-HMAC-SHA256 Credential={sid}/{scope}, "
                         f"SignedHeaders=content-type;host;x-tc-action, Signature={signature}",
        "Content-Type": ctype, "Host": API_HOST,
        "X-TC-Action": action, "X-TC-Timestamp": str(ts), "X-TC-Version": VERSION,
    })
    with urllib.request.urlopen(req, timeout=30) as resp:
        data = json.load(resp)["Response"]
    if "Error" in data:
        raise RuntimeError(f"{action} 失败：{data['Error']['Code']} {data['Error']['Message']}")
    return data


def fetch(url):
    req = urllib.request.Request(url, headers={"User-Agent": "edgeone-purge", "Cache-Control": "no-cache"})
    with urllib.request.urlopen(req, timeout=60) as resp:
        return resp.read().decode("utf-8", "replace")


def build_sha(url):
    """取页面 <meta name="build"> 里的提交 sha，取不到返回空串。"""
    try:
        html = fetch(url)
    except OSError as exc:
        print(f"  取 {url} 失败：{exc}", file=sys.stderr)
        return ""
    m = re.search(r'<meta name="?build"? content="?([0-9a-fA-F]+)', html)
    return m.group(1) if m else ""


def wait_for(url, sha, timeout, label):
    deadline = time.time() + timeout
    while True:
        got = build_sha(url)
        if got and got[:12] == sha[:12]:
            print(f"{label}已是 {sha[:12]}")
            return True
        if time.time() > deadline:
            print(f"{label}等了 {timeout} 秒仍是 {got[:12] or '取不到'}，期望 {sha[:12]}", file=sys.stderr)
            return False
        time.sleep(15)


def purge_plan():
    """返回 [(Type, Targets)]：按前缀刷新会变的目录，按 URL 刷新根目录文件。"""
    try:
        sitemap = fetch(ORIGIN + "sitemap.xml")
    except OSError as exc:
        print(f"取源站 sitemap 失败（{exc}），改为刷新整个主机")
        return [("purge_host", [HOST])]
    dirs = {m.group(1) for m in re.finditer(r"<loc>https?://[^/<]+/([^/<]+)/", sitemap)}
    dirs |= {"page", "pagefind"}
    prefixes = [EDGE + d + "/" for d in sorted(dirs)]
    urls = [EDGE + p for p in ("", "index.xml", "sitemap.xml", "robots.txt")]
    quota = {q["Type"]: q for q in teo("DescribeContentQuota", {"ZoneId": ZONE_ID})["PurgeQuota"]}
    if quota.get("purge_prefix", {}).get("DailyAvailable", 0) < len(prefixes):
        print(f"前缀刷新当天剩余额度不足 {len(prefixes)} 个，改为刷新整个主机")
        return [("purge_host", [HOST])]
    return [("purge_prefix", prefixes), ("purge_url", urls)]


def run_purge(kind, targets):
    job = teo("CreatePurgeTask", {"ZoneId": ZONE_ID, "Type": kind, "Targets": targets})["JobId"]
    print(f"已提交 {kind} 任务 {job}：{' '.join(t.replace(EDGE, '/') for t in targets)}")
    deadline = time.time() + 300
    while True:
        tasks = teo("DescribePurgeTasks", {"ZoneId": ZONE_ID, "Filters": [{"Name": "job-id", "Values": [job]}]})["Tasks"]
        status = {t["Status"] for t in tasks}
        if status == {"success"}:
            return True
        if status & {"failed", "timeout"}:
            print(f"{kind} 任务失败：{tasks}", file=sys.stderr)
            return False
        if time.time() > deadline:
            print(f"{kind} 任务 5 分钟未完成：{status}", file=sys.stderr)
            return False
        time.sleep(5)


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--sha", help="等源站首页变成这个提交后再刷新；不给就直接刷新")
    ap.add_argument("--timeout", type=int, default=1200, help="等源站部署的最长秒数（默认 1200）")
    args = ap.parse_args()

    if args.sha and not wait_for(ORIGIN, args.sha, args.timeout, "源站 "):
        print("源站没有换成这个提交：Workers Builds 可能失败或被后面的推送取代，不刷新", file=sys.stderr)
        return 1

    if not all(run_purge(kind, targets) for kind, targets in purge_plan()):
        return 1
    print("刷新完成")

    if args.sha and not wait_for(EDGE, args.sha, 120, "EdgeOne "):
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
