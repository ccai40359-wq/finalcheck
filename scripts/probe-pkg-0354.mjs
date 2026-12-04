// 0.35.4 打包产物真任务验收：直接起 desktop/release/win-unpacked/FinalCheck.exe（不是源码），
// 隔离 userData / 项目 / 会话，借本机网关配置（只读、不打印 key），在界面里真发消息做三件事：
//   T1 写代码 + 跑命令 + 搜代码（bash / rg / 沙箱）
//   T2 内置浏览器打开本地页面并点按钮（browser-use）
//   T3 审计项目（@babel/parser 等引擎依赖）
// 每题看：回复是否答对 + 会话记录 / main.log 里有没有「找不到模块」之类的打包错误。
// 用法：node scripts/probe-pkg-0354.mjs
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
// PROBE_APP_ROOT=<仓库>：改跑那份源码的 electron-vite 构建（做版本对照用）；默认跑本仓库打包产物
const appRoot = process.env.PROBE_APP_ROOT ? path.resolve(process.env.PROBE_APP_ROOT) : null;
const exe = appRoot ? path.join(appRoot, 'desktop', 'node_modules', 'electron', 'dist', 'electron.exe')
  : path.join(root, 'desktop', 'release', 'win-unpacked', 'FinalCheck.exe');
const appArgs = appRoot ? [path.join(appRoot, 'desktop')] : [];
const out = path.join(root, '.tmp', `probe-pkg-0354${process.env.PROBE_LABEL ? '-' + process.env.PROBE_LABEL : ''}`);
const userData = path.join(out, 'user-data');
const projectDir = path.join(out, 'project');
const sessionsDir = path.join(projectDir, '.finalcheck', 'sessions');
const PORT = 9354;
if (!existsSync(exe)) { console.error('先打包：', exe); process.exit(2); }

await rm(out, { recursive: true, force: true }).catch(() => {});
mkdirSync(sessionsDir, { recursive: true });
mkdirSync(userData, { recursive: true });

// 网关：只读本机配置里的当前供应商
const userCfg = JSON.parse(readFileSync(path.join(process.env.APPDATA, 'FinalCheck', 'config.json'), 'utf8'));
const prov = (userCfg.providers || []).find((p) => p.id === userCfg.activeProviderId)
  || (userCfg.providers || []).find((p) => p.enabled !== false && p.apiKey && p.baseUrl);
if (!prov?.apiKey) { console.error('没有可用的网关配置'); process.exit(1); }
const model = process.env.FC_MODEL || userCfg.activeModel || prov.models?.[0]?.id;
writeFileSync(path.join(userData, 'config.json'), JSON.stringify({
  providers: [{ ...prov, id: 'p-probe' }], activeProviderId: 'p-probe', activeModel: model,
  language: 'zh', theme: 'dark', permissionMode: 'full', browserSessionMode: 'oneshot'
}, null, 2), 'utf8');
writeFileSync(path.join(userData, 'projects.json'), JSON.stringify({ projects: [{ id: 'probe', name: 'probe', path: projectDir }], activeId: 'probe' }, null, 2));

// 项目：带 TODO 的说明 + 一个有明显安全问题的小服务
writeFileSync(path.join(projectDir, 'README.md'), '# demo\n\nTODO: 补上部署说明\n');
writeFileSync(path.join(projectDir, 'package.json'), JSON.stringify({ name: 'demo', version: '1.0.0', type: 'module', main: 'server.js' }, null, 2));
writeFileSync(path.join(projectDir, 'server.js'), [
  "import http from 'node:http';",
  "import { exec } from 'node:child_process';",
  '// TODO: 加鉴权',
  'http.createServer((req, res) => {',
  "  const u = new URL(req.url, 'http://x');",
  "  if (u.pathname === '/calc') return res.end(String(eval(u.searchParams.get('expr'))));",
  "  if (u.pathname === '/ping') return exec('ping -n 1 ' + u.searchParams.get('host'), (e, o) => res.end(o));",
  "  res.end('ok');",
  '}).listen(3000);', ''].join('\n'));

