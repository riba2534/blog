// 代码块复制按钮。行号与语言徽章已由构建期的 render-codeblock.html hook 生成
// （所有围栏统一走 Chroma 高亮，正文中不再存在裸 <pre>），此处只负责运行时交互。

const COPY_ICON =
  '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>';
const CHECK_ICON =
  '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="20 6 9 17 4 12"></polyline></svg>';
const RESET_AFTER = 2000;

function createButton() {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'code-copy-btn';
  btn.setAttribute('aria-label', '复制代码');
  btn.title = '复制代码';
  btn.innerHTML = COPY_ICON;
  return btn;
}

function bindCopy(btn, getText) {
  btn.addEventListener('click', () => {
    const text = getText();
    if (!text || !navigator.clipboard) return;
    navigator.clipboard
      .writeText(text)
      .then(() => {
        btn.classList.add('copied');
        btn.innerHTML = CHECK_ICON;
        setTimeout(() => {
          btn.classList.remove('copied');
          btn.innerHTML = COPY_ICON;
        }, RESET_AFTER);
      })
      .catch((err) => {
        console.error('复制代码失败: ', err);
      });
  });
}

export function initCodeCopy() {
  // 剪贴板 API 只在安全上下文里可用，不可用时不放按钮
  if (!navigator.clipboard) return;
  document.querySelectorAll('.post-body .highlight').forEach((block) => {
    if (block.querySelector('.code-copy-btn')) return;
    const btn = createButton();
    block.appendChild(btn);
    bindCopy(btn, () => {
      // linenos=table 时是两列表格，最后一列才是代码
      const codeCell = block.querySelector('td:last-child code');
      if (codeCell) return codeCell.textContent;
      // 行内行号（自动换行的 is-wrap 块）：取 code 的文本，去掉每行开头的行号 .ln
      const code = block.querySelector('code');
      if (!code) return block.textContent;
      const copy = code.cloneNode(true);
      copy.querySelectorAll('.ln').forEach((ln) => ln.remove());
      return copy.textContent;
    });
  });
}
