#!/usr/bin/env -S uv run python3
# /// script
# requires-python = ">=3.10"
# dependencies = ["playwright>=1.49"]
# ///
"""在 make check 的构建产物上做交互回归。仅访问本地，不读写线上评论。

make check && uv run --script scripts/test_frontend.py /tmp/blog-check
"""

import os
import re
import sys
import threading
import unittest
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit

from playwright.sync_api import expect, sync_playwright

site = Path(os.environ.get('CHECK_DIR', '/tmp/blog-check')).resolve()
LONG = '/blog/2020/mysql基础学习笔记/'
DIAGRAMS = '/blog/2026/claude-code-buddy电子宠物系统完全解析/'
IMAGE = '/blog/2024/对投资的一些思考/'


class Handler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


class Frontend(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if not (site / 'pagefind/pagefind.js').is_file():
            raise FileNotFoundError(f'{site} 缺少 Pagefind 索引，请先运行 make check 或指定 CHECK_DIR')
        server = ThreadingHTTPServer(('127.0.0.1', 0), partial(Handler, directory=str(site)))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        cls.addClassCleanup(server.server_close)
        cls.addClassCleanup(server.shutdown)
        cls.origin = f'http://127.0.0.1:{server.server_port}'
        pw = sync_playwright().start()
        cls.addClassCleanup(pw.stop)
        cls.browser = pw.chromium.launch(channel='chrome')
        cls.addClassCleanup(cls.browser.close)

    def open(self, path, *, mobile=False):
        page = self.browser.new_page(
            base_url=self.origin, is_mobile=mobile, has_touch=mobile,
            viewport={'width': 390, 'height': 844} if mobile else {'width': 1440, 'height': 900},
        )
        self.addCleanup(page.close)
        page.set_default_timeout(5000)
        page.context.route('**/*', lambda r: r.continue_() if r.request.url.startswith(self.origin + '/') else r.abort())
        page.goto(path)
        page.evaluate('document.fonts.ready')
        return page

    def test_archive(self):
        p = self.open('/archive/', mobile=True)
        self.assertGreater(p.locator('.archive-item-tags a').count(), 0)
        expect(p.locator('.archive-item-tags li:not(:has(a[href]))')).to_have_count(0)

    def test_back_to_top(self):
        p = self.open('/archive/', mobile=True)
        # 让一行文章链接正好落在悬浮按钮中心下方。
        p.evaluate('''() => {
          const row = document.querySelectorAll('.archive-item-hit')[15];
          scrollBy({top: row.getBoundingClientRect().top + 10 - (innerHeight - 44), behavior:'instant'});
        }''')
        btn = p.locator('#backToTop')
        expect(btn).to_have_css('opacity', '1')
        btn.click()
        p.wait_for_function('scrollY === 0')

    def test_pagination(self):
        for path in ['/page/2/', '/blog/page/2/']:
            p = self.open(path)
            for selector, attr in [('link[rel=canonical]', 'href'), ('meta[property="og:url"]', 'content')]:
                self.assertEqual(urlsplit(p.locator(selector).get_attribute(attr)).path, path)

    def test_drawer(self):
        p = self.open('/archive/', mobile=True)
        p.locator('#nav_dropdown_btn').click()
        expect(p.locator('html')).to_have_css('scrollbar-gutter', 'stable')
        p.set_viewport_size({'width': 1180, 'height': 820})
        expect(p.locator('#nav_dropdown_btn')).to_have_attribute('aria-expanded', 'false')
        for target in ['html', 'body']:
            expect(p.locator(target)).not_to_have_css('overflow-y', 'hidden')
        p.keyboard.press('/')
        expect(p.locator('.search-input')).to_be_focused()

    def test_mobile_header(self):
        p = self.open(IMAGE, mobile=True)
        self.assertFalse(p.evaluate('!!document.elementFromPoint(195, 25).closest("#navTitle")'))

    def test_mobile_cover(self):
        p = self.open(IMAGE, mobile=True)
        top = p.locator('.post-list-container').bounding_box()['y']
        self.assertGreaterEqual(p.locator('.post-head-img').bounding_box()['y'], top - 1)

    def test_card_resolution(self):
        p = self.open('/')
        image = p.locator('.post-item-image-wrapper:has(source[srcset*="800w"]) img').first
        thumb = image.evaluate("img => { img.loading = 'eager'; return img.src; }")
        self.assertIn('width=440,', thumb)
        expect(image).to_have_js_property('currentSrc', thumb)
        p.set_viewport_size({'width': 820, 'height': 1180})
        expect(image).to_have_js_property('currentSrc', thumb.replace('width=440,', 'width=800,'))

    def test_zoom_percentage(self):
        p = self.open(IMAGE, mobile=True)
        image = p.locator('.post-body img[width="100%"]').first
        image.evaluate('''async img => {
            img.src = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="686"/>');
            await img.decode(); img.click();
        }''')
        p.locator('.image-lightbox__img').click()
        expect(p.locator('.image-lightbox.is-zoomed')).to_be_visible()

    def test_reading(self):
        p = self.open(LONG)
        paragraph = p.locator('.post-body p').nth(60)
        paragraph.evaluate("el => el.scrollIntoView({block:'center', behavior:'instant'})")
        before = paragraph.bounding_box()['y']
        p.locator('#immersiveToggle').click()
        expect(p.locator('#immersiveToggle')).to_have_attribute('aria-pressed', 'true')
        p.evaluate('''async () => {
          await Promise.allSettled(document.getAnimations().map(a => a.finished));
          await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        }''')
        self.assertAlmostEqual(paragraph.bounding_box()['y'], before, delta=40)
        p.set_viewport_size({'width': 820, 'height': 1180})
        p.keyboard.press('Escape')
        self.assertEqual(p.evaluate('localStorage.getItem("immersive-reading")'), '1')

    def test_fractional_width(self):
        p = self.open(LONG)
        p.emulate_media(reduced_motion='reduce')
        # 缩放时 CSS 视口可以落在 1020 和 1021 之间，按钮、Esc、正文必须使用相同断点。
        p.evaluate('''() => {
            const f = document.createElement('iframe');
            f.style = 'width:1020.5px;height:720px;zoom:2;border:none';
            f.src = location.href;
            document.body.append(f);
        }''')
        frame = p.frame_locator('iframe').last
        button = frame.locator('#immersiveToggle')
        expect(button).to_be_visible()
        self.assertTrue(button.evaluate("b => b.ownerDocument.defaultView.matchMedia('(width:1020.5px)').matches"))
        button.evaluate('b => b.click()')
        expect(frame.locator('#streamContainer')).to_have_css('padding-right', '320px')
        button.press('Escape')
        expect(button).to_have_attribute('aria-pressed', 'false')

    def test_toc(self):
        p = self.open(LONG)
        for n in [10, 25, 4]:
            link = p.locator('#extraContainer .toc-content a').nth(n)
            link.evaluate('a => document.getElementById(decodeURIComponent(a.hash.slice(1))).scrollIntoView({behavior:"instant"})')
            expect(link).to_have_class(re.compile(r'\btoc-current\b'))
            expect(p.locator('#extraContainer .toc-current')).to_have_count(1)

    def test_copy_focus(self):
        p = self.open(LONG)
        p.keyboard.press('Tab')
        copy = p.locator('.code-copy-btn').first
        copy.focus()
        expect(copy).to_have_css('opacity', '1')

    def test_print(self):
        p = self.open(LONG)
        p.emulate_media(media='print')
        expect(p.locator('.post-body')).to_be_visible()
        for selector in ['#navBar', '#sideContainer', '#drawer', '#extraContainer', '.code-copy-btn']:
            expect(p.locator(selector).first).to_be_hidden()

    def test_404(self):
        p = self.open('/404.html')
        btn = p.locator('.btn-back-home')
        btn.hover()
        expect(btn).to_have_css('color', 'rgb(255, 255, 255)')

    def test_comment_link(self):
        p = self.open(LONG)
        scripts = p.locator('script[src*="/vendor/twikoo/"]')
        expect(scripts).to_have_count(0)
        p.evaluate('location.hash = "507f1f77bcf86cd799439011"')
        expect(scripts).to_have_count(1)
        p.evaluate('scrollTo({top: document.body.scrollHeight, behavior:"instant"})')
        p.wait_for_load_state('networkidle')
        expect(scripts).to_have_count(1)

    def test_comment_container(self):
        p = self.open(LONG)
        # 不调用评论 API，模拟脚本加载完成后异步创建的 Twikoo 根节点。
        p.route('**/vendor/twikoo/**', lambda r: r.fulfill(content_type='text/javascript', body='''
          window.twikoo = {async init({el}) {
            const root = document.createElement('div');
            root.id = 'twikoo';
            root.textContent = '评论';
            document.querySelector(el).appendChild(root);
          }};
        '''))
        p.evaluate('location.hash = "twikoo"')
        expect(p.locator('#twikoo')).to_be_in_viewport()

    def test_diagram_retry(self):
        p = self.open('/')
        pattern = '**/mermaid.esm.min.mjs*'
        p.route(pattern, lambda r: r.abort())
        p.goto(DIAGRAMS)
        diagrams = p.locator('.mermaid')
        with p.expect_event('requestfailed', predicate=lambda r: 'mermaid.esm.min.mjs' in r.url):
            diagrams.first.scroll_into_view_if_needed()
        p.unroute(pattern)
        diagrams.last.scroll_into_view_if_needed()
        for node in (diagrams.first, diagrams.last):
            expect(node.locator('svg').first).to_be_visible(timeout=10000)

    def test_manual_diagram(self):
        p = self.open('/')
        # 无 Mermaid 围栏的页面中，手写的容器同样可以加载，入口失败后联网重试。
        html = (site / 'archive/index.html').read_text().replace(
            '</main>', '<div class="mermaid">graph LR; A--&gt;B</div></main>')
        p.route('**/archive/', lambda r: r.fulfill(content_type='text/html; charset=utf-8', body=html))
        pattern = '**/js/mermaid.*.js*'
        p.route(pattern, lambda r: r.abort())
        p.goto('/archive/')
        with p.expect_event('requestfailed', predicate=lambda r: '/js/mermaid.' in r.url):
            p.locator('.mermaid').scroll_into_view_if_needed()
        p.unroute(pattern)
        p.evaluate('window.dispatchEvent(new Event("online"))')
        expect(p.locator('.mermaid svg').first).to_be_visible(timeout=10000)

    def test_search_retry(self):
        p = self.open('/')
        pattern = '**/pagefind/pagefind.js*'
        p.route(pattern, lambda r: r.abort())
        p.keyboard.press('/')
        field = p.locator('.search-input')
        field.fill('golang')
        field.press('Enter')
        expect(p.locator('.search-status')).to_contain_text('暂不可用')
        p.unroute(pattern)
        field.press('Enter')
        p.wait_for_url('**/blog/**')
        self.assertIn('golang', unquote(p.url).lower())

    def test_search_index_retry(self):
        p = self.open('/')
        pattern = '**/pagefind/pagefind-entry.json*'
        # 索引入口由 Pagefind 的 Worker 请求，需要拦截整个浏览器上下文。
        p.context.route(pattern, lambda r: r.abort())
        p.keyboard.press('/')
        field = p.locator('.search-input')
        field.fill('golang')
        expect(p.locator('.search-status')).to_contain_text('暂不可用')
        p.context.unroute(pattern)
        field.fill('AI')
        expect(p.locator('.search-results a').first).to_be_attached()

    def test_search_keyboard(self):
        p = self.open('/')
        p.keyboard.press('/')
        field = p.locator('.search-input')
        field.fill('golang')
        first = p.locator('.search-results a').first
        expect(first).to_be_attached()
        old = first.get_attribute('href')
        field.dispatch_event('keydown', {'key': 'Escape', 'isComposing': True})
        expect(field).to_be_focused()
        field.evaluate('''el => {
          el.value = 'AI'; el.dispatchEvent(new InputEvent('input', {bubbles: true}));
          el.dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowDown', bubbles: true}));
        }''')
        self.assertNotEqual(p.evaluate('document.activeElement.getAttribute("href")'), old)
        expect(first).not_to_have_attribute('href', old)
        field.press('ArrowDown')
        expect(first).to_be_focused()

    def test_search_behind_drawer(self):
        p = self.open('/archive/', mobile=True)
        p.locator('#nav_dropdown_btn').click()
        # 在同一个任务内触发，确保首次动态 import 即使有缓存也还没完成。
        p.evaluate('''() => {
          for (const key of ['/', 'Escape']) document.dispatchEvent(new KeyboardEvent('keydown', {key}));
        }''')
        expect(p.locator('#nav_dropdown_btn')).to_have_attribute('aria-expanded', 'false')
        expect(p.locator('dialog[open]')).to_have_count(0)

    def test_drawer_during_search_import(self):
        p = self.open('/archive/', mobile=True)
        held = []
        p.route('**/js/search-panel.*.js', held.append)
        with p.expect_request('**/js/search-panel.*.js'):
            p.keyboard.press('/')
        button = p.locator('#nav_dropdown_btn')
        button.click()
        p.keyboard.press('Escape')
        expect(button).to_have_attribute('aria-expanded', 'false')
        held[0].continue_()
        expect(p.locator('.search-dialog')).to_be_attached()
        expect(p.locator('.search-dialog')).to_be_hidden()

    def test_search_partial_failure(self):
        p = self.open('/')
        p.keyboard.press('/')
        field = p.locator('.search-input')
        field.fill('的')
        first = p.locator('.search-results a').first
        expect(first).to_be_visible()
        target = first.evaluate('a => a.href')
        p.context.route('**/pagefind/fragment/**', lambda r: r.abort())
        p.locator('.search-body').evaluate('b => b.scrollTop = b.scrollHeight')
        expect(p.locator('.search-status')).to_contain_text('暂不可用')
        field.press('Enter')
        p.wait_for_url(target)

    def test_search_close(self):
        p = self.open('/')
        # 保留真实索引和请求，只在详情返回给面板前暂停。不能靠 networkidle 判断 Worker 完成。
        wrapper = '''
          import { createInstance as original } from '/pagefind/pagefind.js?original';
          window.received = 0;
          const gate = new Promise(resolve => { window.resume = resolve; });
          export function createInstance(options) {
            const pf = original(options), search = pf.search;
            pf.search = async query => {
              const found = await search(query);
              for (const hit of found.results) {
                const data = hit.data;
                hit.data = async () => {
                  const value = await data();
                  window.received++;
                  await gate;
                  return value;
                };
              }
              return found;
            };
            return pf;
          }
        '''
        p.route('**/pagefind/pagefind.js', lambda r: r.fulfill(content_type='text/javascript', body=wrapper))
        requests = []
        p.context.on('request', lambda r: requests.append(r.url) if '/pagefind/fragment/' in r.url else None)
        p.keyboard.press('/')
        field = p.locator('.search-input')
        field.fill('的')
        p.wait_for_function('window.received === 10')
        p.locator('.search-close').click()
        expect(field).to_be_hidden()
        p.evaluate('''async () => {
          window.resume();
          await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        }''')
        self.assertEqual(len(requests), 10)
        hits = p.locator('.search-results li')
        self.assertEqual(hits.count(), 0)
        p.keyboard.press('/')
        expect(hits.first).to_be_visible()
        p.locator('.search-body').evaluate('b => b.scrollTop = b.scrollHeight')
        p.wait_for_function('document.querySelectorAll(".search-results li").length > 10')


if __name__ == '__main__':
    if len(sys.argv) > 1 and not sys.argv[1].startswith('-'):
        site = Path(sys.argv.pop(1)).resolve()
    unittest.main(verbosity=2)