// 本地测试页：点按钮出现暗号
const { createServer } = await import('node:http');
const site = createServer((_q, r) => {
  r.writeHead(200, { 'content-type': 'text/html;charset=utf-8' });
  r.end(`<!doctype html><title>probe</title><body style="font:20px sans-serif;padding:30px"><h1>测试页</h1>
<button id="b" onclick="document.getElementById('r').textContent='暗号 LIME-4417'">点我</button><div id="r">（还没点）</div></body>`);
});
await new Promise((r) => site.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${site.address().port}/`;

const { ELECTRON_RUN_AS_NODE: _n, ...env } = process.env;
const T0 = Date.now();
const child = spawn(exe, [...appArgs, `--remote-debugging-port=${PORT}`, `--user-data-dir=${userData}`, '--no-first-run'], {
  env: {
    ...env, FINALCHECK_UI_SELFCHECK: '1',
    FINALCHECK_CONFIG_FILE: path.join(userData, 'config.json'),
    FINALCHECK_PROJECTS_FILE: path.join(userData, 'projects.json'),
    FINALCHECK_HOOKS_FILE: path.join(userData, 'hooks.json'),
    FINALCHECK_SESSIONS_DIR: sessionsDir,
    FINALCHECK_DEFAULT_PROJECT: projectDir
  },
  stdio: 'ignore', windowsHide: false
});

let ws = null; let seq = 0;
const pending = new Map();
const cdp = (m, p = {}) => new Promise((res, rej) => {
  const id = ++seq; pending.set(id, { res, rej });
  ws.send(JSON.stringify({ id, method: m, params: p }));
  setTimeout(() => { if (pending.has(id)) { pending.delete(id); rej(new Error('timeout ' + m)); } }, 60000);
});
const ev = async (x) => {
  const r = await cdp('Runtime.evaluate', { expression: x, returnByValue: true, awaitPromise: true });
  if (r?.exceptionDetails) throw new Error('eval: ' + JSON.stringify(r.exceptionDetails).slice(0, 300));
  return r?.result?.value;
};
const shot = async (name) => { try { const r = await cdp('Page.captureScreenshot', { format: 'png' }); writeFileSync(path.join(out, name), Buffer.from(r.data, 'base64')); } catch { /* 忽略 */ } };
const busy = () => ev(`(document.querySelector('textarea')?.placeholder || '').includes('排队')`);
const sendMsg = async (text) => {
  await ev(`(() => { const ta = document.querySelector('textarea'); ta.focus();
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    set.call(ta, ${JSON.stringify(text)}); ta.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await sleep(300);
  await ev(`document.querySelector('textarea').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
};
const runTurn = async (text, limitMin) => {
  const before = await ev('document.body.innerText.length');
  await sendMsg(text);
  const t = Date.now();
  let started = false;
  while (Date.now() - t < limitMin * 60000) {
    await sleep(2000);
    // 模型用 ask_user 提问（例如审计前问档位，这是有意的设计）→ 像用户一样选第一个选项并提交
    const answered = await ev(`(() => {
      const card = [...document.querySelectorAll('[data-testid="ask-user-card"]')].find((c) => c.querySelector('[data-testid="ask-user-option"]') && !c.querySelector('[data-testid="ask-user-result"]'));
      if (!card) return false;
      card.querySelector('[data-testid="ask-user-option"]').click();
      setTimeout(() => card.querySelector('[data-testid="ask-user-submit"]')?.click(), 300);
      return true;
    })()`);
    if (answered) { console.log('[ask_user] 选了第一个选项'); await sleep(1500); }
    const b = await busy();
    if (b) started = true;
    if (started && !b) break;
    if (!started && Date.now() - t > 20000) break; // 没进入运行态
  }
  await sleep(1500);
  return { started, secs: Math.round((Date.now() - t) / 1000), text: await ev(`document.body.innerText.slice(${before})`) };
};
const sessionText = () => {
  let s = '';
  const walk = (d) => { for (const f of readdirSync(d)) { const p = path.join(d, f); if (statSync(p).isDirectory()) walk(p); else s += readFileSync(p, 'utf8'); } };
  try { walk(sessionsDir); } catch { /* 无 */ }
  return s;
};

const results = [];
const record = (n, ok, d) => { results.push({ n, ok, d: String(d ?? '') }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}  ${String(d ?? '').replace(/\s+/g, ' ').slice(0, 300)}`); };
const MODULE_ERR = /Cannot find (module|package)|ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND/;

try {
  let page = null;
  for (let i = 0; i < 80 && !page; i++) {
    await sleep(500);
    try { page = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find((tg) => tg.type === 'page' && !String(tg.url).startsWith('devtools') && /index\.html|localhost|file:/.test(tg.url)); } catch { /* 等 */ }
  }
  if (!page) throw new Error('CDP 没起来');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error('ws')); setTimeout(() => j(new Error('ws timeout')), 15000); });
  ws.onmessage = (m) => { const g = JSON.parse(m.data); if (!g.id || !pending.has(g.id)) return; const p = pending.get(g.id); pending.delete(g.id); if (g.error) p.rej(new Error(JSON.stringify(g.error))); else p.res(g.result); };
  await cdp('Page.enable'); await cdp('Runtime.enable');
  for (let i = 0; i < 40 && !(await ev(`!!document.querySelector('textarea')`)); i++) await sleep(500);
  console.log(`[app] 打包版已启动 ${Math.round((Date.now() - T0) / 1000)}s，模型 ${model}`);

  const ONLY = process.env.PROBE_ONLY || '';
  if (!ONLY || ONLY.includes('T1')) {
  const t1 = await runTurn('在项目里写一个 squares.js，用 node 运行它，打印 1 到 5 每个数的平方，一行一个，告诉我输出。然后在项目里搜一下哪些文件有 TODO。', 8);
  await shot('t1.png');
  const sq = path.join(projectDir, 'squares.js');
  record('T1 写文件 + 跑命令 + 搜代码', t1.started && existsSync(sq) && /25/.test(t1.text) && /server\.js/.test(t1.text) && /README/.test(t1.text),
    `${t1.secs}s squares.js=${existsSync(sq)} | ${t1.text.slice(-400)}`);
  }
  if (!ONLY || ONLY.includes('T2')) {

  const t2 = await runTurn(`用内置浏览器打开 ${origin} ，点一下页面上的按钮，告诉我按钮下面显示的暗号。`, 6);
  await shot('t2.png');
  record('T2 内置浏览器打开页面并点击（且不再误报「跨项目操作」）', t2.started && /LIME-4417/.test(t2.text) && !/跨项目操作/.test(t2.text), `${t2.secs}s | ${t2.text.slice(-300)}`);
  }

  const t3 = await runTurn('帮我检查一下这个项目有没有安全问题，列出最严重的两个。', 10);
  await shot('t3.png');
  record('T3 审计项目找安全问题', t3.started && /eval/i.test(t3.text) && /(exec|命令注入|ping)/i.test(t3.text), `${t3.secs}s | ${t3.text.slice(-400)}`);

  const sess = sessionText();
  const tools = [...new Set([...sess.matchAll(/"tool"\s*:\s*"([a-z_]+)"/g)].map((m) => m[1]))];
  console.log('[tools used]', tools.join(', '));
  const modErr = sess.match(MODULE_ERR);
  const logDir = path.join(os.tmpdir(), 'fc-ui-selfcheck', 'logs');
  let logText = '';
  try { for (const f of readdirSync(logDir)) logText += readFileSync(path.join(logDir, f), 'utf8'); } catch { /* 无 */ }
  const logErr = logText.match(MODULE_ERR);
  record('打包完整性：会话记录和主进程日志里没有「找不到模块」', !modErr && !logErr, modErr?.[0] || logErr?.[0] || '无');
} catch (e) {
  record('探针异常', false, e?.stack || e);
} finally {
  try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* 已退出 */ }
  site.close();
  writeFileSync(path.join(out, 'results.json'), JSON.stringify(results, null, 2));
  const fail = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - fail}/${results.length} 通过；证据：${out}`);
  process.exit(fail ? 1 : 0);
}
