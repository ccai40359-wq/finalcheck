// 0.36.3 用户实测：同一个项目里，会话 A 输入框打了字没发，点会话 B，字还留在 B 的输入框里。
// 真 Electron + 本地假网关：建两个会话 A、B（各发一条）→ 在 A 打「DRAFT-A」不发 → 用真实鼠标点侧栏的 B →
// 看 B 的输入框；再在 B 打「DRAFT-B」→ 点回 A → A 应恢复「DRAFT-A」→ 再点 B 应恢复「DRAFT-B」。
// 用法：node scripts/probe-composer-drafts.mjs --root=<仓库> --label=<名> [--port=9374]
import { spawn, execFileSync } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const arg = (name, fallback) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const here = fileURLToPath(new URL('../', import.meta.url));
const root = path.resolve(arg('root', here));
const label = arg('label', path.basename(root));
const PORT = Number(arg('port', 9374));
const out = path.join(here, '.tmp', 'probe-composer-drafts', label);
const userData = path.join(out, 'user-data');
const projectDir = path.join(out, 'project');
await rm(out, { recursive: true, force: true });
await mkdir(userData, { recursive: true });
await mkdir(path.join(projectDir, '.finalcheck', 'sessions'), { recursive: true });

const gateway = createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    if (!req.url.includes('/chat/completions')) { res.writeHead(404).end(); return; }
    let j = {};
    try { j = JSON.parse(body); } catch { /* 非 JSON */ }
    if (!j.stream) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: 'x', object: 'chat.completion', model: 'probe', choices: [{ index: 0, message: { role: 'assistant', content: '标题' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
      return;
    }
    const chunk = (content, finish = null) => ({ id: 'x', object: 'chat.completion.chunk', created: 0, model: 'probe', choices: [{ index: 0, delta: content ? { role: 'assistant', content } : {}, finish_reason: finish }] });
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify(chunk('好的。'))}\n\n`);
    res.write(`data: ${JSON.stringify(chunk('', 'stop'))}\n\n`);
    res.end('data: [DONE]\n\n');
  });
});
await new Promise((r) => gateway.listen(0, '127.0.0.1', r));
await writeFile(path.join(userData, 'config.json'), JSON.stringify({
  providers: [{ id: 'p-probe', name: 'Probe', baseUrl: `http://127.0.0.1:${gateway.address().port}/v1`, apiFormat: 'chat-completions', apiKey: 'test-key', models: [{ id: 'probe-model', contextWindow: 200000 }], enabled: true }],
  activeProviderId: 'p-probe', activeModel: 'probe-model', language: 'zh', theme: 'dark', permissionMode: 'full'
}, null, 2));
await writeFile(path.join(userData, 'projects.json'), JSON.stringify({ projects: [{ id: 'probe', name: 'probe', path: projectDir, createdAt: 1 }], activeProjectId: 'probe' }));

const electronExe = (await import(pathToFileURL(path.join(root, 'desktop/node_modules/electron/index.js')).href)).default;
const { ELECTRON_RUN_AS_NODE: _n, ...env } = process.env;
const child = spawn(electronExe, [path.join(root, 'desktop'), `--remote-debugging-port=${PORT}`, `--user-data-dir=${userData}`, '--no-first-run'], {
  env: { ...env, FINALCHECK_UI_SELFCHECK: '1', FINALCHECK_CONFIG_FILE: path.join(userData, 'config.json'),
    FINALCHECK_PROJECTS_FILE: path.join(userData, 'projects.json'), FINALCHECK_HOOKS_FILE: path.join(userData, 'hooks.json'),
    FINALCHECK_DEFAULT_PROJECT: projectDir, FINALCHECK_SESSIONS_DIR: path.join(projectDir, '.finalcheck', 'sessions') },
  stdio: 'ignore'
});

