---
title: "订阅"
# 套用关于页的模板（themes/diary/layouts/about/page.html）：文字头部、正文、最后修改时间，没有上下篇导航和许可声明
type: about
description: "用 RSS 阅读器订阅本站，有新文章时自动收到全文"
comment: false
hidecomments: true
---

## RSS 是什么

RSS 是网站发布更新的一种通用格式。把下面的订阅地址添加到 RSS 阅读器里，本站发布新文章后，阅读器会自动拉取全文，不用隔三差五回来查看，也不依赖任何平台的推荐。

## 订阅地址

```{linenos=false}
https://blog.riba2534.cn/index.xml
```

订阅源包含最近 20 篇文章的全文。

## 一键订阅

- [Inoreader](https://www.inoreader.com/?add_feed=https%3A%2F%2Fblog.riba2534.cn%2Findex.xml)：网页、iOS、Android
- [Feedly](https://feedly.com/i/subscription/feed%2Fhttps%3A%2F%2Fblog.riba2534.cn%2Findex.xml)：网页、iOS、Android
- <a href="feed:https://blog.riba2534.cn/index.xml">NetNewsWire</a>：macOS、iOS，免费开源。点击后由系统交给默认的阅读器打开
- <a href="folo://add?url=https%3A%2F%2Fblog.riba2534.cn%2Findex.xml">Folo</a>：需要先安装 Folo 客户端

其他阅读器：复制上面的订阅地址，在阅读器里选择「添加订阅」后粘贴即可。

## 最近文章

{{< recent-posts 10 >}}
