---
title: "Anthropic 风控指纹特征分析调研报告"
date: 2026-11-27T04:35:00+08:00
draft: false
featured_image: "https://img.riba2534.cn/images/2026/11/anthropic-sift-fp-20261127-cover.png"
description: "claude.ai 每个页面都会加载的 s-cdn.anthropic.com/s.js，其实是反欺诈公司 Sift 的浏览器信标。本文通过静态逆向、沙箱实测与官方资料，拆解它上报的 79 个字段、标识符与持久化方式、清 cookie 与无痕之后的指纹稳定性、有没有机器码级风控，以及 Sift 服务端的关联图谱与全网信誉评分。"
tags:
- AI
- Anthropic
- Claude
- 风控
- 浏览器指纹
- 逆向分析
- 安全
categories:
- AI
comment: true
---

## 项目介绍

![风控全链路：浏览器采集 → Sift 服务器评分 → Anthropic 处置](https://img.riba2534.cn/images/2026/11/anthropic-sift-fp-20261127-01.jpg)

`s-cdn.anthropic.com/s.js` 是美国反欺诈公司 Sift（原名 Sift Science）的浏览器信标（beacon，嵌在页面里、把设备与环境信息回传服务器的脚本）。Anthropic 把它挂在自己的子域名下，claude.ai 和开发者平台 platform.claude.com 的每个页面都会加载。页面路径每变化一次，它就把约 79 项设备、浏览器与页面信息拼进一个 1×1 GIF 请求发出去。这个子域名通过 DNS 别名直接指向 Sift 的服务器，证书也归 Sift 所有，所以数据名义上发给 anthropic.com，实际直接落到 Sift。Sift 据此识别设备，把设备和账户连成关联图谱，再结合它在 3.4 万个客户站点积累的数据打分；Anthropic 按分数决定放行、要求验证还是封禁。

### 核心结论

1. **上报什么**：每次约 79 个字段、约 1.2 KB，分五类。
   - 身份标识：账户 UUID 明文、`__ssid` 设备 cookie、会话 ID 的 MD5。
   - 硬件派生信号：显卡型号哈希、canvas 指纹、音频指纹、CPU 核数、内存、屏幕、CPU 架构。
   - 浏览器与系统环境：UA、语言、时区、插件、存储能力。
   - 反自动化与反伪装：webdriver、无头浏览器痕迹、篡改检测、无痕检测、广告拦截。
   - 页面上下文：完整 URL、页面标题、来源页。

1. **不做什么**：不监听键盘、鼠标，不读输入内容和剪贴板，不用 WebRTC 探测内网 IP，不读地理位置、摄像头、麦克风，不枚举字体，不加载远程代码。也没有把 ID 写进多个存储、清掉一处再从别处回填的 evercookie 做法。

1. **服务端能做什么**：
   - 识别设备：Sift 官方称会“用多种方法计算多个设备指纹”，再叠加 IP，按概率匹配出设备 ID。
   - 建关联图谱：把设备、账户、IP、邮箱、支付指纹连成多对多的图谱。
   - 引入全网信誉：借助 3.4 万个站点共享的邮箱、IP、设备指纹信誉打分，按 Anthropic 设定的阈值自动放行、加强验证、转人工或封禁。
   - 跨客户查询：2026 年推出的 Global Profile 还能按账户、邮箱、手机号，查到其他 Sift 客户那里的关联账户、封禁和拒付记录。

1. **有没有机器码级风控**：
   - 严格意义上没有。浏览器拿不到 MAC 地址、硬盘序列号、主板 UUID、Windows MachineGuid、TPM，s.js 也没有尝试去读。
   - 实践上，它接近“浏览器安装级”的持久识别。同一个 Chrome 里清 cookie、换 profile、开无痕之后，79 个字段中只有 `__ssid` 变化，其余 74 个逐字段相同。服务端几乎必然能把你认回原设备。

1. **什么能断开关联**：
   - 登录同一账户会立刻确定关联，任何前端操作都没用。
   - 换了浏览器内核，只剩 16 个低熵字段相同；再换网络出口和显示环境，前端层面的关联基本就断开了，但仍可能被邮箱、手机号、支付卡和行为模式在服务端连上。
   - 所以，“这台电脑永远能被认出”不成立；“不换账户、不换浏览器、不换网络时几乎总能被认出”成立。

1. **两个意外发现**：
   - Chrome 151 上无痕检测已经失效。
   - UA 篡改检测和操作系统篡改检测有代码缺陷：检测到篡改时，字段会直接从请求里消失，不会上报 true。不过“字段缺失”本身仍可能被当作信号。

> [!WARNING]
>
> **最值得注意的隐私敞口**：登录后每切换一个对话，脚本就上报一次，内容包括当前完整 URL（含对话 UUID）和页面标题（对话标题的开头部分），并和明文账户 UUID 一起直接发给 Sift。这一结论来自 claude.ai 前端代码分析；调研用的浏览器没有登录，所以没有实际抓到这类请求。

### 术语速查

| 术语 | 释义 |
| --- | --- |
| Sift | 美国反欺诈公司（原名 Sift Science），提供设备指纹、账户滥用与支付欺诈评分。它是 Anthropic 子处理者清单上的“Fraud and abuse detection”服务商。 |
| 信标（beacon） | 嵌在页面里、把设备与环境信息回传服务器的脚本或请求。本文指 s.js 和它发出的 1×1 GIF。 |
| 浏览器指纹 | 不保存任何 ID，而是用浏览器暴露的软硬件特征组合来识别设备。 |
| FingerprintJS（FPJS） | 开源浏览器指纹库。s.js 内嵌了它的删减版 3.4.2。 |
| detectIncognito | 开源的无痕模式检测库。s.js 内嵌 1.6.2 版。 |
| `__ssid` | Sift 脚本写在 claude.ai 域名下的 cookie，值是随机 UUID，上报字段名为 `uu`。 |
| CNAME 伪装（CNAME cloaking） | 把自家子域名用 DNS 别名指向第三方服务器，让第三方请求看起来像第一方请求。`s-cdn.anthropic.com` 指向 Sift 的 `b-0.hexagon-cdn.com`。 |
| MD5 | 一种哈希算法。s.js 对部分字段做不加盐的 MD5；原值的可能取值少时，可以用字典反查。 |
| canvas / WebGL / 音频指纹 | 分别让浏览器画一张图、读取显卡型号、离线渲染一段音频，用结果的细微差异区分设备。 |
| webdriver / 无头浏览器（headless） | 前者是浏览器被自动化程序控制时暴露的标志，后者是没有界面、在后台运行的浏览器，常用于爬虫和批量操作。 |
| 设备 ID（device ID） | Sift 服务端综合多种指纹和 IP 算出的设备标识，与 `__ssid` cookie 不是一回事。 |
| Global Data Network | Sift 在 3.4 万多个客户站点之间共享的风险数据网络。 |
| Global Profile | Sift 2026 年推出的跨客户身份查询接口。 |
| Events API | 客户（这里是 Anthropic）把注册、登录、支付等业务事件回传给 Sift 的服务端接口。 |
| 机器码 | 本文指硬件级的唯一标识，例如 MAC 地址、硬盘序列号、主板 UUID、Windows MachineGuid、TPM 背书密钥。 |

## 脚本是谁的：Sift 信标 v122 与它在 claude.ai 上的接法

### 一份原样使用、由 Sift 托管的第三方脚本

文件头部的注释列出了脚本打包的开源代码：crypto-js、fingerprintjs2、FingerprintJS v3、detectIncognito。脚本内部的版本号字段是 122。三处来源的比对结果如下：

- **内容与官方原版一致**：把 `s-cdn.anthropic.com/s.js` 与 Sift 官方地址 `cdn.sift.com/s.js`、`cdn.siftscience.com/s.js` 当天的文件比对，三份文件的 MD5 都是 `4e494a08…`，格式化后 diff 为空。【实测】

- **跟随最新版**：与 Sift 锁定版本的 `js/s-122.js` 相比只差 1 个字节（`sri:"0"`）。说明 Anthropic 加载的是“浮动最新版”，Sift 发布新版本后，claude.ai 上会自动生效。【实测】

- **由 Sift 托管**：`s-cdn.anthropic.com` 的 DNS 是一条 CNAME，指向 `b-0.hexagon-cdn.com`。TLS 证书主体是 `O=Sift Science, Inc.`，同一张证书还覆盖 OpenTable、Razorpay、DigitalOcean 等 Sift 客户的子域名。Anthropic 只是把子域名指了过去，脚本和数据接收都在 Sift 的服务器上。【实测】

从证书和网页存档可以排出时间线：

- 2023-10-05：Anthropic 首次为这个子域名签发证书。此后 20 个历史版本里，有 19 个能在 Sift 官方地址的存档中找到完全相同的文件，剩下 1 个只是 gzip 编码不同。

- 2024-12：加入 FingerprintJS 3.4.2，带来 WebGL 与音频指纹。

- 2025-11：v118 加入无痕检测。

- 2026-03：v120 加入 webdriver、窗口外尺寸、通知权限三项反自动化信号。

- 2026-11-11：升到 v122。

这说明反自动化能力一直在增强，而且增强是 Sift 推送的，不是 Anthropic 自己改的。

![s.js 的构成：73% 是内嵌开源库，Sift 自写约 32 KB](https://img.riba2534.cn/images/2026/11/anthropic-sift-fp-20261127-02.jpg)

58 KB 里真正负责采集的不到一半：FingerprintJS 约占 28%，detectIncognito 约 15%，Sift 自有信号约 12%。其余是 crypto-js 的 MD5 实现、Babel 运行时，以及传输与命令队列。

FingerprintJS 被删掉了 7 个组件：

- 字体枚举既最耗时、区分度也最高，被删后没有任何替代实现。
- canvas、广告拦截、vendor 三项由 Sift 自己的信号补上。

FPJS 自己会算一个总指纹 visitorId，但它是“用到才计算”的属性，Sift 从来不读，所以既不计算也不上报。Sift 要的是原始组件，指纹在服务端自己算。【代码】

### claude.ai 怎么加载和配置它

![claude.ai 的加载门控：命中即不加载，放行后每换路径报一次](https://img.riba2534.cn/images/2026/11/anthropic-sift-fp-20261127-03.jpg)

两个站点的加载方式不同：

- claude.ai：前端组件在账户信息加载完成后，动态插入 script 标签。

- platform.claude.com：用 Next.js 的 lazyOnload 方式加载，即页面空闲时再加载。

两站推入的命令完全一致，下表的参数都是实测抓到的，账户 UUID 一项来自代码：

| 命令 | 参数 | 作用 |
| --- | --- | --- |
| `_setAccount` | `99dfa2e716` | Anthropic 在 Sift 的信标密钥（公开的前端值） |
| `_setTrackerUrl` | `s-cdn.anthropic.com` | 把上报地址从 `hexagon-analytics.com` 改成 Anthropic 子域名；这个子域名实际指向 Sift |
| `_setRedactedQueryParams` | `["q","returnTo"]` | 清空 URL 中搜索词和跳转地址这两个参数的值 |
| `_setUserId` | 账户 UUID（未登录时为空） | 把这台设备上的每次访问挂到你的账户名下 |
| `_setSessionId` | `activitySessionId` cookie（有效期 12 小时） | 把同一会话里的前端信标和后端业务事件关联起来 |
| `_trackPageview` | `{cacheStableSignals:true}` | 采集并上报一次；音频等稳定信号缓存在内存里复用 |

页面没有调用 `_setCookieDomain`，所以 `__ssid` 写在注册域上：

- claude.ai 写到 `.claude.ai`。
- platform 写到 `.claude.com`，与营销站 claude.com 共享。
- 营销站 claude.com 和 www\.anthropic.com 本身不加载 s.js。【实测】

前端代码里有一组不加载的条件：组织带 HIPAA 合规标记、功能开关 `sift_browser_script_kill_switch` 打开、路径属于 `/perks/` 或 `/desktop/approve/`、入口 URL 带一次性凭据参数。【代码】

> [!NOTE]
>
> 门控说明 Anthropic 主动避开了 HIPAA 场景和带一次性凭据的 URL。但整个 Sift 组件里没有任何 cookie 同意判断：同页的 Segment 分析会受同意设置控制，Sift 不会。Anthropic 的 Cookie 表也把 `__ssid` 列为“必要、不可拒绝”的 Security cookie。普通用户没有关闭它的开关。

## 一次上报怎么发生

![一次上报的时序：页面推命令 → 两路并行采集 → 一个 GIF 直达 Sift](https://img.riba2534.cn/images/2026/11/anthropic-sift-fp-20261127-04.jpg)

每次调用 `_trackPageview`，脚本都会先浅拷贝当前配置，然后同时启动两组采集：

- Sift 自有的 21 个信号：读写 `__ssid`、canvas 绘制、无痕检测、广告拦截诱饵、四项篡改检测等。

- FingerprintJS 的 28 个组件：它会等浏览器空闲才启动，并设了 10 秒超时。

两组结果合并后改成短字段名。没有会话 ID 时，用 `__ssid` 的 MD5 代替。最后拼成 querystring，以 `&z=z` 结尾，赋给一张 1×1 的 `Image`。请求发出后不读响应、不重试。【代码】

沙箱实测的时间线（相对页面导航开始）【实测】：

- 48 ms：写入 `__ssid`。
- 99–105 ms：绘制 canvas 并导出图像数据。
- 128 ms：查询存储配额（无痕检测）。
- 134 ms：离线渲染一段音频。
- 155 ms：执行 14 次媒体查询。
- 156–162 ms：读取 WebGL 显卡串。
- 163 ms：发出 GIF。

整个过程不到 200 ms，用户感知不到。

### 传输格式：明文 querystring，8 个字段做 MD5

下面是 claude.ai 登录页实际发出的一条信标，已打码，并按类别重新排版：

```
GET https://s-cdn.anthropic.com/images/87963.gif?
  bk=99dfa2e716 & r=9985…  & v=122 & cs=UTF-8 & h=claude.ai & l=zh-CN
  S=0016…(md5) & uu=d44c…(uuid) & t=[19 字符] & u=https%3A%2F%2Fclaude.ai%2Flogin
  ua=Mozilla/5.0 (X11; Linux x86_64) … Chrome/151.0.0.0 Safa…
  nm=2 & mh=6319… & np=5 & ph=332b… & sh=1322 & sw=2560 & cd=24 & p=Linux x86_64
  to=-480 & d=0 & ce=true & tp=0 & ol=true & pr=Gecko & ps=20030107 & vd=Google Inc.
  hc=64 & je=false & ss=true & ls=true & in=true & db=false
  tl=false & tr=false & ts=false & tb=false & ab=false & cf=e4da… & sri=0 & pf=26
  inc=false & bn=Chrome & ow=0 & oh=0 & wd=false & npe=default
  fph=c0f4… & fsh=1322 & fsw=2560 & fcd=24 & fp=Linux x86_64 & ftp=0 & fhc=64
  fss=true & fls=true & fin=true & fad=124.… & fdm=32 & fvf=chrome & fcg=srgb
  ffc=false & fm=0 & fc=0 & frm=false & fhdr=false & fmf=70d5… & fa=255
  fte=false & fts=false & fce=true & fpdf=true & fl=dfa0… & ft=Asia/Shanghai & pfe=9 & z=z
（登录后还会多出 ui=<账户 UUID 原文>）
```

| 特性 | 结论 |
| --- | --- |
| 加密 / 签名 / 压缩 | 都没有。任何能看到这个 URL 的一方，包括 Sift 的服务器日志、做 TLS 解密的企业代理、浏览器扩展，都能直接读出全部内容。【实测】 |
| 哈希 | 只有 `S、cf、fvch、fl、fph、fmf、mh、ph` 这 8 个字段是不加盐 MD5。例如 `fl` 就是 MD5("zh-CN")，`fvch` 是 MD5("vendor=…;renderer=…")。原值的可能取值少，用字典可以反查。【实测】 |
| 截断 | UA、URL、referrer 编码后超过 200 字符、标题超过 100 字符时，会把原文反复对半截断，直到不超长为止。中文标题通常只剩前几个字。【代码】 |
| 大小 | 1 个 GET 请求，URL 长 1.15–1.27 KB，含 77–79 个键。【实测】 |
| cookie | 信标请求本身不带 cookie。`__ssid` 的值放在 URL 参数 `uu` 里。【实测】 |

### 频率：路径每变一次就上报一次

s.js 自己不监听任何事件，上报次数完全由页面决定。claude.ai 的规则是：

- 路由的 pathname 每变化一次，调用一次 `_trackPageview`。
- 首次加载算 1 次。
- 切换对话（`/chat/<uuid>`）、进入设置或升级页各算 1 次。
- 发生重定向时，两个路径各报 1 次。
- 只改 query 或 hash、在同一个对话里发消息都不上报，也没有定时心跳。

实测中，每次切换路由后 0.1–1 秒内发出请求。【实测 + 代码】

## 上报内容全景：79 个字段分五类

![上报字段全景：79 个键分五类，只有 8 个做了 MD5](https://img.riba2534.cn/images/2026/11/anthropic-sift-fp-20261127-05.jpg)

下面五张表按类别拆开说明，每张表里都标出原始来源、上报形态，以及它能让服务端推出什么。字段代码就是 querystring 里的键名：带 `f` 前缀的来自 FingerprintJS，其余来自 Sift 自有信号。

### 身份标识：直接指认“你是谁”

| 字段 | 来源 | 形态 | 意味着什么 |
| --- | --- | --- | --- |
| `ui` | 页面传入的账户 UUID | 明文 | 每一次访问都和你的 Claude 账户绑定 |
| `uu` | `__ssid` cookie，随机 UUIDv4 | 明文 | 浏览器级的长期 ID，清 cookie 后才会变 |
| `S` | `activitySessionId`，没有时用 `__ssid` | MD5 | 把前端信标和后端业务请求的会话对齐 |
| `bk` | Anthropic 的信标密钥 | 明文 | 标明这条数据属于 Anthropic 的 Sift 租户 |
| `r v sri z` | 随机数、版本号 122、常量 0、结尾标记 | 明文 | 传输辅助字段，不带个人信息 |

### 硬件派生信号：这台机器的“体质”

| 字段 | 怎么算 | 反映的层次 | 稳定性 / 区分度 |
| --- | --- | --- | --- |
| `fvch` | WebGL 读取未屏蔽的显卡厂商和型号字符串，再做 MD5 | GPU 型号、驱动、图形后端 | 同一浏览器内极稳定；区分度最高 |
| `cf` | 在 2000×200 的离屏画布上画 emoji、Arial 文字和混合模式图形，导出后做 MD5 | GPU 与字体光栅化差异 | Chrome 下稳定；Firefox 每次会话随机化 |
| `fad` | 离线渲染一段三角波，经过压缩器后，对最后 500 个采样求和 | 浏览器的音频实现（不经过声卡） | 换浏览器就变：Chrome 约 124.04，Firefox 约 35.75 |
| `hc fhc` | `hardwareConcurrency` | CPU 逻辑核数 | 跨浏览器相同；Firefox 隐私窗口会改报 8 |
| `fdm` | `deviceMemory`，取整到 2 的幂 | 内存档位 | 只有 Chromium 在 HTTPS 页面上有这个值 |
| `fa` | 用浮点 NaN 的符号字节判断 | CPU 指令集：255 为 x86，127 为 ARM | 极稳定，约 1 bit 信息 |
| `sh sw fsh fsw` | `screen.width/height`；FPJS 的两个字段有字典序排序 bug | 显示器分辨率 | 跨浏览器相同；换显示器或改缩放会变 |
| `cd fcd fcg fhdr` | 色深、色域、HDR 媒体查询 | 显示器能力 | 低熵 |
| `tp ftp fte fts` | 触点数、能否创建触摸事件 | 是否触屏设备 | 低熵；可识别用桌面浏览器冒充手机 |
| `fmf` | 24 个 Math 函数的结果做 MD5 | JS 引擎的数学库实现 | 主要区分浏览器引擎家族 |

### 浏览器与系统环境：软件这一层

| 字段 | 内容 | 备注 |
| --- | --- | --- |
| `ua p fp` | User-Agent（截断）、平台 | 用于和其他字段交叉核对，判断是否篡改 |
| `l fl` | 界面语言；`fl` 是语言的 MD5，Chrome 下只取主语言 | `fl` 可以字典反查 |
| `to d ft` | 时区偏移、夏令时差、IANA 时区名 | 服务端可以和 IP 的地理位置比对 |
| `pr ps vd bn fvf` | product、productSub、vendor、浏览器名、厂商特征 | `bn` 能分出 Brave、Edge、Opera |
| `nm mh np ph fph fpdf` | MIME 类型数与 MD5、插件数与 MD5、插件名 MD5、PDF 查看器 | 无头浏览器的插件数通常为 0 |
| `ce fce ss ls in db fss fls fin je` | cookie、各类存储、Java 是否可用 | 只检测能力，不读取存储里的内容 |
| `dt ol cs ffc fm fc frm fic` | Do Not Track、在线状态、字符集、无障碍与偏好类媒体查询 | 低熵，主要用来凑组合 |

### 反自动化与反伪装：你是不是机器人、有没有在装

| 字段 | 检测什么 | 实测表现 |
| --- | --- | --- |
| `wd` | `navigator.webdriver` | Playwright 运行的各种模式都是 true；正常 Chrome 是 false |
| `npe ow oh` | 通知权限、浏览器外窗口尺寸 | 旧版无头浏览器的通知权限是 denied；后台标签页的外窗口尺寸为 0 |
| `tl tr` | 语言前后矛盾、屏幕尺寸小于可用区域 | 只有用 JS 改写 navigator 或 screen 时才会触发 |
| `ts tb` | UA、平台、触屏、引擎特征是否自相矛盾 | 有缺陷：检测到矛盾时字段直接消失，不会发 true |
| `inc` | 无痕模式（detectIncognito） | Chrome 151 失效；Firefox 隐私窗口能检出 |
| `ab` | 插入一个 `div.adsbox` 诱饵元素，看它是否被隐藏 | 用来识别广告拦截插件 |
| `pf pfe` | 两组采集各自的耗时（毫秒） | 可以作为时序特征，识别虚拟机或被注入过的环境 |

### 页面上下文：你在看什么

| 字段 | 内容 | 注意 |
| --- | --- | --- |
| `u` | 完整 `location.href` | 只清空 `q`、`returnTo` 两个参数的值；路径和 `#hash` 原样上报，对话页会带上对话 UUID |
| `t` | `document.title`，编码后最长 100 字符 | 对话页的标题是“对话名 + 页面名”，中文通常会留下前几个字 |
| `rf` | 来源页，会先尝试读取顶层或父级页面 | 实测曾带出 Cloudflare 人机挑战的一次性 token，没有被脱敏 |
| `h` | 主机名 | — |

> [!CAUTION]
>
> MD5 挡不住什么：语言、显卡串、插件名这类字段，原值的可能取值都很少，可以逐个列举。所以这 8 个哈希更像压缩长度，起不到匿名作用。真正能直接指认人的 `ui`、`uu`、`u`、`t` 恰好都是明文。

## 记住你的几把钥匙：标识符与持久化

![标识符寿命：账户 UUID 永久有效，指纹不落盘却最难清](https://img.riba2534.cn/images/2026/11/anthropic-sift-fp-20261127-06.jpg)

s.js 自己只往浏览器里写一个持久标识，就是 `__ssid`。但在 claude.ai 页面上，能把“这次访问”和“上次访问”串起来的东西远不止它一个。下表把它们放在一起比较：

| 标识 | 存在哪 | 寿命 | 怎么清 | 能否直接指认你 |
| --- | --- | --- | --- | --- |
| 账户 UUID（`ui`） | 服务端 | 账户存续期间一直有效 | 只能换账户 | 能 |
| `__ssid`（`uu`） | cookie `.claude.ai` | 脚本申请 4 年；Chrome 实际截到 400 天；官方 Cookie 表写 13 个月 | 清 cookie、无痕模式、新 profile | 间接（经由账户关联） |
| `anthropic-device-id` | host-only cookie | 300 天（官方写 10 个月） | 清 cookie | 间接 |
| `activitySessionId`（`S`） | cookie | 12 小时 | 过期或清 cookie | 间接 |
| 指纹组合 | 不存储，每次重新计算 | 只要环境不变就一直相同 | 清不掉，只能改环境 | 间接 |
| IP / ASN | 服务端 | 随网络变化 | 换网络 | 间接 |

### `__ssid` 的一生

每次上报时，脚本都去 `document.cookie` 里找 `__ssid`：

- 找不到、值长度小于 15、或者值是字符串 "undefined" / "null"，就用 `crypto.randomUUID()` 生成新值，写一个“当前年份 +4”过期的 cookie。

- 找到了就原样复用，不续期。

cookie 属性也有讲究：

- 写入时没设置 Secure 和 SameSite，JS 写的 cookie 本来也不能是 HttpOnly。所以页面上任何脚本都能读到它，它也会随每个发往 `*.claude.ai` 的请求一起发给 Anthropic 的服务器。

- cookie 域由脚本内置的顶级域名表推算，实际效果是“取最后两段”：claude.ai 上是 `.claude.ai`，platform 上是 `.claude.com`。两边的 `__ssid` 不同，但实测两站上报的 canvas、插件、数学库指纹完全一样。【代码 + 实测】

### 没有超级 cookie

全文检索并动态挂钩（hook）存储 API 之后确认，脚本不会往 localStorage、sessionStorage、IndexedDB、Cache Storage、Service Worker、`window.name` 写入任何标识，也不靠 ETag 或 HSTS 这类缓存机制存 ID。detectIncognito 在 Safari 和老版 Firefox 上会建一个临时 IndexedDB 数据库，随即删除；在 Chrome 上只查询存储配额，不碰 IndexedDB。所以清掉 `__ssid` 就是真的清掉了，脚本不会从别处把它恢复。【代码 + 实测】

### s.js 之外的第一方设备标识

claude.ai 的前端另有一个第一方 cookie `anthropic-device-id`。它作为请求头 `anthropic-device-id` 随每一次 API 调用发出，也用于 GrowthBook 实验曝光事件。`activitySessionId` 则通过请求头 `x-activity-session-id` 发给后端。【代码】

这样一来，Anthropic 后端手里同时有三样东西：

- 自己的设备 ID；
- Sift 信标里的会话 MD5；
- 账户 UUID。

三者可以把 Sift 的设备结论和具体业务请求精确对齐【推断】。不过这几个 ID 都是随机值，清 cookie 就会换新。

## 稳定性实测：清 cookie、换 profile、开无痕之后还剩什么

要回答“能不能一直认出这台电脑”，关键是看哪些字段在各种重置操作后不变。实验设计如下：

- 在本机沙箱里，用 HTTPS 的本地页面模仿 claude.ai 的接入方式加载原版 s.js。

- 所有发往 Sift 的请求都在本地拦截，实验期间没有任何数据发到外部。

- Chrome 151 和 Firefox 153 各自覆盖 7 类场景，共 35 次运行。

| 实验环境 | 说明 |
| --- | --- |
| 机器 | Linux x86\_64，64 个逻辑核，无独立 GPU：Chromium 用 SwiftShader 软件渲染，Firefox 用 llvmpipe 软件渲染 |
| 浏览器 | Chromium 151（Playwright 驱动和直接启动两种）、Firefox 153（Playwright 驱动和直接启动两种） |
| 页面 | 自签证书的 HTTPS 页面，用来保证安全上下文：非 HTTPS 页面上 `deviceMemory` 等字段会缺失 |
| 隔离 | 三层隔离：Playwright 拦截请求；本机 DNS 映射把 Sift 域名解析到本地；Firefox 运行在只有回环网卡的独立网络命名空间里 |

![稳定性矩阵：清 cookie、新 profile、无痕都只换掉 uu](https://img.riba2534.cn/images/2026/11/anthropic-sift-fp-20261127-07.jpg)

| 场景 | 变化的字段 | 结论 |
| --- | --- | --- |
| 同一 profile 重启后再访问 | 无，只有随机数和耗时在变 | 完全同一台设备 |
| 清空 cookie 和全部站点数据 | 只有 `uu` | 74 个字段不变 |
| 全新 profile | 只有 `uu` | 74 个字段不变 |
| Chrome 真实无痕窗口 | 只有 `uu`；`inc` 仍然是 false | 既没认出是无痕，也没换掉指纹 |
| Firefox 隐私窗口 | `uu`；核数从 64 改报 8；canvas 随机化；`inc`=true | 指纹弱化了，但被识别为隐私模式 |
| 只改 UA、语言或时区 | 只有对应的上下文字段；UA 改成 Windows 时 `ts` 消失 | 硬件层原样保留 |
| 改屏幕或窗口尺寸 | 屏幕和窗口相关的 6 个字段 | 其余不变 |
| 换到 Firefox | 显卡串、音频、数学库、canvas、插件、UA 等 | 只剩 16 个低熵字段相同 |

> [!TIP]
>
> **实测结论**：在同一个 Chromium 里做 10 次各种重置（重访、清数据、新 profile、无痕），`__ssid` 一共出现 8 个不同值，而去掉 `__ssid` 后的全量指纹哈希 10 次完全相同。服务端只要用任意一个稳定子集做匹配，就能把每个新的 `__ssid` 并回同一台设备。
>
> 这台机器 64 核、没有 GPU，比普通电脑更显眼。实验只能证明指纹**稳定**，不能证明它在人群中**唯一**。

## 有没有“机器码级”风控

> [!IMPORTANT]
>
> **直接回答**：
>
> - **没有硬件序列号级别的识别**，网页也做不到。
> - **有“浏览器安装级”的持久识别**：不换浏览器内核、不换显示和系统环境时，清 cookie、换 profile、开无痕都只会换掉一个随机 ID，指纹原样保留。
> - **账户、IP 和 Sift 全网数据会把剩下的缝隙补上。**
>
> “只要在这台电脑上就永远能被认出”这个说法过强，“在这台电脑的这个浏览器里，几乎总能被认出”是准确的。

![识别阶梯：从账户到硬件序列号，s.js 能摸到哪一层](https://img.riba2534.cn/images/2026/11/anthropic-sift-fp-20261127-08.jpg)

### 严格意义：浏览器拿不到硬件序列号

浏览器把网页关在沙箱里：

- W3C 的设计原则要求，暴露给网页的设备标识应当随机生成、按站点隔离、在用户清除数据时一并清除。

- WebRTC 早已用临时 mDNS 名替代真实的内网 IP。

- `deviceMemory` 只给出取整后的档位。

- WebUSB、WebAuthn 这类能碰到硬件的 API 都要用户逐次授权，s.js 也一个都没调用。

所以 MAC 地址、硬盘序列号、主板 UUID、Windows MachineGuid、TPM 背书密钥，网页脚本都拿不到。Sift 隐私声明的采集清单里出现过 MAC 地址，但那份清单同时覆盖 App SDK，网页端不可能拿到。【官方 + 推断】

### 实践意义：硬件派生信号几乎等于“这台机器的这个浏览器”

拿不到序列号，不等于认不出机器。s.js 采集的显卡型号、canvas 渲染结果、CPU 核数、内存档位、屏幕分辨率、CPU 架构、时区，都由硬件和操作系统决定，你清多少次浏览器数据都不会变。[第 6 章的实验](#稳定性实测清-cookie换-profile开无痕之后还剩什么)表明，在同一个 Chrome 里，它们就是一个稳定的设备签名。

Sift 官方说法与此吻合：

- 会“用多种方法计算多个设备指纹”，指纹里还包括 IP 和屏幕尺寸。
- 多信号指纹“按概率匹配设备”，“用户清除浏览器数据后仍能持续”。【官方】

![还能被认出来吗：账户 > 浏览器内核 > 硬件环境 > 网络，逐级变弱](https://img.riba2534.cn/images/2026/11/anthropic-sift-fp-20261127-09.jpg)

### “永远”为什么不成立

- **指纹会漂移**：
  - 浏览器大版本升级会改变音频、数学库和显卡串的格式；
  - 换显示器、改缩放、驱动升级、笔记本切换独显，都会改动部分字段；
  - 学术研究 FP-STALKER 测得，真实设备的指纹平均可被追踪 51.8 天，45.5% 的指纹一天内至少变化一项。

- **开源版指纹本身不精确**：FingerprintJS 官方自述，开源版的准确率只有 40–60%，ID 往往只能维持几周。真实流量中只有 33.6% 的浏览器指纹是唯一的，移动端只有 18.5%；同型号新机器会撞指纹，Sift 帮助中心也承认这一点。

- **真正把漂移补上的是另外三样东西**：登录同一账户、相同的出口 IP 或 ASN，以及 Sift 服务端的概率匹配和全网历史。这三样都不是“机器码”，换账户、换网络就能削弱。

### 原生客户端是另一回事

| 客户端 | 设备标识 | 说明 |
| --- | --- | --- |
| Claude Code CLI | `userID`、`machineID` | 两者都是 `crypto.randomBytes(32)` 生成的随机值，存在 `~/.claude.json`，删掉就会重新生成。`userID` 以 `device_id` 的名义随每个 API 请求的 metadata 发出，静态分析没有看到遥测开关能控制这一步。【代码，未抓包】 |
| Claude Code（OTEL） | `host.id` | 这是唯一会读取真实 OS 机器码的地方：Linux 上的 `/etc/machine-id`、macOS 的 IOPlatformUUID、Windows 的 MachineGuid。但只在显式开启 OTEL 并设置 `OTEL_RESOURCE_INCLUDE_HOST=1` 时才读取，而且发往你自己配置的 collector，不发给 Anthropic。【官方】 |
| Claude Desktop | `ant-did` | 首次启动时生成随机 UUID 并写入文件【官方，3P 部署文档】。社区称消费版也会以 `anthropic-device-id` 请求头发出，切换账号后不变【社区】。 |

结论一致：Anthropic 自家客户端默认使用的设备 ID 都是“随机生成并存在文件里的安装 ID”，不是硬件机器码。

## 服务端能做什么：从一台设备到跨站身份图谱

![关联图谱：一台设备把账户、cookie、IP、邮箱和支付连成网](https://img.riba2534.cn/images/2026/11/anthropic-sift-fp-20261127-10.jpg)

### 设备解析与关联图谱

Sift 的数据模型是：一个会话对应一个设备指纹，一个设备可以对应多个用户，一个用户也可以对应多个设备。在这个模型上：

- 页面用 `_setUserId` 把会话挂到账户上。

- 登录前的匿名浏览，通过会话 ID 回溯到同一账户。

- Console 的 Network 视图按设备 ID、cookie 指纹、IP、账单或收货地址，把共用这些属性的账户列在一起，可以批量处置。

- 官方帮助文档直说，同一设备上有多个用户，本身就是“更强的欺诈信号”。【官方】

Device Fingerprinting API 对每台设备给出以下信息【官方】：

- 首次出现时间；

- 这台设备上出现过的用户列表；

- Anthropic 自己打的 bad / not\_bad 标签；

- `network.first_seen` 和 `network.score`：前者是 Sift 在全部客户中首次见到这台设备的时间，后者是其他客户打的标签算出来的 0–1 风险分。

Anthropic 即使没有购买这个 API，Sift 的评分模型也照样使用设备指纹。【官方】

### 全网信誉与 Global Profile

Sift 自称每年处理 1 万亿以上事件，覆盖 3.4 万多个站点和 App。它明确写道：在网络中共享的数据包括“邮箱地址、IP 地址和设备指纹”。全局模型使用“所有客户的数据”，在一个站点识别出的欺诈者会影响其他站点的判断。

2026 年推出的 Global Profile 更进一步，可以按账户 ID、邮箱或手机号查询：

- 这个身份在其他 Sift 客户那里有多少关联账户，分布在哪些行业；
- 被其他客户 block 或 watch 过多少次；
- 有过多少拒付；
- 默认回看 12 个月。【官方】

同时，Sift 也强调“我们不给人打分，只给某站点上的某次交互打分”，阈值和处置由客户自己决定。【官方】

![从信号到处置：Sift 打分，Anthropic 定阈值，决策回流模型](https://img.riba2534.cn/images/2026/11/anthropic-sift-fp-20261127-11.jpg)

### 评分与处置

| 能力 | 官方依据 | 对你意味着什么 |
| --- | --- | --- |
| IP 情报 | 识别代理、VPN、机房、Tor 出口、云厂商 IP，IP 所属组织，以及 IP 与账单地址的距离 | 机房 IP 和 VPN 会直接抬高风险分 |
| 身份增强 | 邮箱年龄、一次性邮箱、按数字规范化识别相近邮箱（Sift 官方示例：johndoe123@ 与 johndoe124@）、电话线路类型、发卡行与卡号前几位 | 批量注册的邮箱和虚拟卡更容易被关联 |
| 聚合信号 | `users_per_device_id`、`devices_per_user`、`create_account_per_ip_global_1h`（全网范围）等 474 个可回传信号 | 同一台设备上的账户数会被直接计数 |
| 评分 | 账户滥用、支付滥用、账户盗用、内容滥用等多类分数 | 注册、登录、支付各有一套分数 |
| 工作流与决策 | 满足条件就自动拦截、转人工审核或放行；决策结果再反馈给模型 | 封号可能是自动的，申诉后的结果也会反哺模型 |

Anthropic 一侧有两点可以确认：

- 子处理者清单写明 Sift 用于“Fraud and abuse detection”，覆盖除 Claude for Government 外的全部产品。

- 2024 年 3 月，一位 Anthropic 员工在 Hacker News 上公开承认，注册环节的反欺诈“过于激进”，调低后解封了一批账号。

Anthropic 具体启用了哪些 Sift 产品、回传了哪些业务字段（比如支付卡信息）、阈值怎么设，外部无法确认。

## 反自动化与反伪装：哪些检测有效，哪些已经失效

![伪装检测映射：哪些手段会被识破，哪些检测已经失效](https://img.riba2534.cn/images/2026/11/anthropic-sift-fp-20261127-12.jpg)

| 手段 | 会被什么暴露 | 实测 |
| --- | --- | --- |
| Playwright / Selenium 驱动 | `wd=true` | 有效；去掉自动化启动参数后变为 false |
| 旧版无头 Chrome | UA 含 HeadlessChrome、插件数为 0、屏幕 800×600、通知权限 denied、canvas 与有头模式不同 | 破绽最多 |
| 新版无头 Chrome | UA 和屏幕尺寸 | canvas 与有头模式一致 |
| 改 UA 冒充 Windows 或 iPhone | platform、触屏能力、引擎特征和 UA 对不上 | 能检出，但 `ts`/`tb` 直接消失，不发 true |
| 用 JS 改写语言或屏幕 | `tl`、`tr` | 有效 |
| 只改时区 | 前端没有篡改标志；服务端可以拿时区和 IP 地理位置比对 | 前端不报警 |
| Chrome 无痕窗口 | `inc` | 失效：普通窗口和无痕窗口都报 10 GiB 配额 |
| Firefox 隐私窗口 | `inc` | 有效 |
| 广告拦截插件 | `ab` | 用诱饵元素检测 |

两个代码缺陷值得记下来：

- **篡改检测漏了 return**：`tamperedBrowserSignal` 和 `tamperedOSSignal` 只在判定为 false 的分支里返回结果，判定为 true 的分支都没有返回，所以“检测到篡改”在请求里表现为字段缺失。Sift 服务端如果知道这一点，缺失本身仍然是可用的信号。

- **无痕检测的判据过时**：detectIncognito 在 Chrome 上的判据是“配额小于两倍堆上限”，而当前 Chrome 在普通和无痕模式下都报固定的 10 GiB，这个判据恒为假。【代码 + 实测】

## claude.ai 上的完整风控栈

![claude.ai 风控全栈：从网络边缘到服务端共六层](https://img.riba2534.cn/images/2026/11/anthropic-sift-fp-20261127-13.jpg)

s.js 只是 claude.ai 风控的一层。把前端代码、cookie、子处理者清单放在一起看，从网络边缘到服务端共六层：

| 层 | 组件 | 管什么 | 关键标识 |
| --- | --- | --- | --- |
| ① 网络边缘 | Cloudflare Bot Management、Managed Challenge 人机挑战 | 机器人流量、挑战验证 | `cf_clearance`、`__cf_bm`、`_cfuvid` |
| ② 登录与关键动作 | hCaptcha（含隐形的客户端证明）、Google 登录 | 登录、魔法链接、短信验证、OAuth 同意 | 各动作独立的 sitekey；`g_state` |
| ③ 全站设备信标 | Sift s.js；claude.ai 前端自有的设备 ID 与会话 ID | 设备指纹、反自动化；API 请求的设备与会话归属 | `__ssid`、`anthropic-device-id`、`activitySessionId` |
| ④ 支付 | Stripe.js 与 Radar 反欺诈信号 | 支付欺诈（只在结算时加载） | `__stripe_mid`、`__stripe_sid` |
| ⑤ 身份核验 | Persona、Yoti | Free / Pro / Max 用户的身份验证（按需触发） | 证件、人脸 |
| ⑥ 服务端 | IP 情报、Sift 评分与工作流、Anthropic 自有规则（推断） | 代理与机房识别、风险评分、地区与多账户策略 | IP、ASN、账户 UUID |

另外，Datadog RUM 做性能监控（不录屏、默认遮蔽内容），Segment 做产品分析（受 cookie 同意控制），GrowthBook 管功能开关（含 Sift 的紧急关停开关），这三者不属于风控。子处理者清单里还有 Arkose Labs，但这次在 claude.ai 前端代码里没有找到它。

## 评价：边界、缺陷与隐私影响

### 设计上克制的地方

- 不采集行为：没有键盘、鼠标、滚动、剪贴板、表单监听。按键节奏、鼠标轨迹这类行为生物特征都没有采。

- 没有 evercookie，清 cookie 真的能清掉 ID；没有 WebRTC 内网 IP 探测，也不枚举字体。

- Anthropic 在 HIPAA 组织、一次性凭据 URL、福利页、桌面端授权页等场景下不加载 Sift，并对 `q`、`returnTo` 两个参数脱敏。

### 缺陷

| 问题 | 说明 |
| --- | --- |
| `ts` / `tb` 永远不会是 true | 判定为 true 的分支没有 return，检出篡改时字段直接消失 |
| `inc` 在 Chrome 上失效 | 配额判据过时，普通窗口和无痕窗口一样 |
| `tm`、`db` 是死字段 | `time_` 从来没有被赋值；`1 == openDatabase` 恒为 false |
| 屏幕字段的排序 bug | FPJS 对宽高做字典序排序，1366×768 被报成 768/1366 |
| cookie 域推算 | 遇到 `.co.uk`、`.com.cn` 这类多级后缀会算错，导致每次都重新生成 ID。claude.ai 不受影响 |
| URL 脱敏不完整 | 只处理 query 里的指定参数，路径和 `#hash` 原样上报；实测带出过 Cloudflare 人机挑战的一次性 token |

### 隐私影响与你的权利

- **数据直达第三方**：数据名义上发给 anthropic.com 的子域名，实际进入 Sift 的服务器，浏览器的第三方请求拦截很难识别出来。Sift 服务条款写明客户数据会与其他客户的数据“混合”（commingled），用于改进它的全局模型；隐私声明则说会在全部客户网络中关联共同的数据属性。

- **对话元数据外泄到第三方**：登录后，对话 UUID、对话标题开头、账户 UUID 会随每次路由切换一起发给 Sift。

- **政策披露是笼统的**：
  - Anthropic 隐私政策只写了会把设备与连接信息（含“概率性标识符”）分享给反欺诈服务商，没有点名 Sift，也没写保留期。
  - Cookie 表把 `__ssid` 列为第一方的必要 cookie，没说明它属于 Sift。
  - Usage Policy 在 2026-11-12 版新增：禁止以规避检测为目的创建多个账户，禁止通过消费级订阅转售或代理。

- **你能做什么**：
  - 欧盟、英国、瑞士居民可以把 Sift 当作数据控制者（controller），通过 privacy@sift.com 或 [sift.com/data-request](https://sift.com/data-request/) 申请访问或删除数据，但 Sift 保留以“维护模型准确性”为由继续保存数据的权利。
  - 美国居民按 Sift 的说法应先联系 Anthropic。

## 附录

### 代码入口

行号对应把 s.js 用 prettier 3 格式化后的 3,677 行版本。

| 函数 / 对象 | 行号 | 作用 |
| --- | --- | --- |
| `R` / `L` | 624–1043 | crypto-js MD5，以及输出 32 位 hex 的包装函数 |
| `$` | 1067–1118 | FingerprintJS 组件到 31 个 `f*` 字段的映射 |
| `K` | 1119–1176 | Sift 内部字段到短键名的映射 |
| `Ae` | 1599–2033 | FingerprintJS 的 28 个组件（audio、videoCard、math 等） |
| `We` / `He` | 2358–2412 | 生成 UUID；写 cookie 并推算 cookie 域 |
| detectIncognito | 2425–2873 | 无痕检测 |
| `Ye` / `Xe` / `Ze` | 2876–2911 | 截断、拼 querystring、URL 脱敏 |
| `et` | 2913–3333 | Sift 自有的 21 个信号 |
| `rt` / `lt` / `ct` | 3365–3570 | 采集流水线与 GIF 发送 |
| `vt` 与 `window._sift` | 3586–3676 | 命令接口与命令队列 |

### 调研方法

| 调研线 | 做了什么 |
| --- | --- |
| 静态逆向：FPJS 层 | 逐个组件对照上游 v3.4.2 源码；把 MD5 和 MurmurHash3 抄到独立脚本，与标准实现比对结果 |
| 静态逆向：Sift 层 | 分析 21 个信号、标识符、存储痕迹、命令接口；全文检索并列出“没做的事”；手抄关键函数验证 |
| 沙箱实测 | Chromium 151 与 Firefox 153 共 35 次运行，覆盖重访、清数据、新 profile、无痕、无头、篡改、跨浏览器；对外请求数为 0 |
| claude.ai 接入 | 在本机 Chrome 里新开自己的标签页，挂钩 `window._sift`（未登录）；下载并分析 claude.ai 的 961 个前端 chunk 与 platform 的 RSC 数据 |
| Sift 服务端 | Sift 开发者文档、帮助中心、隐私声明、服务条款、博客、专利；W3C、IETF、MDN 文档与学术论文 |
| Anthropic 侧 | 隐私政策及其历史版本、Cookie 表、子处理者清单、Usage Policy；与 Sift 官方脚本逐字节比对；DNS 与证书查询；网页存档里的历史版本；Claude Code 二进制静态检查 |

### 未验证事项

- 登录状态下 `ui` 是否就是账户 UUID，对话页的 `u`、`t` 是否带对话 UUID 和标题：目前只有代码证据，调研用的浏览器没有登录。

- Sift 设备 ID 的具体匹配算法、返回给不同客户的设备 ID 是否相同：官方没有公开。

- Anthropic 启用了哪些 Sift 产品、回传了哪些 Events API 字段（尤其是支付卡和电话）、阈值怎么设。

- 真实 GPU 机器上 `fvch` 的区分度，以及 Safari 下的行为：本次只测了一台无 GPU 的 Linux 机器。

- Claude Code 设置 `DISABLE_TELEMETRY` 后，API 请求的 metadata 里是否仍然带 `device_id`：只有静态代码推断，没有抓包。

- 社区关于“同一设备多号连坐”的说法：有正反两方面的个案，无法核实。官方材料里没有任何一处写到设备连坐。

### 参考来源

- [Sift JavaScript API 文档](https://developers.sift.com/docs/curl/javascript-api/)
- [Sift Device Fingerprinting API](https://developers.sift.com/docs/curl/device-fingerprinting-api)
- [Sift Global Profile API](https://developers.sift.com/docs/curl/global-profile-api)
- [Sift：One trillion events power the Global Data Network](https://sift.com/blog/one-trillion-events-power-the-sift-global-data-network/)
- [Sift Service Privacy Notice](https://sift.com/legal-and-compliance/service-privacy-notice/)
- [Sift 帮助中心：设备与浏览器指纹](https://siftscience.zendesk.com/hc/en-us/articles/201604936-What-is-device-browser-fingerprint-And-does-Sift-have-it)
- [Anthropic 子处理者清单](https://trust.anthropic.com/subprocessors)
- [Anthropic 隐私政策](https://www.anthropic.com/legal/privacy)
- [Anthropic Cookie 表](https://privacy.claude.com/en/articles/9020432-what-cookies-does-anthropic-use)
- [Anthropic Usage Policy](https://www.anthropic.com/legal/aup)
- [Claude Code 数据使用说明](https://code.claude.com/docs/en/data-usage)
- [Claude Code 监控与 OTEL](https://code.claude.com/docs/en/monitoring-usage)
- [FingerprintJS v3 README](https://github.com/fingerprintjs/fingerprintjs/tree/v3)
- [detectIncognito](https://github.com/Joe12387/detectIncognito)
- [W3C TAG Web Platform Design Principles](https://w3ctag.github.io/design-principles/)
- [Laperdrix 等：Browser Fingerprinting 综述](https://arxiv.org/pdf/1905.01051)
- [HN：Anthropic 员工谈注册反欺诈](https://news.ycombinator.com/item?id=39708432)
