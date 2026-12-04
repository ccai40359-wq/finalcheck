// 「任务在跑时阻止系统睡眠」端到端对照探针（0.36.0）。
// 真 Electron + 本地假网关（每轮回复故意拖 DELAY 秒）→ 从界面发一条消息 →
// 回合进行中、回合结束后各读一次主进程日志里的 [keep-awake] 行（Electron powerSaveBlocker 的真实起停）。
// （powercfg /requests 需要管理员权限，所以改读 app 自己记的 blocker 状态。）
// 用法：node scripts/probe-keep-awake.mjs --root=<仓库> --label=<名> [--port=9371]
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const arg = (name, fallback) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const here = fileURLToPath(new URL('../', import.meta.url));
const root = path.resolve(arg('root', here));
const label = arg('label', path.basename(root));
const PORT = Number(arg('port', 9371));
const DELAY = 8;
const out = path.join(here, '.tmp', 'probe-keep-awake', label);
const userData = path.join(out, 'user-data');
const projectDir = path.join(out, 'project');
await rm(out, { recursive: true, force: true });
await mkdir(userData, { recursive: true });
await mkdir(path.join(projectDir, '.finalcheck', 'sessions'), { recursive: true });

// 假网关：OpenAI 兼容流式，内容分 DELAY 段、每秒一段
let requests = 0;
const gateway = createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', async () => {
    if (!req.url.includes('/chat/completions')) { res.writeHead(404).end(); return; }
    requests++;
    const stream = /"stream"\s*:\s*true/.test(body);
    const chunk = (content, finish = null) => ({ id: 'x', object: 'chat.completion.chunk', created: 0, model: 'probe',
      choices: [{ index: 0, delta: content ? { role: 'assistant', content } : {}, finish_reason: finish }] });
    if (!stream) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: 'x', object: 'chat.completion', model: 'probe', choices: [{ index: 0, message: { role: 'assistant', content: '标题' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    for (let i = 0; i < DELAY; i++) { res.write(`data: ${JSON.stringify(chunk(`第${i + 1}段。`))}\n\n`); await sleep(1000); }
    res.write(`data: ${JSON.stringify(chunk('', 'stop'))}\n\n`);
    res.write('data: [DONE]\n\n');
    res.end();
  });
});
await new Promise((r) => gateway.listen(0, '127.0.0.1', r));
const gw = `http://127.0.0.1:${gateway.address().port}/v1`;
await writeFile(path.join(userData, 'config.json'), JSON.stringify({
  providers: [{ id: 'p-probe', name: 'Probe', baseUrl: gw, apiFormat: 'chat-completions', apiKey: 'test-key', models: [{ id: 'probe-model', contextWindow: 200000 }], enabled: true }],
  activeProviderId: 'p-probe', activeModel: 'probe-model', language: 'zh', theme: 'dark', permissionMode: 'full'
}, null, 2));
await writeFile(path.join(userData, 'projects.json'), JSON.stringify({ projects: [{ id: 'probe', name: 'probe', path: projectDir, createdAt: 1 }], activeProjectId: 'probe' }));

// 主进程日志：FINALCHECK_UI_SELFCHECK 会把 userData 放到 %TEMP%\fc-ui-selfcheck；两处都看，只读本次追加的部分
const logCandidates = [path.join(os.tmpdir(), 'fc-ui-selfcheck', 'logs', 'main.log'), path.join(userData, 'logs', 'main.log')];
const offsets = new Map(logCandidates.map((f) => [f, existsSync(f) ? statSync(f).size : 0]));
const newLog = () => logCandidates.map((f) => existsSync(f) ? readFileSync(f).subarray(offsets.get(f)).toString('utf8') : '').join('\n');
const awakeLines = () => newLog().split(/\r?\n/).filter((l) => l.includes('[keep-awake]'));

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

const result = { label, duringRun: [], afterRun: [], requests: 0 };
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
  await ev(`(() => { const b = [...document.querySelectorAll('button')].find((x) => /跳过|Skip|稍后/i.test(x.textContent || '')); if (b) b.click(); })()`);
  await sleep(800);
  await ev("document.querySelector('textarea').focus()");
  await cdp('Input.insertText', { text: '你好，随便回一句' });
  await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
  await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await sleep((DELAY / 2) * 1000);
  result.duringRun = awakeLines();
  await sleep((DELAY / 2 + 6) * 1000);
  result.afterRun = awakeLines().slice(result.duringRun.length);
  result.requests = requests;
} finally {
  try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { child.kill(); }
  gateway.close();
}
const blockedDuring = result.duringRun.some((l) => l.includes('已阻止系统睡眠') && l.includes('started=true'));
const releasedAfter = result.afterRun.some((l) => l.includes('已恢复系统睡眠') && l.includes('started=false'));
console.log(JSON.stringify(result, null, 2));
console.log(`RESULT ${JSON.stringify({ label, gatewayRequests: result.requests, blockedDuringRun: blockedDuring, releasedAfterRun: releasedAfter })}`);
