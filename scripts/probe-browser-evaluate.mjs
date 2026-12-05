// browser_evaluate 旧 / 新写法在真 Edge（无头）里对比：用户回放里真实出现过的表达式形态。
// 旧 = 0.36.3 的 `(async () => { return (EXPR); })()` 直接回传；新 = browser-eval-source.mjs。
import { chromium } from 'playwright-core';
import { pageEvalSource, evalResult } from '../desktop/src/main/browser-eval-source.mjs';

const html = `<ul><li><a href="/item?id=11">M4 mini 24G</a></li><li><a href="/item?id=22">3090 24G</a></li></ul>
<form><input name="q" placeholder="搜索"></form>`;
const cases = [
  ['箭头函数返回数组', `() => [...document.querySelectorAll('a[href*="/item?id="]')].map(a => a.innerText)`, (r) => r.includes('M4 mini 24G')],
  ['箭头函数块体返回字符串', `() => { const s = [...document.querySelectorAll('a')].map(a => a.href.split('id=')[1]).join('|'); return String(s); }`, (r) => r.includes('11|22')],
  ['箭头函数里 JSON.stringify', `() => JSON.stringify({ inputs: [...document.querySelectorAll('input')].map(i => i.name) })`, (r) => r.includes('q')],
  ['直接返回 NodeList', `document.querySelectorAll('a')`, (r) => r.includes('<a>') && r.includes('3090')],
  ['直接返回元素', `document.querySelector('input')`, (r) => r.includes('<input')],
  ['async 函数', `async () => document.title || 'no-title'`, (r) => r.includes('no-title')],
];

const browser = await chromium.launch({ channel: 'msedge', headless: true });
const page = await browser.newPage();
await page.setContent(html);
const tally = { old: 0, new: 0 };
for (const [label, expr, okFn] of cases) {
  const oldR = await page.evaluate((e) => new Function(`return (async () => { return (${e}); })()`)(), expr)
    .then((v) => JSON.stringify(v)).catch((e) => 'ERR ' + String(e.message).split('\n')[0]);
  const raw = await page.evaluate((src) => new Function(`return ${src}`)(), pageEvalSource(expr)).catch((e) => ({ error: e.message }));
  const nu = evalResult(raw);
  const oldOk = typeof oldR === 'string' && !oldR.startsWith('ERR') && okFn(oldR);
  const newOk = nu.ok && okFn(nu.result);
  tally.old += oldOk; tally.new += newOk;
  console.log(`${label}\n  旧 ${oldOk ? 'OK ' : 'BAD'} ${String(oldR).slice(0, 90)}\n  新 ${newOk ? 'OK ' : 'BAD'} ${String(nu.result ?? nu.error).slice(0, 90)}`);
}
await browser.close();
console.log(`SUMMARY 旧 ${tally.old}/${cases.length} → 新 ${tally.new}/${cases.length}`);
