// markdown 渲染：marked 解析 → DOMPurify 净化 → HTML 字符串（仅 assistant 消息使用）
// 净化兜底：即使模型输出含恶意脚本/事件属性也会被剥离，渲染处用 dangerouslySetInnerHTML
import React, { useMemo, useState } from 'react';
import { marked, Marked, Renderer } from 'marked';
import DOMPurify from 'dompurify';
import { t } from '../i18n/core.mjs';
import { api } from '../lib/ui.jsx';

marked.setOptions({
  gfm: true,       // 表格 / 删除线 / 任务列表
  breaks: true     // 单个换行 → <br>（流式输出观感更接近 DeepSeek）
});

// 链接一律新窗口 + 补 rel（防 reverse tabnabbing）
DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A') {
    node.setAttribute('target', '_blank');
    node.setAttribute('rel', 'noopener noreferrer');
  }
});

const PURIFY_CFG = {
  ADD_ATTR: ['target'],
  FORBID_TAGS: ['style', 'form', 'input', 'iframe'],
  FORBID_ATTR: ['style']
};

export function renderMarkdown(text) {
  const raw = marked.parse(String(text ?? ''));
  return DOMPurify.sanitize(raw, PURIFY_CFG);
}

const escapeAttribute = (value) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function renderAssistantMarkdown(text, copyLabel) {
  const codeById = new Map();
  const parser = new Marked({
    gfm: true,
    breaks: true,
    renderer: {
      code(token) {
        const html = Renderer.prototype.code.call(this, token);
        if (!/^ {0,3}(?:`{3,}|~{3,})/.test(token.raw)) return html;
        const id = Array.from(crypto.getRandomValues(new Uint32Array(4)), (word) => word.toString(16)).join('-');
        codeById.set(id, token.text);
        const label = escapeAttribute(copyLabel);
        return `<div class="md-code-block">${html}<button type="button" class="md-code-copy" data-fc-code="${id}" aria-label="${label}" title="${label}"><svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg></button></div>`;
      }
    }
  });
  const html = DOMPurify.sanitize(parser.parse(String(text ?? '')), PURIFY_CFG);
  return { html, codeById };
}

export function AssistantMarkdown({ text }) {
  const [status, setStatus] = useState('');
  const copyLabel = t('复制代码');
  const { html, codeById } = useMemo(() => renderAssistantMarkdown(text, copyLabel), [text, copyLabel]);
  const onClick = async (event) => {
    const button = event.target.closest('button.md-code-copy[data-fc-code]');
    if (!button || !event.currentTarget.contains(button)) return;
    const code = codeById.get(button.dataset.fcCode);
    if (code === undefined) return;
    try {
      const clipboard = api();
      if (clipboard?.copyText) {
        if (await clipboard.copyText(code) !== true) throw new Error('Clipboard write failed');
      } else {
        await navigator.clipboard.writeText(code);
      }
      button.dataset.copied = 'true';
      button.title = t('已复制');
      setStatus(t('已复制'));
    } catch {
      setStatus(t('复制失败'));
    }
  };
  return <>
    <div className="md text-sm" onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />
    <span role="status" className="sr-only">{status}</span>
  </>;
}
