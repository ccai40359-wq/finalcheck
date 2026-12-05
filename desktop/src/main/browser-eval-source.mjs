// browser_evaluate 在页面里实际执行的源码（内置浏览器 executeJavaScript、真 Edge page.evaluate 共用）。
// 0.36.4：用户 12 个项目回放里，模型常按 Playwright 习惯传 `() => {...}`——旧实现把函数本身当返回值，
// 结构化克隆失败「An object could not be cloned」，同一会话连着重试 20 多次。现在：
//   ① 表达式的值是函数就调用它（再 await）；
//   ② 结果在页面里先转成 JSON 文本（DOM 节点 → 标签摘要，NodeList / Set / Map → 数组，循环引用 → [circular]），
//      主进程只收字符串，不会再撞克隆限制。

const SAFE_SERIALIZE = `
const __fcDescribe = (n) => {
  if (n.nodeType === 3) return '#text ' + String(n.textContent || '').trim().slice(0, 80);
  if (n.nodeType !== 1) return '[' + (n.nodeName || 'node') + ']';
  const id = n.id ? '#' + n.id : '';
  const cls = typeof n.className === 'string' && n.className.trim() ? '.' + n.className.trim().split(/\\s+/).slice(0, 3).join('.') : '';
  const text = String(n.innerText ?? n.textContent ?? '').replace(/\\s+/g, ' ').trim().slice(0, 80);
  return '<' + n.tagName.toLowerCase() + id + cls + '>' + (text ? ' ' + text : '');
};
const __fcSeen = new WeakSet();
const __fcJson = (v) => {
  if (v === undefined) return 'undefined';
  try {
    return JSON.stringify(v, (k, x) => {
      if (typeof x === 'function') return '[function ' + (x.name || 'anonymous') + ']';
      if (typeof x === 'bigint') return String(x);
      if (x === undefined) return null;
      if (x && typeof x === 'object') {
        if (typeof Node !== 'undefined' && x instanceof Node) return __fcDescribe(x);
        if (typeof Window !== 'undefined' && x instanceof Window) return '[window]';
        if ((typeof NodeList !== 'undefined' && x instanceof NodeList) || (typeof HTMLCollection !== 'undefined' && x instanceof HTMLCollection)) return Array.from(x);
        if (x instanceof Set) return Array.from(x);
        if (x instanceof Map) return Object.fromEntries(x);
        if (x instanceof Error) return x.name + ': ' + x.message;
        if (__fcSeen.has(x)) return '[circular]';
        __fcSeen.add(x);
      }
      return x;
    });
  } catch (e) { return String(v); }
};`;

/**
 * 包一层：执行表达式 → 是函数就调用 → await → 页面内序列化。返回值恒为 {json} 或 {error}（都可克隆）。
 * @param {string} expression 模型给的表达式（或 `() => {...}` 函数）
 */
export function pageEvalSource(expression) {
  return `(async () => {${SAFE_SERIALIZE}
  try {
    let __v = (${String(expression)}
    );
    if (typeof __v === 'function') __v = __v();
    __v = await __v;
    return { json: __fcJson(__v) };
  } catch (e) { return { error: String(e && e.message || e) }; }
})()`;
}

/** 把页面回来的 {json}/{error} 变成工具结果（超长截断）。 */
export function evalResult(raw) {
  if (raw && typeof raw.error === 'string') return { ok: false, error: raw.error };
  const text = raw && typeof raw.json === 'string' ? raw.json : String(raw);
  return { ok: true, result: text.length > 2000 ? text.slice(0, 2000) + '…' : text };
}