let ws = null; let seq = 0;
const pending = new Map();
const cdp = (method, params = {}) => new Promise((res, rej) => {
  const id = ++seq; pending.set(id, { res, rej });
  ws.send(JSON.stringify({ id, method, params }));
  setTimeout(() => { if (pending.has(id)) { pending.delete(id); rej(new Error('timeout ' + method)); } }, 30000);
});
const ev = async (expression) => (await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }))?.result?.value;
const busy = () => ev(`(document.querySelector('textarea')?.placeholder || '').includes('排队')`);
const textarea = () => ev(`document.querySelector('textarea')?.value ?? null`);
const setText = (text) => ev(`(() => { const ta = document.querySelector('textarea'); ta.focus();
  const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
  set.call(ta, ${JSON.stringify(text)}); ta.dispatchEvent(new Event('input', { bubbles: true })); })()`);
const enter = () => ev(`document.querySelector('textarea').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
const waitIdle = async () => { let idle = 0; for (let i = 0; i < 60; i++) { await sleep(300); idle = (await busy()) ? 0 : idle + 1; if (idle >= 5) return; } };
const sessionIds = () => ev(`[...document.querySelectorAll('[data-sidebar-sort-group="live"] [data-sidebar-sort-id]')].map((x) => x.getAttribute('data-sidebar-sort-id'))`);
// 真实鼠标点击侧栏的会话行（和用户一样）
const clickSession = async (id) => {
  const r = await ev(`(() => { const el = document.querySelector('[data-sidebar-sort-id="${id}"]'); el.scrollIntoView({ block: 'center' }); const b = el.getBoundingClientRect(); return { x: b.left + 40, y: b.top + b.height / 2 }; })()`);
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
    await cdp('Input.dispatchMouseEvent', { type, x: r.x, y: r.y, button: 'left', clickCount: type === 'mouseMoved' ? 0 : 1, pointerType: 'mouse' });
  }
  await sleep(1200);
};

const result = { label, steps: {} };
try {
  let page = null;
  for (let i = 0; i < 60 && !page; i++) {
    await sleep(500);
    try { page = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find((t) => t.type === 'page' && !String(t.url).startsWith('devtools')); } catch { /* 等 */ }
  }
  if (!page) throw new Error('CDP 没起来');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('ws')); });
  ws.onmessage = (m) => { const msg = JSON.parse(m.data); const p = pending.get(msg.id); if (!p) return; pending.delete(msg.id); msg.error ? p.rej(new Error(JSON.stringify(msg.error))) : p.res(msg.result); };
  for (let i = 0; i < 60; i++) { if (await ev("!!document.querySelector('textarea')").catch(() => false)) break; await sleep(500); }
  await sleep(800);
  // 建会话 A、B（各发一条）
  await setText('会话 A 的第一条'); await sleep(200); await enter(); await sleep(1000); await waitIdle();
  await ev(`[...document.querySelectorAll('button')].find((b) => /New Session|新会话/.test(b.textContent || ''))?.click()`);
  await sleep(800);
  await setText('会话 B 的第一条'); await sleep(200); await enter(); await sleep(1000); await waitIdle();
  await sleep(800);
  const ids = await sessionIds();
  result.sessions = ids.length;
  if (ids.length < 2) throw new Error('没建出两个会话：' + JSON.stringify(ids));
  const [b, a] = ids; // 新的在上
  await clickSession(a);
  await setText('DRAFT-A');
  await sleep(300);
  await clickSession(b);
  result.steps.bAfterLeavingA = await textarea();
  await setText('DRAFT-B');
  await sleep(300);
  await clickSession(a);
  result.steps.aRestored = await textarea();
  await clickSession(b);
  result.steps.bRestored = await textarea();
} catch (e) {
  result.error = String(e?.message || e);
} finally {
  try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { child.kill(); }
  gateway.close();
}
const s = result.steps;
const ok = s.bAfterLeavingA === '' && s.aRestored === 'DRAFT-A' && s.bRestored === 'DRAFT-B';
console.log(`RESULT ${JSON.stringify({ label, ...s, error: result.error, perSessionDrafts: ok })}`);
