// 0.35.1 「在最底部上下滑很卡、其它位置不卡」探针（真 Electron + CDP，隔离 userData）。
// 种子：FC_SEED_DB 指向一份会话库副本（用户真实长会话的只读拷贝）；没给就自造 200 轮带工具记录的长会话。
// 量法：分别停在「最底部」和「中间」，用 CDP 真滚轮事件上下来回滑（每次 120px，共 24 次，间隔 40ms），
//       记录期间的 longtask（>50ms）条数与总时长、最慢一帧、>33ms 的帧数、App 级重渲染次数（__appRenders）。
// 用法：FC_SEED_DB=<db 副本> FC_SESSION_TITLE=<会话标题> node scripts/probe-scroll-bottom.mjs
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = process.env.FC_ROOT ? path.resolve(process.env.FC_ROOT) : fileURLToPath(new URL('../', import.meta.url));
const out = path.join(root, '.tmp', 'probe-scroll');
const userData = path.join(out, 'user-data');
const projectDir = path.join(out, 'project');
const fcDir = path.join(projectDir, '.finalcheck');
const sessionsDir = path.join(fcDir, 'sessions');
const PORT = 9353;
const TITLE = process.env.FC_SESSION_TITLE || '滚动测试';

mkdirSync(out, { recursive: true });
await rm(projectDir, { recursive: true, force: true }).catch(() => {});
await rm(userData, { recursive: true, force: true }).catch(() => {});
await mkdir(userData, { recursive: true });
await mkdir(sessionsDir, { recursive: true });
await writeFile(path.join(userData, 'config.json'), JSON.stringify({
  providers: [{ id: 'p-ui', name: 'Probe', baseUrl: 'http://127.0.0.1:1/v1', apiFormat: 'chat-completions', apiKey: 'test-key', models: [{ id: 'ui-model', contextWindow: 200000 }], enabled: true }],
  activeProviderId: 'p-ui', language: 'zh', theme: 'dark'
}, null, 2), 'utf8');

process.env.FINALCHECK_SESSIONS_DIR = sessionsDir;
if (process.env.FC_SEED_DB && existsSync(process.env.FC_SEED_DB)) {
  for (const ext of ['', '-wal', '-shm']) {
    const src = process.env.FC_SEED_DB + ext;
    if (existsSync(src)) copyFileSync(src, path.join(fcDir, 'finalcheck.db' + ext));
  }
  console.log('[seed] 用库副本', process.env.FC_SEED_DB);
} else {
  const lib = await import(pathToFileURL(path.join(root, 'desktop/src/main/sessions.mjs')).href);
  const s = await lib.newSession(TITLE);
  const table = '| 指标 | 数值 |\n|---|---|\n' + Array.from({ length: 8 }, (_, i) => `| 项 ${i} | **${i * 13}** |`).join('\n');
  for (let i = 1; i <= 200; i++) {
    await lib.appendUserMessage(s.id, `第 ${i} 个问题`);
    await lib.appendAssistantMessage(s.id, { role: 'assistant', content: `## 回答 ${i}\n\n${table}\n\n` + '说明文字。'.repeat(80),
      trace: Array.from({ length: 4 }, (_, k) => ({ tool: 'run_command', args: { command: `echo ${i}-${k}` }, result: { stdout: 'x'.repeat(1500) } })) });
  }
  console.log('[seed] 自造 200 轮');
}

const electronExe = (await import(pathToFileURL(path.join(root, 'desktop/node_modules/electron/index.js')).href)).default;
const { ELECTRON_RUN_AS_NODE: _n, ...env } = process.env;
const child = spawn(electronExe, [path.join(root, 'desktop'), `--remote-debugging-port=${PORT}`, `--user-data-dir=${userData}`, '--no-first-run'], {
  env: { ...env, FINALCHECK_UI_SELFCHECK: '1', FINALCHECK_CONFIG_FILE: path.join(userData, 'config.json'),
    FINALCHECK_PROJECTS_FILE: path.join(userData, 'projects.json'), FINALCHECK_DEFAULT_PROJECT: projectDir, FINALCHECK_SESSIONS_DIR: sessionsDir },
  stdio: 'ignore', windowsHide: false
});

let ws = null; let seq = 0;
const pending = new Map();
const cdp = (method, params = {}) => new Promise((res, rej) => {
  const id = ++seq; pending.set(id, { res, rej });
  ws.send(JSON.stringify({ id, method, params }));
  setTimeout(() => { if (pending.has(id)) { pending.delete(id); rej(new Error('timeout ' + method)); } }, 60000);
});
const ev = async (expression) => {
  const r = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r?.exceptionDetails) throw new Error('eval: ' + JSON.stringify(r.exceptionDetails).slice(0, 300));
  return r?.result?.value;
};

