---
title: "我们正在进入软件奇点"
date: 2026-12-22T12:40:30+08:00
draft: false
featured_image: "https://img.riba2534.cn/images/2026/12/boris-cherny-software-singularity-cover.jpg"
description: "Claude Code 创造者 Boris Cherny 谈软件开发的变化：从机器码、高级语言到提示词，写软件的摩擦一再下降，构建软件正变得比规划软件更快。"
tags:
- 转载
- AI
- Agent
- Claude Code
- 行业趋势
categories:
- AI
comment: true
---

> 原文链接：[We are entering the software singularity](https://borischerny.com/ai/2026/12/21/software-singularity.html)（2026 年 12 月 21 日发布于作者个人博客）
>
> 原文作者：
>
> - [Boris Cherny](https://borischerny.com/about)（[@bcherny](https://x.com/bcherny)）：Anthropic 软件工程师，Claude Code 的创造者。此前在 Instagram 工作，著有 O’Reilly 的《Programming TypeScript》。本文以他的第一人称视角写成。
>
> 本文为原文的完整简体中文翻译。前三张插图只把图中的英文标签换成了中文，其余与原图一致。

1948 年，软件时代开始了。从机器码起步，我们开始把虚拟的指令载入计算机内存来编程，而不再像此前几十年那样使用实体的打孔卡和开关。随后我们造出了第一批高级语言。在接下来的几十年里，它们越来越精密：从 COBOL，到 Prolog，到 Python、Haskell、Java，以及介于其间的每一个语言家族。现在，我们写的是提示词，由模型用它来生成源代码。

如果我们按语言[把所有程序的全集画成图](https://claude.ai/code/cshk_01VZTty4Yxz4ZChr33PmboDWT8MSEt2pkYuJSayKAV7jby)，就能比较随着时间推移，表达同一个程序需要多少代码。x 轴表示该语言问世的年份。

![历年来，表达同一批程序需要多少字符](https://img.riba2534.cn/images/2026/12/boris-cherny-software-singularity-01-characters-per-program.jpg)

这个指标并不完美，但可以近似地代表我所说的*摩擦*，经济学家可能会叫它*交易成本*：从一个人想要什么，到机器把它做出来，这中间的额外开销。从这个角度看，软件编程有三个截然不同的时代：

1. 机器码与汇编（1948–1957）
2. 高级语言（1957–2024）
3. 用提示词驱动 AI（2024 年至今）

高级语言更接近英语，而不是计算机硬件的 0 和 1。相比汇编，凭意愿让一个程序诞生所要付出的摩擦下降了一个数量级：做出能用的软件不仅敲键次数更少，需要的专门教育和领域专长也更少。把一部分苦活交给编译器之后，程序员的生产力提高了。与此同时，更高的抽象层次让更多人能够进入这个领域。这增加了对程序员的需求，也让世界上的软件数量急剧膨胀，反过来又让人们在面对范围大得多的各类问题时，更容易想到用软件来解决。在将近一个世纪的时间里，软件从一项专注于政府和科研的小众技术，成长为支撑现代生活大部分领域的东西，从交通，到金融，到医疗、商业和娱乐。然而，绝大多数本可以用软件解决的问题并没有用软件解决，因为世界上的程序员仍然相对很少。很多时候，成本就是太高，不值得去做。

![不同时期世界上有多少人会编程，用行星大小表示](https://img.riba2534.cn/images/2026/12/boris-cherny-software-singularity-02-people-who-can-write-software.jpg)

几年前，摩擦*再一次*开始下降，又是一个数量级，因为 LLM 已经强大到让我们可以通过提示词来创建程序，而不必手写源代码。摩擦还在继续下降：今天写一个程序所需的提示词比一年前更少。模型能够独立完成的任务长度，以熟练人类所需的时间来衡量，在 2025 年 3 月是[大约五十分钟](https://arxiv.org/html/2503.14499v1)，现在则是[大约三十到四十小时](https://metr.org/blog/2026-11-20-q4-2026-capability-update/)，实际使用中往往还要长得多。我们已经从硬件，走到机器码，走到高级语言，走到智能体，再走到[管理智能体的智能体](https://code.claude.com/docs/en/claude-projects)。

模型越来越擅长写代码，因此在整个行业里，由它们编写的代码占比也越来越高。2025 年 2 月 Claude Code 发布时，Anthropic 合并的代码中由 Claude 编写的只占很低的个位数百分比。十五个月后，这个比例超过了 80%。今天它已接近 [100%](https://www.youtube.com/watch?v=Ghu6Od2nCuA)，而我已经一年多没有手写过一行代码了。在 Google，新代码中由 AI 编写的份额在大约一年半的时间里[增至三倍，达到四分之三](https://www.semafor.com/article/04/24/2026/google-ceo-says-75-of-companys-new-code-is-ai-generated)。由 LLM 编写更多代码，在[整个](https://techcrunch.com/2026/02/12/spotify-says-its-best-developers-havent-written-a-line-of-code-since-december-thanks-to-ai/)[行业](https://www.fool.com/earnings/call-transcripts/2026/05/05/shopify-shop-q1-2026-earnings-transcript/)里[已经](https://techcrunch.com/2026/05/08/airbnb-says-ai-now-writes-60-of-its-new-code/)[越来越](https://www.carscoops.com/2026/04/gm-ai-autonomy-code/)[普遍](https://cointelegraph.com/news/over-95-of-coinbases-code-is-now-written-with-ai)。

随着写代码的摩擦降低，软件开发的节奏也在加快。在 Anthropic，一名产品工程师现在的产出，相当于几年前 [10 到 100 名](https://www.sec.gov/Archives/edgar/data/2130357/000162828026068676/anthropicpbc-sx1ax1.htm#:~:text=the%20preceding%20quarter.-,Operating,-Efficiency)工程师的产出，而且产出增长的速度本身也在加快（这里说的不是[模型研究](https://www.anthropic.com/institute/recursive-self-improvement)的加速，而是我们为自己和客户构建产品的开发节奏）。而且，即使我们产出的代码更多了，流到线上的缺陷却[大幅减少](https://claude.dev/blog/solving-code-review-at-anthropic/)，可靠性和性能也因此得到改善。过去一年里，我们中的许多人已经不再手工编写、调试和优化代码；我们也越来越多地把护送代码上线的过程自动化了。Claude Code 是用 Claude 写的，我们把代码发布到生产环境的工具也是。

走到这一步的路并不笔直。今年 3 月，我发布了一个 bug，它[让 Claude 变得健忘](https://www.anthropic.com/engineering/april-23-postmortem)，持续了两周；这处改动通过了我们所有的人工检查和自动检查。事后我们在能看到全部代码的条件下重放那次评审，Opus 4.6 仍然没有发现它，而十周后发布的 Opus 4.7 抓住了它。从高级语言走向提示词的路上，我经历过许多这样的失误；每一次失败都是一个测试用例，我会检查它、反复迭代，并把解决办法自动化，让它不再发生。

![从语言，到印刷机，到软件，再到 AI](https://img.riba2534.cn/images/2026/12/boris-cherny-software-singularity-03-leverage.jpg)

产品开发的加速，部分来自于反复找出并解决各个环节的瓶颈，包括[设计](https://claude.com/product/design)、[编码](https://claude.com/product/claude-code)、[权限确认](https://claude.com/resources/articles/auto-mode-default-in-claude-code)、[代码评审](https://claude.com/product/code-review)、[合并代码](https://code.claude.com/docs/en/approvals)、[安全评审](https://support.claude.com/en/articles/11932705-automated-security-reviews-in-claude-code)以及其他流程。由于我们的基础设施是用代码表达的，模型就有了双重杠杆：它既编写代码，又通过更好的基础设施，让这些代码更快、更便宜地交付给用户。提速在很大程度上也来自文化：在 Anthropic，个人有权尝试新想法，有权提出并负责大块的产品领域和业务线，做事时几乎没有不必要的繁文缛节和官僚程序。结果是，单个人负责的工作范围正在迅速扩大：现在经常是一两名工程师负责以前需要几十甚至几百名工程师的产品和功能。非常小的团队，有时只有一两个人，正在构建新的[编程语言](https://github.com/anthropics/rattle)、[浏览器](https://github.com/senko/swb)和[操作系统](https://omarchy.org/)（这些属于我们这个行业构建过的最复杂的软件）。在越来越多的领域里，我们不得不持续寻找更难的问题交给模型。

随着构建软件遇到的摩擦变小，完成工作所需的时间正在急剧缩短。过去，我参与的软件项目以周、月、年来计。大型新产品、重大的基础设施迁移和新系统，有时需要成百上千名工程师花很多年才能完成。现在，一个项目要花这么长时间已经极其罕见。过去需要几百名工程师花好几年的事，现在只需要几名工程师花几个[月](https://www.anthropic.com/research/migrating-api-to-rust)。从想法到生产环境的距离还在继续缩短。我在自己的工作和同事的工作中都看到了这一点，在与朋友、[客户](https://www.salesforce.com/news/stories/how-engineering-became-agentic/)和 [CTO](https://claude.com/office-hours) 们的交谈中也听到了同样的情况。

例外仍然存在：一些大型基础设施项目仍要花很多个月才能完成；影响大量用户、或者需要许多团队协调的重大产品改动，也仍然可能耗时很长。大多数情况下，拖慢进度的是与非工程职能部门、其他团队和组织的协调，或者公司自身的流程。在某些情况下，要引导模型产出正确的代码、连贯的系统和好用的产品，仍然需要大量人力，这也是我自己觉得吃力的地方，我预计更先进的模型很快会改善这一点。

![接近事件视界](https://img.riba2534.cn/images/2026/12/boris-cherny-software-singularity-04-event-horizon.jpg)

向前看正变得越来越难。刚组建 Claude Code 团队时，我们会制定六个月的路线图，规划产品的走向。第一份路线图花了 4 到 6 个月完成；下一份花了 2 到 3 个月；再下一份是一个月；后来我们放弃了长期路线图，转而专注于改进我们的*流程*，也就是怎样迭代、怎样弄清楚接下来该做什么。作为一个团队，我们设定目标，就共同的方法达成一致，然后让个人和小组自己决定怎么抵达那里。我越来越发现，构建软件所需的大部分工作已经不再是编码，而是把应该构建什么*表达清楚*：产品问题、高层系统设计、验证假设的流程。一旦能把这些讲清楚，我们就把执行交给 Claude 去构建，自己则去构想下一个大点子。

我经常问自己，未来的软件会是什么样子。想象一下，向 1950 年的程序员解释 Chromium，或者向 1970 年代的游戏开发者解释 Grand Theft Auto（《侠盗猎车手》）：因为当时抽象层次还没有搭建得足够高，也因为创造软件是一个缓慢而繁琐的过程，人们很难想象这样的大型应用，更不用说想象市场会需要更多的互联网应用和家用电子游戏。我也会想，要怎么向我的祖父（一位六七十年代的程序员）解释，提示词如今让非工程师也能在眨眼之间写出自己想要的软件。随着我们沿着抽象的阶梯向上攀登，我们有了一种新的、更高级的语言来表达代码，而它原来就是英语（或者日语，或者西班牙语……）！这两件事在几十年前听起来一定都不可能。十年之后会存在什么今天在我们听来不可能的东西？

作为程序员，很容易陷在日常事务里，但退后一步看，过去这几年是一次相变。一个小团队能做的工作多了一个数量级，速度快了一个数量级，可以去攻克难度最高的软件项目，而在过去，如果你的团队太小，或者你没有合适的教育背景或经验，这些项目是遥不可及的。看清前方正变得越来越难，因为等到我们能想象出它的时候，我们已经可以直接把它造出来了。每一天，我都觉得限制不再是代码，而是我自己想象下一步的能力。

我们正在进入软件奇点：在这个点上，构建软件变得比规划软件更快。相比 [Good](https://gwern.net/doc/ai/1966-good.pdf)、[Vinge](https://edoras.sdsu.edu/~vinge/misc/singularity.html)、[Kurzweil](https://www.thekurzweillibrary.com/images/SingularityisNear_Chapter1.pdf) 和 [Hanson](https://spectrum.ieee.org/economics-of-the-singularity) 所说的奇点，这是一个更窄的概念。它不需要比我们更聪明的机器，只需要机器把想法变成可用软件的速度，快过我们决定下一步做什么的速度。而且，它或许是一个普遍意义上的奇点正在形成的第一个证据。

接下来会发生什么？这取决于我们所有人。

![命令行提示符与光标](https://img.riba2534.cn/images/2026/12/boris-cherny-software-singularity-05-prompt.jpg)
