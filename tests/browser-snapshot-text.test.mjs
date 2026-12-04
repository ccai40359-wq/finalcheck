// browser_snapshot 带出 div / span 里的裸文字（0.36.0）。
//
// 起因：0.35.9 打包版真任务验收 T2——页面点按钮后在 <div> 里显示「暗号 LIME-4417」，
// 快照只列出 h1 和按钮，模型只能看截图认字，答成了「LINE-4417」。
// 快照以前只给 p / li / td / 标题等标签带文字；div / span 是网页里最常见的文字容器。
// 这里把注入页面的 createPageState 原样取出，在真 Edge（无头）里对固定页面跑快照。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

const repoRoot = path.resolve(import.meta.dirname, '..');
const source = readFileSync(path.join(repoRoot, 'desktop/src/main/browser-use.mjs'), 'utf8').replace(/\r\n/g, '\n');
const start = source.indexOf('function createPageState(salt)');
const end = source.indexOf('\nconst pageStateSource');
const pageState = source.slice(start, end).trim();

let browser = null;
try {
  browser = await chromium.launch({ channel: 'msedge', headless: true });
} catch { /* 没有 Edge 的环境跳过（Windows CI 自带） */ }
const skip = browser ? false : '本机没有可用的 Edge';
test.after(async () => { await browser?.close(); });

async function snap(html, options = {}) {
  const page = await browser.newPage();
  try {
    await page.setContent(html);
    if (options.click) await page.click(options.click);
    return await page.evaluate(([src, opts]) => {
      const state = (0, eval)(`(${src})`)('test');
      return state.snapshot({ maxNodes: 220, includeText: true, query: '', ...opts });
    }, [pageState, options.snapshot || {}]);
  } finally { await page.close(); }
}

const T2_PAGE = `<!doctype html><meta charset="utf-8"><title>测试页</title><body><h1>测试页</h1>
<button id="b" onclick="document.getElementById('r').textContent='暗号 LIME-4417'">点我</button><div id="r">（还没点）</div></body>`;

test('点击后出现在 <div> 里的文字进快照（打包版 T2 的原场景）', { skip }, async () => {
  const before = await snap(T2_PAGE);
  assert.match(before.tree, /- text "（还没点）"/);
  const after = await snap(T2_PAGE, { click: '#b' });
  assert.match(after.tree, /- text "暗号 LIME-4417"/);
});

test('行内标签整段带出，不拆碎也不重复；只是套壳的容器不单独出行', { skip }, async () => {
  const { tree } = await snap(`<body><div><div class="card"><span>价格</span> <b>¥199</b> 起</div></div>
    <p>段落里的 <span>文字</span></p><button>保存 <span>草稿</span></button></body>`);
  assert.match(tree, /- text "价格 ¥199 起"/);
  assert.equal(tree.match(/¥199/g).length, 1, tree);
  assert.equal(tree.match(/段落里的 文字/g).length, 1, 'p 已经带出整段，里面的 span 不能再出一行');
  assert.equal(tree.match(/草稿/g).length, 1, '按钮名已含文字，按钮里的 span 不能再出一行');
  assert.doesNotMatch(tree, /- text ""/);
});

test('看不见的文字不进；文字行有单独限额，不挤掉控件', { skip }, async () => {
  const many = Array.from({ length: 60 }, (_, i) => `<div>说明文字 ${i}</div>`).join('');
  const { tree, textOmitted, textNote } = await snap(`<body><div style="display:none">隐藏的字</div>${many}<button>最后的按钮</button></body>`,
    { snapshot: { maxNodes: 30 } });
  assert.doesNotMatch(tree, /隐藏的字/);
  assert.match(tree, /button "最后的按钮"/, '控件仍在快照里');
  assert.ok(textOmitted > 0 && /query/.test(textNote), `textOmitted=${textOmitted}`);
});

test('query 能按关键字找到 div 里的文字', { skip }, async () => {
  const { tree } = await snap('<body><div>订单号 A-1</div><div>订单号 B-2</div><div>别的</div></body>', { snapshot: { query: 'b-2' } });
  assert.match(tree, /订单号 B-2/);
  assert.doesNotMatch(tree, /A-1|别的/);
});
