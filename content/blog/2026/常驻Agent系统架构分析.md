---
title: "常驻 Agent 系统架构分析：深度解读 Anthropic《Building always-on agents》"
date: 2026-12-03T07:12:05+08:00
draft: false
featured_image: "https://img.riba2534.cn/images/2026/12/always-on-agents-cover.png"
description: "解读 Anthropic 的《Building always-on agents》：常驻 Agent 的 Agent loop 和普通 Agent 完全一样，区别全在外围的五个原语：event inbox、timers、memory、permissions、outbox。本文逐个拆解每个原语守住的不变量、在 Claude Managed Agents 上的落地方式，以及原文没有说透的风险和自建、托管、混合的选型。"
tags:
- Agent
- Anthropic
- Claude
- Managed Agents
- 架构设计
categories:
- AI
comment: true
---

> 分析对象：[Building always-on agents](https://claude.com/resources/articles/building-always-on-agents)（William Hu，2026-11-13）

![原文头图。Building always-on agents，William Hu，Claude 官网 Best practices 栏目，2026-11-13](https://img.riba2534.cn/images/2026/12/always-on-agents-header.png)

*原文头图。Building always-on agents，William Hu，Claude 官网 Best practices 栏目，2026-11-13*

## 1 文章与架构全览

这篇文章讨论的是一类正在回潮的 Agent：它们不等用户开口，会被 webhook、定时任务、后台作业唤醒，跨越很多次会话持续做事。文章的核心判断是：常驻 Agent 的 Agent loop（模型调用工具、读结果、再决策的循环）和普通 Agent 完全一样，区别全在外围架构。外围由五个原语组成：event inbox（事件收件箱）、timers（定时器）、memory（记忆）、permissions（权限）和 outbox（发件箱）。下图把这五个原语、一次唤醒的主链路，以及它们在托管方案里的归属画在一起。

![图 1：常驻 Agent = 不变的 Agent loop + 五个外围原语](https://img.riba2534.cn/images/2026/12/always-on-agents-fig-01.jpg)

*图 1：常驻 Agent = 不变的 Agent loop + 五个外围原语*

读这张图可以抓三条线。第一条是主链路：所有触发先写进 inbox，由唯一的 worker 取走并启动一次 run；run 读记忆、在权限内行动、写回记忆，最后把结果写进 outbox 送达用户。第二条是回环：用户的回复、审批结果和到期的 timer 都会重新变成 inbox 里的事件，于是一次次短 run 连成没有尽头的循环。第三条是责任分界：Claude Managed Agents 托管了 session、记忆、权限和固定节奏的定时，inbox、follow-up 定时器和 outbox 仍要自己建。

### 1.1 核心结论

1. **「常驻」是体验，不是运行方式**。Agent 大部分时间在休眠，不消耗 token；它被事件唤醒，跑一个短 run，把状态写回外部存储，然后再次休眠。工程上这是一个事件驱动、状态外置的分布式系统。

1. **五个原语各守一条不变量**。inbox 保证事件不丢、不并发执行；timers 让 Agent 能主动醒来；memory 让断续的 run 保持连贯；permissions 让无人值守的动作有人把关；outbox 让输出克制、可重投。

1. **最难的两件事是权限和发送量**。文章明确说权限是风险最高的环节；发送量（打扰还是漏报）文章只给了原则：用 evals 找平衡，先安静，再逐步赢得用户注意力。

1. **托管方案接管了最重的基础设施，但留下了接缝**。Managed Agents 用「brain 与 hands 分离」提供可恢复的 session，用 memory store、permission policies、vault 和 scheduled deployments 覆盖了四个原语的大部分；inbox、follow-up 和 outbox 仍需自建，而 scheduled deployment 绕过 inbox 直接开 session，会形成两个入口。

1. **文章里的成本数字要看口径**。「Opus 5.5 每解决一题成本比 Opus 5 低 78%」来自一个接近饱和的 SWE-bench Pro 子集；「常规负载低 40%」出自 Opus 5.5 发布文，是另一种口径，两者不宜直接比较。

### 1.2 关键数字

| 数字 | 含义 | 出处 | 状态 |
| --- | --- | --- | --- |
| **78% / 40%** | Opus 5 → Opus 5.5：SWE-bench Pro 子集上每解决一题成本降 78%；常规负载运行成本降 40% | 原文；Optimizing for cost and intelligence；Opus 5.5 发布文 | 已核对 |
| **0.4% / 17%** | Claude Code auto mode 分类器：真实流量误报率 0.4%，真实越权动作漏报率 17% | Claude Code auto mode 研究文（2026-03） | 已核对 |
| **3 次** | Managed Agents webhook 每个事件最多投递 3 次，不保序，失败即丢弃 | Managed Agents · Webhooks | 已核对 |
| **15%（5 秒–9 分钟）** | scheduled deployment 实际触发时间的抖动幅度 | Managed Agents · Scheduled deployments | 已核对 |
| **100 KB / 1 万 / 8** | memory store 单条上限、每个 store 条数上限、每个 session 可挂载的 store 数 | Managed Agents · Memory | 已核对 |
| **p50 −60% / p95 −90%+** | brain/hands 解耦、容器按需创建后的首 token 延迟降幅 | Scaling Managed Agents 研究文 | 已核对 |
| **5 分钟 / 1 小时** | prompt cache 的两档 TTL；两次 run 间隔超过 TTL 时，固定开销要重新写缓存 | Prompt caching 文档 | 已核对 |

### 1.3 术语速查

| 术语 | 本文中的含义 |
| --- | --- |
| Always-on agent（常驻 Agent） | 有状态、会主动行动的 Agent：跨会话管理上下文，在没有直接监督时也会行动 |
| Agent loop（Agent 循环） | 模型根据环境反馈在循环里调用工具的内核，常驻 Agent 与普通 Agent 共用 |
| Run（一次运行） | 一段工作：接收事件、完成任务、保存经过，然后结束 |
| Session（会话） | run 所在的消息与工具调用记录；后续 run 可以恢复它，也可以新开 |
| Event inbox（事件收件箱） | 持久化的事件表，所有触发源先写入这里，再由 worker 取走 |
| Handler / Worker | handler 是写入事件的 HTTP 端点；worker 是读取事件、启动 run 的后台服务 |
| Follow-up / Schedule | 两类定时器：follow-up 是 Agent 给自己设的截止时间；schedule 是固定节奏的周期任务 |
| Scheduler（调度器） | 定期轮询定时器表，把到期的定时器变成 inbox 事件 |
| Dreaming（做梦） | 回看过往 session 来整理记忆：合并重复、替换过时条目、发现跨 run 的模式 |
| Compaction（压缩） | 把较早的对话压成摘要，给上下文腾出空间；会丢细节 |
| Auto mode（自动模式） | 用分类器审查高风险操作、拦截危险操作的权限模式，源自 Claude Code |
| Deferred tool call（延迟工具调用） | 把一次工具调用挂起等用户答复；run 结束、session 停在调用中途，答复回来后恢复 |
| Outbox / Dispatcher | outbox 是出站消息表；dispatcher 读取待发消息、决定投递什么并发送 |
| Claude Managed Agents | Anthropic 的托管 Agent 运行时（beta），提供 session、记忆、权限、凭证与定时等组件 |
| Harness / Sandbox | harness 是驱动模型循环的程序（brain 的一部分）；sandbox 是执行工具的容器（hands） |

## 2 为什么是现在：判断力与成本两个拐点

文章开篇说，过去几个月常驻 Agent 出现了明显的回潮，并给出两个原因。

**第一，模型判断力变强了**。最新模型更能理解用户意图，也更清楚什么时候该停下来和用户确认。对常驻 Agent 来说这一点是前提：它大部分时间无人监督，「何时行动、何时询问、何时沉默」本身就是产品质量。

**第二，智能在变便宜，长周期任务受益最多**。文章举的例子是：在一个长周期编码基准上，Opus 5.5 每解决一个任务的成本比 Opus 5 低 78%，常规负载只低 40%。

### 2.1 78% 与 40% 不是同一把尺子

回到出处核对后，这两个数字的口径并不一致：

| 维度 | 78% | 40% |
| --- | --- | --- |
| 出处 | 文档 Optimizing for cost and intelligence 的升级对比表 | Introducing Claude Opus 5.5 发布文（2026-09-22） |
| 口径 | 每解决一题的成本（失败的尝试也计费） | 默认设置下「typical workloads」的运行成本，文中没有定义典型负载 |
| 基准 | SWE-bench Pro 的内部子集；解出率 91.9% → 92.8%，几乎持平 | 未给出具体基准 |
| 来源构成 | 默认 effort 从 high 降到 medium，加上降价；按 Opus 5 的价格算约降 69% | 未拆分 |

文档自己的解释是：旧模型已经能解出大多数题目时，节省多少由每次尝试的成本决定。也就是说，78% 主要说明「在饱和的任务上更便宜」，并不直接证明「长周期任务受益最多」。

> [!IMPORTANT]
>
> **分析**：对常驻 Agent 更相关的成本因素可能是缓存读取。每次 run 都要重新加载系统提示、工具定义和记忆文件，这部分适合缓存；Opus 5.5 的缓存读取价是基础输入价的 0.05 倍（多数模型是 0.1 倍）。发布文也说缓存读取占了智能体与编码工作成本的大头。所以「常驻 Agent 变便宜」的更直接理由，是固定开销的缓存读取变便宜了。

### 2.2 同一个内核，不同的外围

文章说常驻 Agent 底层运行的仍是 Anthropic 在《Building effective agents》里定义的 core loop：在模型上加检索、工具和记忆（augmented LLM），让模型根据环境反馈在循环里自己决定下一步调用什么工具。常驻 Agent 没有改动这个内核，改的是内核之外的一切：谁来唤醒它、状态放在哪里、谁替用户把关、结果怎么送达。

![图 2：差别不在 loop，而在 loop 之外](https://img.riba2534.cn/images/2026/12/always-on-agents-fig-02.jpg)

*图 2：差别不在 loop，而在 loop 之外*

> [!IMPORTANT]
>
> **分析**：换个角度看，常驻 Agent 是「外层 workflow、内层 agent」。inbox、worker、scheduler、dispatcher 都是预先写好的代码路径（Building effective agents 里所说的 workflow），只有每次 run 内部才把控制权交给模型。可靠性靠外层的确定性代码，灵活性靠内层的模型判断。

Anthropic 自家已经有多款产品按这个形态运行，例如 Claude Code 的 routines（定时、API 和 GitHub webhook 三种触发）、Claude Duet（每天早上发简报、每隔几小时检查一次已连接账户），以及 Managed Agents 客户用定时部署做的周报分析和会议跟进（来源见附录，这些产品细节由调研子任务读取，未逐条复核）。

## 3 「常驻」是一种错觉：睡眠、唤醒与 run

文章第一节就点破了标题：常驻 Agent 其实并不「常驻」，这只是对用户体验的描述。真实情况是 Agent 大部分时间在休眠，周期性地醒来工作。

![图 3：大部分时间在休眠，token 只花在短暂的 run 上](https://img.riba2534.cn/images/2026/12/always-on-agents-fig-03.jpg)

*图 3：大部分时间在休眠，token 只花在短暂的 run 上*

每一段工作叫一次 **run**：Agent 收到一个事件，完成任务，然后保存这次发生了什么。run 在一个 **session** 里进行，session 就是消息和工具调用的记录。run 结束后 Agent 回到休眠，循环无限重复。原文配图把一次 run 拆成四步：事件到达、启动 session、运行 Agent loop、把结果写回跨 run 保留的存储。

### 3.1 恢复旧 session 还是新开一个

文章给的规则很简单：延续之前工作的事件（例如用户对上一条消息的回复）恢复原来的 session，其他事件新建 session。两种选择的代价不同：

| 维度 | 恢复已有 session | 新建 session |
| --- | --- | --- |
| 上下文 | 带回之前所有消息与工具调用，Agent 记得刚才在做什么 | 只有固定开销（系统提示、工具、记忆文件）加触发事件 |
| 成本 | 上下文随 run 增长，越来越贵 | 每次都从精简的起点开始 |
| 连贯性来源 | session 记录本身 | 完全依赖记忆 |
| 适用 | 用户回复、审批答复、同一任务的后续事件 | 新任务、定时任务、无关的 webhook |

### 3.2 短 run 带来的设计约束

把 Agent 拆成无数短 run 之后，有几条约束随之而来，后面每一章都会回到它们：

- **状态必须外置**。run 之间唯一能留下来的是外部存储：inbox 表、定时器表、记忆存储和 session 记录。worker 本身应当可以随时被替换。

- **每次 run 都可能重来**。worker 可能在 run 中途崩溃，新 worker 会重新取同一个事件，所以 run 里的副作用要能承受重放。

- **休眠不花钱**。原文配图明确标注休眠期不消耗 token。Managed Agents 的运行时计费也只统计至少有一个线程在运行的时间（每小时 0.08 美元，按 active\_seconds 计）。

## 4 Event inbox：把所有触发收敛进一张表

大多数 Agent 只在用户发消息时运行。常驻 Agent 不同，webhook、定时任务、后台作业都可能触发它。最直接的做法是让每个事件源直接调用 Agent，文章指出这样会出两类问题：两个事件同时到达会启动互相竞争的 run；进程崩溃时事件可能整个丢失。

解决办法是加一层收件箱：事件源不再调用 Agent，而是把事件写进 inbox，由 worker 取走处理。

![图 4：所有触发先落表，再由唯一的 worker 取走](https://img.riba2534.cn/images/2026/12/always-on-agents-fig-04.jpg)

*图 4：所有触发先落表，再由唯一的 worker 取走*

### 4.1 最小实现：一张表、一个端点、一个后台服务

文章给出的最简版本只有三个组件：

- **持久化的事件列表**，通常是一张数据库表。推荐关系型数据库，每个事件追加一行，记录状态，并按事件源给出的唯一 ID 去重。

- **Handler**，通常是一个 HTTP 端点，负责把事件写进表里。

- **Worker**，通常是一个后台服务，负责从表里读事件。

文章建议先给每个用户建一个 inbox，需要更多并行时再拆分。新事件到达时，handler 写入事件并唤醒 worker；worker 读出所有待处理事件、启动 run，把事件交给 Agent loop，等 run 结束后把对应事件标记为已完成。

### 4.2 四条实践与背后的理由

| 实践 | 原文要求 | 不这样做会怎样 | 实现提示（分析） |
| --- | --- | --- | --- |
| **Handler 快速确认** | 只做轻量检查就返回；提示注入检查等深度验证放进 run 里 | webhook 提供方把慢响应当作失败，触发重发或停用端点 | 写入成功即返回 200；去重靠唯一约束而不是先查后写 |
| **Inbox 是唯一事实来源** | worker 被唤醒后先从 inbox 拉最新事件 | 以内存里的通知为准时，worker 崩溃就丢事件 | 唤醒信号只是提示，可以丢；表才是依据 |
| **一个 inbox 只有一个活跃 worker** | 防止两个 run 重复工作或相互覆盖；run 中到达的新事件可以推到下一轮、并入当前 run，或中断后重启 | 同一用户的两个 run 同时改记忆、同时回消息 | 用数据库行锁、advisory lock 或带过期时间的租约保证 |
| **批量处理** | 把待处理事件合并成一次 run，例如用户连发几条消息只回复一次 | 每条消息各回一次，既吵又贵 | worker 取出全部 pending 事件作为一个批次 |

### 4.3 一个事件的一生

把上面四条实践放进同一张图，就是事件在 inbox 里的生命周期。原文明确写到的是去重、待处理（pending）与完成（done）、崩溃后由新 worker 重试，以及 run 进行中到达新事件的三种处理；「认领」「失败」两个状态和对应的转移是实现上常见的补充，原文没有直接写，图中用虚线标出。

![图 5：事件的一生：落表、认领、处理、完成；崩溃就回到待处理](https://img.riba2534.cn/images/2026/12/always-on-agents-fig-05.jpg)

*图 5：事件的一生：落表、认领、处理、完成；崩溃就回到待处理*

> [!IMPORTANT]
>
> **分析**：这套设计就是消息系统里成熟的「收件箱表 + 单消费者」模式。它提供的是至少一次（at-least-once）语义：事件不会丢，但 worker 崩溃后同一事件可能被处理两次。所以 run 内部的外部副作用（发消息、合并 PR、写工单）仍然需要幂等保护，比如发送前按稳定 ID 检查是否已发。文章没有展开这一点，后面 outbox 一章的官方教程正好给出了做法。

### 4.4 在 Managed Agents 上接 inbox

托管方案没有内置 inbox，但提供了可以直接对接的接口：

- **向已有 session 追加事件**。`POST /v1/sessions/{id}/events` 发一条 `user.message`，空闲的 session 会被唤醒；session 正在运行时，新事件会排队，`processed_at` 为空表示还没被处理。这对应原文「推到下一轮」的处理方式。

- **运行中注入上下文**。部分模型支持 `system.message`，可以在 run 进行中补充信息，接近「并入当前 run」。

- **Webhook 只能当唤醒信号**。Managed Agents 的 webhook 对每个事件最多投递 3 次（5–120 秒带抖动的指数退避），不保证顺序，最后一次失败后直接丢弃且没有任何提示。文档原话是 webhook「aren't a durable log」。需要完整状态时要用事件流（SSE）或列表接口对账。

| 维度 | SSE 事件流 | Webhook |
| --- | --- | --- |
| 内容 | 完整事件，含 `agent.*`、`session.status_*` 等 | 只有 `type` 和资源 `id`，详情要再 GET |
| 可靠性 | 只推打开之后的事件；断线后开新流并列出历史事件，按 ID 去重补齐 | 最多 3 次，可能重复，不保序，失败即丢 |
| 适合 | 需要跟踪每一步的消费者 | 唤醒你的 worker 或 dispatcher |

## 5 Timers：让 Agent 自己醒来

inbox 解决「外部有事时怎么叫醒 Agent」，timers 解决「外部没事时 Agent 怎么自己醒来」。两者合在一起，常驻 Agent 才是主动的。

文章把定时器分成两类：

- **Follow-up**：Agent 给自己设的截止时间，例如过一会儿检查对方有没有回复。触发后就结束。

- **Schedule**：已知节奏的周期任务，例如每日简报。两类定时器可以共用相似的表结构，但 schedule 还要记录重复规则。

![图 6：timer 不直接启动 run：scheduler 把到期的 timer 变成 inbox 事件](https://img.riba2534.cn/images/2026/12/always-on-agents-fig-06.jpg)

*图 6：timer 不直接启动 run：scheduler 把到期的 timer 变成 inbox 事件*

### 5.1 为什么不直接放进 inbox

定时器放在单独的持久存储里，通常是另一张数据库表，和 inbox 分开。文章的理由是：inbox 只应当存放可以立即处理的事件。如果把未来的事件也放进 inbox，worker 每次都要跳过它们，「pending」的含义也变得模糊。

定时器本身不会启动 run。一个 scheduler（通常是后台服务）按固定间隔轮询定时器表，每一轮做三件事：

1. 扫描定时器表，找出已经到期的定时器。

1. 按类别更新：follow-up 标记为完成；schedule 把到期时间改成下一次。

1. 往 inbox 写一个事件，并唤醒 worker。

这样定时触发也走 inbox，享有同样的去重、单 worker 和崩溃重试保证。scheduler 可以自己写，也可以用 durable execution engine（持久化执行引擎，能在进程重启后继续未完成的定时与工作流）。

### 5.2 托管的 schedule：scheduled deployments 的语义

Managed Agents 用 scheduled deployment 实现 schedule 类定时器。它的行为有几处需要特别注意：

| 方面 | 行为 | 对设计的影响 |
| --- | --- | --- |
| 触发入口 | 到点直接创建 session，并发送部署里配置的初始事件（`user.message` 或 `user.define_outcome`），**不经过 inbox** | 与自建 inbox 形成两个入口 |
| 规则 | POSIX cron + IANA 时区，最细到分钟 | — |
| 时间精度 | 实际执行带抖动：两次运行间隔的 15%，最少 5 秒、最多 9 分钟 | 不要依赖精确到分钟的时刻 |
| 夏令时 | 按墙钟字面匹配：春季跳过的时刻不触发，秋季重复的时刻触发两次 | 避开本地 1–3 点或改用 UTC |
| 暂停与恢复 | 暂停后已在运行的 session 继续；恢复从下一次开始，错过的不补跑 | 需要补跑时自己判断 |
| 失败 | 每次触发记一条 deployment run；创建 session 被限流时直接记失败、等下一次；环境或 vault 被归档等不可恢复错误会自动暂停部署 | 订阅 deployment run 的 webhook 做告警 |
| 预算 | budget 复制到每次 run 的 session 上，是单次上限而不是累计上限 | 按单次正常成本的倍数设置 |
| 版本 | 部署固定运行 agent 的某个版本，agent 更新后要重新更新部署 | 发布流程里加这一步 |
| 规模 | 每个组织最多 1,000 个 scheduled deployment | 不适合「每用户一个部署」的大规模产品 |

> [!WARNING]
>
> **注意**：原文说托管方案的 schedule「直接启动 session，不经过 inbox」。如果你同时自建了 inbox 处理用户消息和 follow-up，同一个用户就有两个启动 run 的入口，inbox 「同时只有一个 worker」的保证对定时 session 不再成立。两个 run 可能同时读写同一个可写的 memory store。可选的做法是：定时部署只往你的 inbox 写一个事件（让 Agent 调用一个自定义工具），或者在自建层加按用户的锁。这一条是本报告的推断，原文没有讨论。

### 5.3 Follow-up 在托管方案里怎么做

文章说 follow-up 定时器仍需自建。结合 Managed Agents 文档，一种自然的做法是：给 Agent 一个自定义的 `set_timer` 工具，Agent 调用时由你的系统写入定时器表并立即回传确认，本次 run 正常结束；到期后由你的 scheduler 向同一个 session 发一条 `user.message` 把它唤醒。session 空闲期间不计运行时长。需要注意的是，沙箱状态从创建起只保留 30 天，等待更久的 follow-up 要把必要状态写进记忆，而不是指望沙箱里的文件还在（推断，依据见附录 Managed Agents 运行时资料）。

## 6 Memory：在断续的 run 之间保持连贯

常驻 Agent 由许多互不相连的 run 组成，靠记忆维持连贯。和 inbox、定时器一样，记忆也要有自己的存储。Claude Code 的 auto memory 和 Messages API 的 memory tool 都把记忆实现为一个文件目录；对常驻 Agent，这个目录应该映射到持久存储（通常是数据库或对象存储），让记忆比 worker 活得更久。

文章给了一条经验法则：**记忆只存 Agent 以后查不到的东西**。如果信息已经在别的系统里（例如 issue tracker），只存一个指针。

![图 7：记忆是一组文件：索引每次加载，细节按需读，别处有的只存指针](https://img.riba2534.cn/images/2026/12/always-on-agents-fig-07.jpg)

*图 7：记忆是一组文件：索引每次加载，细节按需读，别处有的只存指针*

### 6.1 四类记忆与加载策略

| 类型 | 存什么 | 何时加载 | 官方实现中的对应 |
| --- | --- | --- | --- |
| **用户指令** | 用户对 Agent 行为的要求。用户不会一直在场，所以指令必须跨 run 生效 | 单独一个文件，每次 run 开始时加载 | Claude Code 的 CLAUDE.md；托管教程里只读的 preferences store |
| **用户笔记** | 学到的用户信息：角色、偏好、纠正 | 先用一个文件，变多后拆成小文件，只加载索引，细节按需读取 | Claude Code auto memory 的 user、feedback 类型与 MEMORY.md 索引 |
| **已发消息** | 已经告诉过用户的内容，避免重复 | 单独文件每次加载，或由 worker 载入最近几条消息 | 未找到直接对应的官方实现（托管教程的 ledger 最接近） |
| **任务进度** | 每个进行中的任务一个进度文件：做完了什么、还剩什么 | 只加载索引，细节按需读取 | memory tool 文档的多 session 进度日志模式；auto memory 的 project 类型 |

「只存查不到的」这条法则有实验支撑。Anthropic 的 agent memory 研究文里，让模型玩宝可梦游戏：Sonnet 3.7 把战斗、道具、NPC 都各记一个文件，最终写了 225 个文件夹下的 413 个记忆文件，只拿到 1 枚徽章；Fable 5 只写了两个文件夹里的 9 个文件加一个 `global.md`，拿到 4 枚徽章。差别在于后者只记屏幕上读不到的东西：策略、计划和教训。

「每个任务一个文件」也有实验佐证。同一篇研究文里，多个 Agent 同时写一个共享页面时，57 条合同事实只留下 41 条（72%）；改成每份合同一页、每页只有一个写者后，57 条全部保留。

> [!IMPORTANT]
>
> **分析**：文章把「用户指令」也算作记忆，而研究文和 Claude Code 都把人写的指令（CLAUDE.md）和 Agent 自己写的记忆分开。区分的意义在于写权限：指令应当只由用户改，Agent 不该在一次 run 里改写自己的指令。实现时建议把指令放进只读存储，托管教程正是这么做的。

### 6.2 上下文窗口里的固定开销

Agent 每次开始工作前都要加载系统提示、工具定义和记忆文件。这部分「开销」每次 run 都有，所以文章建议保持精简，并用 prompt caching（提示缓存）降低成本。新 session 只有这部分开销加触发事件；已有 session 还会带回之前 run 的消息和工具调用。session 太长时可以压缩旧消息，也可以新开 session。两种做法都会丢细节，所以需要长期保留的东西要在 run 过程中随时写进记忆。

![图 8：固定开销每次都要付，缓存 TTL 决定它贵不贵](https://img.riba2534.cn/images/2026/12/always-on-agents-fig-08.jpg)

*图 8：固定开销每次都要付，缓存 TTL 决定它贵不贵*

缓存的账要按 run 的间隔来算（价格倍数以 Prompt caching 文档为准）：

| 两次 run 的间隔 | 缓存情况 | 建议 |
| --- | --- | --- |
| 5 分钟以内 | 默认 5 分钟 TTL 命中，每次命中免费续期；读取按基础输入价 0.1 倍（Opus 5.5 / Sonnet 5.5 为 0.05 倍） | 默认设置即可 |
| 5 分钟到 1 小时 | 5 分钟缓存已失效；1 小时 TTL 写入一次 2 倍，之后按读取价 | 固定前缀改用 1 小时 TTL |
| 超过 1 小时 | 两档都已过期，每次 run 第一次调用按 1.25 倍重写缓存 | 只要一次 run 内有两次以上模型调用，缓存仍然划算 |

另外两点容易忽略：缓存按 tools → system → messages 的前缀顺序生效，改动工具定义会让所有层失效，run 之间增减工具代价很大；前缀短于最小可缓存长度（Opus 5.5、Sonnet 5.5 为 512 token，较早模型 1,024–4,096 token）时不会缓存，也不报错。

压缩方面，Messages API 有按需压缩和按阈值自动压缩两种 compaction；两者都会丢掉图片、文档和压缩点之前的 thinking，系统提示上的缓存断点在压缩后仍然有效。Managed Agents 默认始终开启压缩，每次触发会发出 `agent.thread_context_compacted` 事件。

### 6.3 托管的记忆：memory store 与 dreams

Managed Agents 的 memory store 是工作区级的文本文档集合，挂载到 session 沙箱的 `/mnt/memory/` 下，Agent 用普通文件工具读写，系统提示里会自动加上每个挂载的说明。关键约束如下：

- 单条记忆最大 100 KB（约 2.5 万 token），每个 store 最多 1 万条，每个 session 最多挂 8 个 store；文档建议多个小而聚焦的文件。

- 每次修改都生成不可变的版本，可以审计和按时间点恢复。

- 只能在创建 session 时挂载，运行中不能增减。

- 默认可读写，也可设为只读，由文件系统层强制。文档提醒：Agent 处理不可信输入时，提示注入可能把恶意内容写进可写的 store，之后的 session 会把它当作可信记忆。参考资料、共享知识应挂成只读。

Dreams（研究预览）对应文章说的 dreaming：输入一个 memory store 和 1–100 个历史 session，输出一个新的 store，合并重复、用最新值替换过时或矛盾的条目、提炼新的规律。原 store 不会被修改，审阅满意后再挂到后续 session 上。dream 是异步任务，耗时从几分钟到几小时，按所选模型的标准 token 价计费。

> [!IMPORTANT]
>
> **分析**：「已发消息」是四类记忆里唯一找不到官方参考实现的一类，但对常驻 Agent 最影响体验：同一件事反复提醒，用户很快就会忽略 Agent。如果每次定时任务都开新 session，这类记忆是防重复的唯一手段。托管教程的做法是维护一份 ledger，记录日期、来源、稳定 ID 和状态，发送前对照。

## 7 Permissions：无人值守时谁来把关

文章明确说权限是常驻 Agent 风险最高的环节。一次 run 持有用户的访问权限，而且按设计就是无人值守的。每一次工具调用，Agent 都要决定：自己执行、拦截，还是等待批准。所需组件和其他 Agent 相同，只是更依赖自动化判断。

![图 9：每次工具调用三选一：执行、拦截，或停下来等人](https://img.riba2534.cn/images/2026/12/always-on-agents-fig-09.jpg)

*图 9：每次工具调用三选一：执行、拦截，或停下来等人*

### 7.1 Auto mode：分类器能做什么、不能做什么

文章建议沿用 Claude Code 的 auto mode：用分类器审查高风险操作，拦截判定为危险的操作，让 Claude 另找更安全的做法；最重要的决定仍然要用户审核。Claude Code 的 auto mode 研究文（2026-03）给出了这套机制的细节：

- **分类器只看用户消息和工具调用**，Claude 自己的文字和工具输出都被剥掉，避免被工具结果里的内容说服。

- **两阶段判定**：第一阶段快速过滤，倾向于拦截；只有被标记的动作进入第二阶段做推理判断。

- **拦截后继续**：拒绝作为工具结果回给 Claude，附带「找更安全的路，不要绕过拦截」的指令；连续 3 次或累计 20 次拒绝后，停下来交给人。

- **公开数据**：全流水线在 1 万条真实流量上误报率 0.4%；在 52 个真实的越权动作上漏报率 17%，研究文称这是「诚实的数字」。对照数据是：手动模式下用户会批准 93% 的确认提示。

Managed Agents 的 permission policies 提供同类能力，有三种策略：`always_allow`、`always_ask` 和 `auto`。默认 Agent 内置工具集是 always\_allow，MCP 工具集是 always\_ask；auto 需要显式开启。auto 下每次调用有三种结果：判定安全就执行；判定高风险就拒绝（客户端不能推翻）；无法判定就暂停等批准。auto 只把 `user.message` 里的内容当作用户意图，不从工具结果、网页或 MCP 返回中读取意图。

> [!WARNING]
>
> **注意**：Managed Agents 文档原话是「auto is not a human checkpoint」：判定安全的调用会在任何人看到之前执行，后果可能不可逆。另一个陷阱是：如果把 webhook 内容、第三方邮件原文包装成 `user.message` 送进 session，这些外部内容会被当作用户意图，可能让本该拒绝的调用被放行。外部事件应作为数据传入，敏感工具设为 always\_ask。

哪些动作必须由人审？Anthropic 的企业安全指南（第 3 章）给了两条标准：动作不可逆，且一次出错的代价高于逐条人审的成本，两条同时满足就必须人审。典型例子是生产数据库迁移、IAM 策略修改与凭证轮换、基础设施定义修改。这类动作应当用固定规则（always\_ask、hook）锁住，而不是交给概率性的分类器。

### 7.2 Deferred tool call：等人而不阻塞

普通 Agent 要确认时，用户就在屏幕前；常驻 Agent 的用户可能几小时后才看到。文章的做法是延迟工具调用：调用被延迟时 run 结束，session 停在这次调用中途保存；请求展示给用户（例如用 MCP Apps 做的交互卡片）；用户的答复作为新事件回到 inbox，启动新 run 恢复保存的 session。等待期间 worker 可以处理其他事件，Agent 不会被卡住。

| 方面 | Claude Code：hook 返回 defer | Managed Agents：always\_ask / auto 的 ask |
| --- | --- | --- |
| 触发 | PreToolUse hook 返回 `permissionDecision: "defer"` | 策略为 always\_ask，或 auto 无法判定 |
| 挂起状态 | 本轮结束，结果带 `stop_reason: "tool_deferred"` 和 `deferred_tool_use`；挂起的调用留在 transcript | session 进入 idle，`stop_reason.type` 为 `requires_action`，无限期等待 |
| 恢复 | `claude -p --resume <session-id>`，同一调用再次触发 hook，hook 返回 allow 或 deny | 发送 `user.tool_confirmation`（allow / deny，可带 deny\_message） |
| 限制 | 只在 `-p` 非交互模式、且本轮只有一个工具调用时生效；session 默认保留 30 天 | 沙箱状态从创建起保留 30 天 |

MCP Apps 是 MCP 的扩展：工具描述里可以指向一个 `ui://` 资源，宿主把这段 HTML 放进沙箱 iframe 渲染，界面和宿主之间通过 postMessage 上的 JSON-RPC 通信。它适合做审批卡片的界面，但协议本身没有定义审批语义，「把答复写回 inbox」这一步仍要自己接。

### 7.3 凭证：Agent 用得到，但拿不到

常驻 Agent 往往需要用户的密码或访问令牌才有用。文章推荐的模式是在 Agent 运行环境之外放一个代理：Agent 发出不带凭证的请求，代理注入真实凭证后再转发。

![图 10：凭证留在边界外：Agent 发不带凭证的请求，代理在出站时注入](https://img.riba2534.cn/images/2026/12/always-on-agents-fig-10.jpg)

*图 10：凭证留在边界外：Agent 发不带凭证的请求，代理在出站时注入*

这个模式在官方资料里有三种落地形态：

- **Agent SDK 的安全部署指南**：代理放在 Agent 安全边界外，负责注入凭证、维护白名单、记录审计日志；推荐组件包括 Envoy 的 credential\_injector、mitmproxy、Squid、LiteLLM；网络隔离可以用无网络的容器加代理的 Unix socket，或只通过 vsock 连接代理的虚拟机。

- **Managed Agents 的 vault**：每个终端用户一个 vault，创建 session 时引用。支持 `mcp_oauth`（可自动刷新）、`static_bearer`、`environment_variable` 三类凭证；环境变量类在沙箱里只是占位符，请求出站时才替换成真实值，并可用 `allowed_hosts` 限定目标主机、用 `injection_location` 限定只替换请求头或请求体。

- **Claude Code 沙箱的凭证掩码**：命令只看到每会话一个的占位值，沙箱代理在请求发往指定主机时换成真值。

> [!WARNING]
>
> **注意**：出站替换有两个已知局限。一是需要在本地用密钥计算签名的客户端（如 AWS SigV4）会失败，因为本地拿到的是占位符。二是用密钥换来的新令牌（例如 OAuth client-credentials 授权）会明文回到沙箱。这类交换流程应在边界外完成，把结果令牌存进 vault。另外，白名单内的域名仍可能被用来外泄数据。

> [!IMPORTANT]
>
> **分析**：原文说「run 持有用户的访问权限」。Anthropic 另一篇关于 Agent 身份与访问模型的文章则主张：自治 Agent 不应借用用户凭证，而应有自己的身份（Slack app、GitHub App、服务账号），权限按频道分隔，能一键吊销，因为请求者离线后 Agent 还在响应事件。两种模型对常驻 Agent 都成立，但后者更适合多人共用、长期运行的场景。设计时值得先决定：这个 Agent 是「用户的分身」，还是「一个有自己账号的同事」。

## 8 Outbox：结果怎么克制地送到用户手里

大多数 Agent 的回复是流式展示的，用户可以看着 Claude 推理、调用工具、写出答案。常驻 Agent 不一样，它的大部分工作在后台完成，用户拿到的是结果和少量细节，而不是一步步的过程。

文章说一次 run 有三种结束方式：Agent 往 outbox 发一条消息；Agent 判断这次不需要发任何东西；Agent 用 deferred tool call 请求许可或补充信息。

![图 11：每次 run 以三种方式之一结束，正式 outbox 只为节奏与重投而建](https://img.riba2534.cn/images/2026/12/always-on-agents-fig-11.jpg)

*图 11：每次 run 以三种方式之一结束，正式 outbox 只为节奏与重投而建*

### 8.1 什么时候需要正式的 outbox

文章的判断是：大多数常驻 Agent 用一个直接投递的「send」工具就够了。只有两种情况需要正式的 outbox：想控制 Agent 发消息的节奏，或者想让 Agent 能从投递错误中恢复。

正式的 outbox 和 inbox 对称：一张出站消息表，加一个 dispatcher（后台服务，对应 worker）。dispatcher 读取待发消息，决定投递什么，然后发给用户。deferred tool call 产生的请求可以走 outbox，也可以直接在你自己的界面里展示。

| 维度 | 直接发送的 send 工具 | 正式 outbox + dispatcher |
| --- | --- | --- |
| 适合 | 消息少、失败可接受、单一渠道 | 需要合并、限频、免打扰时段，或投递失败要重试 |
| 失败处理 | 在 run 里重试或报告失败 | dispatcher 独立重试，不占用 Agent 的 run |
| 节奏控制 | 只能靠提示词约束 Agent | 由确定性代码执行：合并几条为一条、延后到合适时间 |
| 实现成本 | 一个工具 | 一张表 + 一个后台服务 |

### 8.2 发多少才合适

除了投递，文章强调要调好 Agent 发消息的数量：发太多会显得吵，发太少会漏掉用户需要知道的事。建议用 evals 找平衡点；实践中，Agent 最好「先保持安静，再随着时间逐步赢得用户更多注意力」。

官方的 scheduled agent 教程（每日简报示例，2026-10）把这条原则落到了几处具体做法上：

- **决策原则写进提示词**：「拿不准就不写。大多数日子只有几条，有时一条也没有。」

- **发送前回源核实**：每一条在发出前回到来源再确认一遍。

- **幂等发送**：发送前先查频道里是否已有当天标题的消息；只有 Slack 返回成功和消息时间戳才算发出，之后才更新 ledger 和读取位置；运行记录分为「发送中、已发送、可能已发送」三种状态。

- **读失败不等于没事**：某个来源读取失败时保留它的读取位置，并在简报末尾注明这次没读到，不能当成「今天没有新事」。

> [!IMPORTANT]
>
> **分析**：Anthropic 的 eval 设计文章没有讨论主动性或发送量，但它的方法可以迁移过来：把「发不发、发哪几条」做成带标签的样例（标明该提醒还是该沉默），用程序判定提醒的准确率和召回率，再用 LLM 评审逐条核对内容；数据里要特意放进「平静的日子」和「数据源读取失败的日子」，防止模型只学会少发。Claude Duet 的发布文也承认，何时发消息的判断「仍在调」。

在 Managed Agents 上，send 工具通常实现为自定义工具（custom tool）：Agent 发出 `agent.custom_tool_use` 事件，你的系统执行发送，再回传 `user.custom_tool_result`。服务端对同一调用的重复回传会接受但不生效，这只保护 session 一侧，外部已经执行的副作用仍要自己做幂等。

## 9 五个原语如何咬合：一次完整 run 的端到端

文章最后把五个原语串成一个循环：每次 run 都从 inbox 里的一个事件开始，可能是用户消息、webhook 或定时器。worker 取走事件、启动 run，在新的或已有的 session 里唤醒 Agent。Agent 读记忆建立基线，在权限范围内行动，把学到的东西写回记忆。run 结束后，Agent 往 outbox 写一行，dispatcher 把消息送到用户手里。run 可以设置一个定时器让自己稍后再醒来；用户回复消息时，答复也作为事件回到 inbox。「每次 run 都很短，但循环无限进行，这就是 Agent 让人觉得一直在线的原因。」

下图用一个具体场景把这个循环走一遍：GitHub 上的 PR 收到新评论，Agent 判断需要合并，但合并需要用户批准；用户批准后，Agent 恢复 session 完成合并、汇报结果，并设下第二天早上检查 CI 的 follow-up。

![图 12：一次完整的唤醒：从 webhook 到审批、恢复、送达与下一次唤醒](https://img.riba2534.cn/images/2026/12/always-on-agents-fig-12.jpg)

*图 12：一次完整的唤醒：从 webhook 到审批、恢复、送达与下一次唤醒*

这条链路上每一处都可能出故障，五个原语分别兜住其中一部分：

| 环节 | 可能的故障 | 由谁保证 |
| --- | --- | --- |
| webhook 到达 | 重复投递；响应慢被判失败 | inbox 按来源 ID 去重；handler 写入即返回 |
| worker 启动 run | 两个 run 并发；worker 中途崩溃 | 每个 inbox 单 worker；inbox 为事实来源，新 worker 重取事件 |
| Agent 建立上下文 | 忘记之前做过什么；重复提醒 | memory：指令、索引、任务进度、已发消息 |
| 执行高风险动作 | 无人值守下误操作；凭证泄露 | permissions：分类器、always\_ask、凭证代理 |
| 等待用户批准 | worker 被阻塞几个小时 | deferred tool call：run 结束、session 保存，答复作为新事件回来 |
| 送达结果 | 投递失败；消息太多太吵 | outbox + dispatcher：重试、合并、限频 |
| 下一次唤醒 | 忘了跟进 | timers：follow-up 到期由 scheduler 写回 inbox |

## 10 托管方案：Claude Managed Agents 接管了什么

文章最后一节介绍了用 Claude Managed Agents（beta）构建常驻 Agent 的方式，说它解决了记忆、可靠性和安全这几个最难的部分。

![图 13：托管方案接管了 run、记忆、权限与定时，入口和出口仍要自建](https://img.riba2534.cn/images/2026/12/always-on-agents-fig-13.jpg)

*图 13：托管方案接管了 run、记忆、权限与定时，入口和出口仍要自建*

| 原语 | 托管提供 | 仍需自建 | 对接接口 |
| --- | --- | --- | --- |
| Run / session | harness、沙箱、session 日志、故障恢复、压缩 | — | 创建 session、事件流、webhook |
| Event inbox | 运行中事件排队 | handler、事件表、去重、单 worker | `POST /v1/sessions/{id}/events` |
| Timers | schedule：scheduled deployments | follow-up 定时器与 scheduler | 自定义 `set_timer` 工具 + `user.message` |
| Memory | memory store（版本、只读）、dreams（研究预览） | 记忆结构设计 | session 的 `resources` |
| Permissions | permission policies、vault | 审批界面 | `requires_action` → `user.tool_confirmation` |
| Outbox | — | send 工具、出站表、dispatcher | `agent.custom_tool_use` → `user.custom_tool_result` |

### 10.1 可靠性从哪来：brain 与 hands 分离

文章说 Managed Agents 把「brain」和「hands」解耦：harness、沙箱和 session 日志是三个独立的部分。沙箱出故障时 harness 可以再分配一个；harness 出故障时，新的 harness 从日志里最后一个事件恢复。Anthropic 的研究文《Scaling Managed Agents》讲了这个设计的来历。

![图 14：brain 与 hands 分离：日志在外、循环无状态、沙箱可替换](https://img.riba2534.cn/images/2026/12/always-on-agents-fig-14.jpg)

*图 14：brain 与 hands 分离：日志在外、循环无状态、沙箱可替换*

- **拆分前**：session、harness 和沙箱都在同一个容器里，容器成了需要精心照料的「宠物」，容器挂了 session 就丢了；工程师也无法进入装着用户数据的容器调试。

- **拆分后**：session 是存在 harness 和沙箱之外、只追加的事件日志；harness 是无状态的循环，通过 `wake(sessionId)`、`getSession(id)`、`emitEvent(id, event)` 与日志交互；沙箱、MCP 服务器、自定义工具都被抽象成同一个 `execute(name, input) → string` 接口，需要时才用 `provision` 创建。

- **安全边界**：凭证永远不进沙箱，harness 也不接触凭证；MCP 的 OAuth 令牌存在 vault 里，由代理按 session 代为调用外部服务。

- **效果**：容器改为按需创建后，首 token 延迟 p50 下降约 60%，p95 下降超过 90%。

这个结构和文章的五个原语是同一套思路在不同层次上的体现：状态放在可重放的日志里，执行单元做成可替换、无状态的。

### 10.2 session 的状态与关键约束

Managed Agents 的 session 只有四种状态：idle、running、rescheduling（遇到瞬时错误、自动重试中）、terminated（不可恢复的错误或已归档）。任务正常完成后 session 回到 idle 而不是 terminated，进入 idle 时 `stop_reason` 说明原因：

- `end_turn`：本轮正常结束（被中断也是这个值），发一条 `user.message` 即可继续。

- `requires_action`：有工具调用在等待，阻塞的事件 ID 在 `stop_reason.event_ids` 里，需回传工具结果或确认。

- `budget_reached`：达到预算上限，提高或删除预算后自动恢复。

| 约束 | 内容 | 对常驻 Agent 的影响 |
| --- | --- | --- |
| beta 状态 | 所有接口需要 `managed-agents-2026-04-01` 头，行为可能在版本间调整 | 预留适配成本 |
| 数据保留 | 不支持 ZDR 与 HIPAA（Legacy ZDR 下的自托管除外）；session 记录保留到你删除 | 敏感数据场景需评估 |
| 沙箱状态 | 从创建起保留 30 天，期间有活动也不延长 | 长期状态放记忆，不放沙箱 |
| 速率限制 | 每个组织：创建类接口每分钟 300 次，读取类（含事件流）每分钟 1,200 次 | 大量用户同时唤醒时要排队 |
| 预算 | 按公开价格计（模型 token、web search、运行时每小时 0.08 美元）；在两次模型请求之间检查，可能超出一次请求的费用；只能在创建时设置 | 给每个 session 设上限 |
| Webhook | 最多 3 次投递、不保序、失败即丢弃 | 只能当信号，要对账 |

## 11 架构评估：设计取舍、隐含风险与选型

### 11.1 这套设计好在哪里

- **把问题归约到成熟模式**。inbox、scheduler、outbox 都是消息系统里验证过多年的结构，可靠性靠数据库和确定性代码，而不是靠模型。读者不需要发明新基础设施。

- **Agent loop 不变**。不用为常驻场景另造一个「主动型模型框架」，已有的工具、提示词和评测都能复用。

- **每个原语有清晰的不变量**。单 worker、inbox 为事实来源、定时器与 inbox 分离、记忆只存查不到的、凭证不进运行环境、先安静——每一条都可以独立测试。

- **自建与托管用同一套词汇**。文章先讲自建，再说托管接管了哪些部分，读者能清楚看到责任边界。

### 11.2 文章没有说透的地方

| 问题 | 说明 | 建议 |
| --- | --- | --- |
| 副作用幂等 | inbox 提供至少一次语义，worker 崩溃后 run 会重放，但文章没提外部副作用的幂等 | 发送、合并、写工单前按稳定 ID 检查 |
| 托管 schedule 双入口 | scheduled deployment 绕过 inbox，与自建 inbox 并存时单 worker 保证失效 | 定时只往 inbox 写事件，或按用户加锁 |
| Webhook 语义 | 托管 webhook 最多 3 次、不保序、会静默丢弃 | webhook 只唤醒，状态以 API 对账为准 |
| 「已发消息」记忆 | 四类记忆里唯一没有官方参考实现的一类 | 参考教程的 ledger 设计 |
| 缓存与 run 间隔 | 文章建议用缓存降低固定开销，但没提 run 间隔超过 TTL 时缓存失效 | 按间隔选 TTL，见第 6 章 |
| 可写记忆的注入风险 | 处理外部内容的 run 写记忆，会把注入内容带给后续所有 run | 参考资料挂只读；写入前过滤 |
| 分类器不等于人审 | auto mode 在真实越权动作上漏报 17% | 不可逆且高代价的动作固定走人审 |
| 身份模型 | 「run 持有用户权限」与官方身份文章主张的「Agent 独立身份」有张力 | 多人共用、长期运行时考虑独立身份 |
| 成本口径 | 78% 与 40% 来自不同口径 | 按自己的负载测「每完成一件事的成本」 |

### 11.3 自建、托管还是混合

下图是本报告根据原文与官方文档整理的选型路径，不是原文内容。核心判断有四个：数据能否交给托管服务、触发是否以固定节奏为主、是否需要跨 run 的对话或跟进、是否需要深度定制调度与权限。

![图 15：按四个问题选：自建、托管还是混合](https://img.riba2534.cn/images/2026/12/always-on-agents-fig-15.jpg)

*图 15：按四个问题选：自建、托管还是混合*
