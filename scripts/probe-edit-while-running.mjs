// 0.36.1 用户实测：回合在跑时编辑旧消息，旧版不回退，而是把改后的消息接在末尾当新消息发。
// 真 Electron + 本地假网关（每轮回复拖 DELAY 秒）：发 ALPHA（带一张图片附件）→ 等完 → 发 BRAVO →
// 趁 BRAVO 在跑，点 ALPHA 的「编辑并从这条重开」改成 CHARLIE 发送。
// 判定：最后一次发给网关的对话里只有 CHARLIE（ALPHA、BRAVO 都已回退掉），界面上的用户气泡也只剩 CHARLIE。
// 用法：node scripts/probe-edit-while-running.mjs --root=<仓库> --label=<名> [--port=9372] [--image=0]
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
const PORT = Number(arg('port', 9372));
const WITH_IMAGE = arg('image', '1') !== '0';
const DELAY = 6;
const out = path.join(here, '.tmp', 'probe-edit-while-running', label);
const userData = path.join(out, 'user-data');
const projectDir = path.join(out, 'project');
await rm(out, { recursive: true, force: true });
await mkdir(userData, { recursive: true });
await mkdir(path.join(projectDir, '.finalcheck', 'sessions'), { recursive: true });
// 1x1 PNG
const pngPath = path.join(projectDir, 'shot.png');
await writeFile(pngPath, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));

let requests = 0;
const bodies = [];
const userText = (m) => typeof m.content === 'string' ? m.content
  : (Array.isArray(m.content) ? m.content.map((p) => p?.text || (p?.type ? `[${p.type}]` : '')).join(' ') : '');
const gateway = createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', async () => {
    if (!req.url.includes('/chat/completions')) { res.writeHead(404).end(); return; }
    requests++;
    let j = {};
    try { j = JSON.parse(body); } catch { /* 非 JSON */ }
    const chunk = (content, finish = null) => ({ id: 'x', object: 'chat.completion.chunk', created: 0, model: 'probe',
      choices: [{ index: 0, delta: content ? { role: 'assistant', content } : {}, finish_reason: finish }] });
    if (!j.stream) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: 'x', object: 'chat.completion', model: 'probe', choices: [{ index: 0, message: { role: 'assistant', content: '标题' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
      return;
    }
    bodies.push((j.messages || []).filter((m) => m.role === 'user').map(userText).join(' | '));
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    let closed = false;
    res.on('close', () => { closed = true; });
    for (let i = 0; i < DELAY && !closed; i++) { res.write(`data: ${JSON.stringify(chunk(`第${i + 1}段。`))}\n\n`); await sleep(1000); }
    if (closed) return;
    res.write(`data: ${JSON.stringify(chunk('', 'stop'))}\n\n`);
    res.write('data: [DONE]\n\n');
    res.end();
  });
});
await new Promise((r) => gateway.listen(0, '127.0.0.1', r));
const gw = `http://127.0.0.1:${gateway.address().port}/v1`;
await writeFile(path.join(userData, 'config.json'), JSON.stringify({
  providers: [{ id: 'p-probe', name: 'Probe', baseUrl: gw, apiFormat: 'chat-completions', apiKey: 'test-key', models: [{ id: 'probe-model', contextWindow: 200000, vision: true }], enabled: true }],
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
const setText = (text) => ev(`(() => { const ta = document.querySelector('textarea'); ta.focus();
  const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
  set.call(ta, ${JSON.stringify(text)}); ta.dispatchEvent(new Event('input', { bubbles: true })); })()`);
const enter = () => ev(`document.querySelector('textarea').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
const waitIdle = async (limit = 60000) => {
  const t0 = Date.now(); let started = false; let idle = 0;
  while (Date.now() - t0 < limit) {
    await sleep(500);
    const b = await busy();
    if (b) started = true;
    idle = b ? 0 : idle + 1;
    if (started && idle >= 4) return true;
    if (!started && Date.now() - t0 > 8000) return false;
  }
  return false;
};

const result = { label, withImage: WITH_IMAGE, requests: 0 };
try {
  let page = null;
  for (let i = 0; i < 60 && !page; i++) {
    await sleep(500);
    try { page = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find((t) => t.type === 'page' && !String(t.url).startsWith('devtools')); } catch { /* 还没起 */ }
  }
  if (!page) throw new Error('CDP 没起来');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('ws')); });
  ws.onmessage = (m) => { const msg = JSON.parse(m.data); const p = pending.get(msg.id); if (!p) return; pending.delete(msg.id); msg.error ? p.rej(new Error(JSON.stringify(msg.error))) : p.res(msg.result); };
    for (let i = 0; i < 60; i++) { if (await ev("!!document.querySelector('textarea')").catch(() => false)) break; await sleep(500); }
  await sleep(800);
  if (WITH_IMAGE) {
    // 像用户 Ctrl+V 粘贴截图一样把图片挂到 ALPHA 上（走 Composer 的 onPaste → saveAttachment）
    await ev(`(async () => { const b64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const dt = new DataTransfer(); dt.items.add(new File([bytes], 'shot.png', { type: 'image/png' }));
      const ta = document.querySelector('textarea'); ta.focus();
      ta.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); })()`);
    await sleep(1500);
    result.imageAttached = await ev(`document.querySelectorAll('img').length`);
  }
  await setText('第一条 ALPHA'); await sleep(200); await enter();
  result.firstDone = await waitIdle();
  await setText('第二条 BRAVO'); await sleep(200); await enter();
  await sleep(2500);
  result.bravoRunning = await busy();
  result.editClicked = await ev(`(() => { const b = document.querySelector('button[title="编辑并从这条重开"]'); if (!b) return false; b.click(); return true; })()`);
  await sleep(600);
  await setText('第一条改 CHARLIE'); await sleep(200); await enter();
  await sleep(1500);
  await waitIdle(60000);
  await sleep(1500);
  result.requests = requests;
  result.allRequests = bodies;
  result.lastRequest = bodies.at(-1) || '';
  // 截图里的第二个噪音：贴了图的消息每轮都弹「跨项目操作 1 个目录：…attachments\xxx.png」
  result.crossNotice = await ev(`document.body.innerText.includes('跨项目操作')`);
  result.bubbles = await ev(`document.body.innerText.match(/第一条 ALPHA|第二条 BRAVO|第一条改 CHARLIE/g) || []`);
} finally {
  try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { child.kill(); }
  gateway.close();
}
const lr = result.lastRequest || '';
const ok = /CHARLIE/.test(lr) && !/ALPHA|BRAVO/.test(lr) && !(result.bubbles || []).some((x) => /ALPHA|BRAVO/.test(x));
console.log(JSON.stringify(result, null, 2));
console.log(`RESULT ${JSON.stringify({ label, bravoRunning: result.bravoRunning, editClicked: result.editClicked, lastRequest: lr, bubbles: result.bubbles, rewoundAndResent: ok, crossNotice: result.crossNotice })}`);