async function measure(label, where) {
  await ev(`(() => { const el = document.querySelector('[data-testid="message-scroll"]'); el.scrollTop = ${where === 'bottom' ? 'el.scrollHeight' : 'Math.round(el.scrollHeight / 2)'}; return el.scrollTop; })()`);
  await sleep(1500);
  const box = await ev(`(() => { const r = document.querySelector('[data-testid="message-scroll"]').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  await ev(`(() => {
    window.__lt = []; window.__frames = []; window.__appRendersAt = window.__appRenders || 0;
    try { window.__po?.disconnect(); window.__po = new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__lt.push(Math.round(e.duration)); }); window.__po.observe({ type: 'longtask' }); } catch {}
    let last = performance.now(); window.__run = true;
    const tick = (t) => { window.__frames.push(t - last); last = t; if (window.__run) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  })()`);
  for (let i = 0; i < 24; i++) {
    const dy = (Math.floor(i / 3) % 2 === 0) ? -120 : 120; // 上 3 下 3 交替
    await cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: box.x, y: box.y, deltaX: 0, deltaY: dy });
    await sleep(40);
  }
  await sleep(600);
  const r = await ev(`(() => { window.__run = false; const f = window.__frames.slice(1); return JSON.stringify({
    longtasks: window.__lt.length, longMs: window.__lt.reduce((a, b) => a + b, 0), maxLong: Math.max(0, ...window.__lt),
    frames: f.length, slowFrames: f.filter((x) => x > 33).length, maxFrame: Math.round(Math.max(0, ...f)),
    appRenders: (window.__appRenders || 0) - window.__appRendersAt }); })()`);
  console.log(`[${label}] ${r}`);
  return JSON.parse(r);
}

try {
  let page = null;
  for (let i = 0; i < 60; i++) {
    await sleep(500);
    try { const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json(); page = list.find((t) => t.type === 'page' && !String(t.url || '').startsWith('devtools')); if (page) break; } catch { /* */ }
  }
  if (!page) throw new Error('CDP 没起来');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('ws error')); setTimeout(() => rej(new Error('ws timeout')), 15000); });
  ws.onmessage = (m) => { const msg = JSON.parse(m.data); if (!msg.id || !pending.has(msg.id)) return; const { res, rej } = pending.get(msg.id); pending.delete(msg.id); msg.error ? rej(new Error(JSON.stringify(msg.error).slice(0, 200))) : res(msg.result); };
  for (let i = 0; i < 40; i++) { if (await ev("!!document.querySelector('textarea')").catch(() => false)) break; await sleep(500); }
  await ev(`(() => { const b = [...document.querySelectorAll('button')].find((x) => /跳过|Skip|稍后/i.test(x.textContent || '')); if (b) b.click(); })()`);
  await sleep(800);
  const clicked = await ev(`(() => {
    const rows = [...document.querySelectorAll('button, [role="button"], div, a')].map((x) => ({ el: x, text: (x.textContent || '').trim() }))
      .filter((x) => x.text.includes(${JSON.stringify(TITLE)}) && x.text.length < 40).sort((a, b) => a.text.length - b.text.length);
    const el = rows[0]?.el; if (!el) return 0;
    const r = el.getBoundingClientRect(); const o = { bubbles: true, cancelable: true, view: window, clientX: r.x + 5, clientY: r.y + 5 };
    el.dispatchEvent(new PointerEvent('pointerdown', o)); el.dispatchEvent(new MouseEvent('mousedown', o));
    el.dispatchEvent(new PointerEvent('pointerup', o)); el.dispatchEvent(new MouseEvent('mouseup', o)); el.dispatchEvent(new MouseEvent('click', o));
    return 1; })()`);
  for (let i = 0; i < 40; i++) { if ((await ev("document.querySelectorAll('[data-midx]').length")) > 10) break; await sleep(500); }
  const rows = await ev("document.querySelectorAll('[data-midx]').length");
  console.log('[open] clicked', clicked, 'rows', rows);
  await sleep(2000);
  const bottom = await measure('底部', 'bottom');
  const middle = await measure('中间', 'middle');
  const bottom2 = await measure('底部-复测', 'bottom');
  console.log('RESULT ' + JSON.stringify({ rows, bottom, middle, bottom2 }));
} finally {
  try { child.kill(); } catch { /* */ }
}
