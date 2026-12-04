// 0.36.1 用户截图：侧栏左下角「Downloading 4x%」更新按钮被侧栏边缘切掉（0.35.9 起就这样）。
// 真 Electron（英文界面）→ 从主进程发真实的 finalcheck:update-event（available → progress 45%）→
// 量更新按钮的右边缘是否超出侧栏、文字是否被截断。
// 用法：node scripts/probe-sidebar-update-button.mjs --root=<仓库> --label=<名> [--port=9373]
import { spawn, execFileSync } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const arg = (name, fallback) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const here = fileURLToPath(new URL('../', import.meta.url));
const root = path.resolve(arg('root', here));
const label = arg('label', path.basename(root));
const PORT = Number(arg('port', 9373));
const INSPECT = PORT + 100;
const out = path.join(here, '.tmp', 'probe-sidebar-update-button', label);
const userData = path.join(out, 'user-data');
const projectDir = path.join(out, 'project');
await rm(out, { recursive: true, force: true });
await mkdir(userData, { recursive: true });
await mkdir(path.join(projectDir, '.finalcheck', 'sessions'), { recursive: true });
await writeFile(path.join(userData, 'config.json'), JSON.stringify({
  providers: [{ id: 'p-probe', name: 'Probe', baseUrl: 'http://127.0.0.1:9/v1', apiFormat: 'chat-completions', apiKey: 'test-key', models: [{ id: 'probe-model' }], enabled: true }],
  activeProviderId: 'p-probe', activeModel: 'probe-model', language: 'en', theme: 'dark', permissionMode: 'full'
}, null, 2));
await writeFile(path.join(userData, 'projects.json'), JSON.stringify({ projects: [{ id: 'probe', name: 'probe', path: projectDir, createdAt: 1 }], activeProjectId: 'probe' }));

const electronExe = (await import(pathToFileURL(path.join(root, 'desktop/node_modules/electron/index.js')).href)).default;
const { ELECTRON_RUN_AS_NODE: _n, ...env } = process.env;
const child = spawn(electronExe, [`--inspect=${INSPECT}`, path.join(root, 'desktop'), `--remote-debugging-port=${PORT}`, `--user-data-dir=${userData}`, '--no-first-run'], {
  env: { ...env, FINALCHECK_UI_SELFCHECK: '1', FINALCHECK_CONFIG_FILE: path.join(userData, 'config.json'),
    FINALCHECK_PROJECTS_FILE: path.join(userData, 'projects.json'), FINALCHECK_HOOKS_FILE: path.join(userData, 'hooks.json'),
    FINALCHECK_DEFAULT_PROJECT: projectDir, FINALCHECK_SESSIONS_DIR: path.join(projectDir, '.finalcheck', 'sessions') },
  stdio: 'ignore'
});

function connect(url) {
  const ws = new WebSocket(url); let seq = 0; const pending = new Map();
  ws.onmessage = (m) => { const g = JSON.parse(m.data); const p = pending.get(g.id); if (!p) return; pending.delete(g.id); g.error ? p.rej(new Error(JSON.stringify(g.error))) : p.res(g.result); };
  const call = (method, params = {}) => new Promise((res, rej) => { const id = ++seq; pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); setTimeout(() => { if (pending.has(id)) { pending.delete(id); rej(new Error('timeout ' + method)); } }, 20000); });
  const ready = new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error('ws ' + url)); });
  const ev = async (expression) => {
    const r = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r?.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 400));
    return r?.result?.value;
  };
  return { ready, ev, call, close: () => ws.close() };
}

const result = { label, cases: [] };
try {
  let page = null; let main = null;
  for (let i = 0; i < 60 && !(page && main); i++) {
    await sleep(500);
    try { page = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find((t) => t.type === 'page' && !String(t.url).startsWith('devtools')); } catch { /* 等 */ }
    try { main = (await (await fetch(`http://127.0.0.1:${INSPECT}/json/list`)).json())[0]; } catch { /* 等 */ }
  }
  if (!page || !main) throw new Error('CDP / inspector 没起来');
  const r = connect(page.webSocketDebuggerUrl); await r.ready;
  const m = connect(main.webSocketDebuggerUrl); await m.ready;
  for (let i = 0; i < 60; i++) { if (await r.ev("!!document.querySelector('textarea')").catch(() => false)) break; await sleep(500); }
  await sleep(1500);
  const send = (ev) => m.ev(`(async () => { const { BrowserWindow } = process.getBuiltinModule('module').createRequire(process.execPath)('electron');
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send('finalcheck:update-event', ${JSON.stringify(ev)}); return true; })()`);
  const measure = () => r.ev(`(() => {
    const aside = document.querySelector('aside'); const a = aside.getBoundingClientRect();
    const btn = [...aside.querySelectorAll('button')].find((b) => /Update v|Downloading|Restart|下载中|重启/.test(b.textContent || ''));
    if (!btn) return { found: false };
    const b = btn.getBoundingClientRect();
    const settings = [...aside.querySelectorAll('button')].find((x) => /Settings/.test(x.getAttribute('title') || '') || (x.textContent || '').trim() === 'Settings');
    return { found: true, text: btn.textContent.trim(), asideRight: Math.round(a.right), btnLeft: Math.round(b.left), btnRight: Math.round(b.right),
      clipped: b.right > a.right + 0.5 || btn.scrollWidth > btn.clientWidth + 1, settingsVisible: !!settings && settings.getBoundingClientRect().width > 0 };
  })()`);
  await send({ type: 'available', version: '0.36.2' });
  await sleep(600);
  result.cases.push({ phase: 'available', ...(await measure()) });
  await send({ type: 'progress', percent: 45 });
  await sleep(600);
  result.cases.push({ phase: 'downloading', ...(await measure()) });
  try {
    const h = await r.ev('window.innerHeight');
    const shot = await r.call('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: h - 60, width: 260, height: 60, scale: 2 } });
    await writeFile(path.join(out, 'downloading.png'), Buffer.from(shot.data, 'base64'));
  } catch { /* 截图失败不影响判定 */ }
  await send({ type: 'downloaded', version: '0.36.2' });
  await sleep(600);
  result.cases.push({ phase: 'downloaded', ...(await measure()) });
  r.close(); m.close();
} catch (e) {
  result.error = String(e?.message || e);
} finally {
  try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { child.kill(); }
}
const ok = result.cases.length === 3 && result.cases.every((c) => c.found && !c.clipped && c.settingsVisible);
console.log(JSON.stringify(result, null, 2));
console.log(`RESULT ${JSON.stringify({ label, allVisible: ok, clipped: result.cases.filter((c) => c.clipped).map((c) => c.phase) })}`);
