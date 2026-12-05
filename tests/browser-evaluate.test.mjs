// 0.36.4：browser_evaluate 传 `() => {...}` 时旧实现把函数本身当返回值 →「An object could not be cloned」。
// 用户 12 个项目回放：25 次这类失败，同一会话连着重试 20 多次。真 DOM（NodeList / 元素）端到端：
// scripts/probe-browser-evaluate.mjs（真 Edge 无头）旧写法 0/6 → 新写法 6/6。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pageEvalSource, evalResult } from '../desktop/src/main/browser-eval-source.mjs';

// 在 node 里模拟「页面里执行 → 结构化克隆 → 主进程」：structuredClone 遇到函数会抛同样的 DataCloneError
const run = async (expr) => evalResult(structuredClone(await (0, eval)(pageEvalSource(expr))));

test('传函数会被调用（同步 / async / 带行尾注释），不再报 could not be cloned', async () => {
  assert.deepEqual(await run('() => 1 + 1'), { ok: true, result: '2' });
  assert.deepEqual(await run('async () => { const a = [1, 2]; return a.map((x) => x * 2); }'), { ok: true, result: '[2,4]' });
  assert.deepEqual(await run('() => ({ t: "x" }) // 取标题'), { ok: true, result: '{"t":"x"}' });
  assert.deepEqual(await run('"plain"'), { ok: true, result: '"plain"' }, '普通表达式照旧');
});

test('不可克隆 / 不可 JSON 的结果也能回来；页面里抛错如实报错', async () => {
  assert.deepEqual(await run('undefined'), { ok: true, result: 'undefined' });
  assert.deepEqual(await run('new Set([1, 2])'), { ok: true, result: '[1,2]' });
  assert.deepEqual(await run('(() => { const o = { a: 1 }; o.self = o; return o; })()'), { ok: true, result: '{"a":1,"self":"[circular]"}' });
  assert.deepEqual(await run('({ f() {} })'), { ok: true, result: '{"f":"[function f]"}' });
  assert.deepEqual(await run('() => { throw new Error("boom"); }'), { ok: false, error: 'boom' });
  const long = await run('"x".repeat(5000)');
  assert.equal(long.result.length, 2001);
});
