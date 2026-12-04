// 侧栏拖动排序 · 端到端对照探针（真 Electron + CDP 可信鼠标事件，不是 JS 合成事件）。
//
// 同一套场景分别跑在两份代码上（--root 指向要测的仓库，需先 electron-vite build）：
//   S1 自然拖动会话   按下后立刻移动（人手的正常速度，16ms 一步）→ 期望排序生效
//   S2 按住再拖会话   按住 450ms 不动再拖 → 期望排序生效（老手势，不能退化）
//   S3 普通点击会话   不动、立刻松开 → 期望打开会话、顺序不变
//   S4 慢点击会话     按住 450ms 不动再松开 → 期望打开会话、顺序不变
//   S5 抖动点击会话   按下后抖 3px 再松开 → 期望打开会话、顺序不变（不能误拖）
//   S6 自然拖动项目   项目标题行按下后立刻移动 → 期望项目顺序生效
//   T1 触屏按住再拖   手指按住 350ms 再移动 → 期望排序生效
//   T2 触屏直接滑动   手指按下就滑（滚动手势）→ 期望顺序不变
// 指标：每个场景成功率；拖动场景另记「按下 → 拿起（出现拖影）」延迟。
//
// 用法：node scripts/probe-sidebar-drag.mjs --root=<仓库> --label=<名> [--runs=8] [--port=9361] [--exe=<打包产物>]
// 全部数据在 .tmp/probe-sidebar-drag/<label>/ 下（独立 userData / 项目目录），不碰本机正在用的 FinalCheck。
import { spawn, execFileSync } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const arg = (name, fallback) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const here = fileURLToPath(new URL('../', import.meta.url));
const root = path.resolve(arg('root', here));
const label = arg('label', path.basename(root));
const RUNS = Number(arg('runs', 8));
const PORT = Number(arg('port', 9361));
const out = path.join(here, '.tmp', 'probe-sidebar-drag', label);
const userData = path.join(out, 'user-data');
const projectsRoot = path.join(out, 'projects');
const defaultProject = path.join(projectsRoot, 'P0-默认');

await rm(out, { recursive: true, force: true });
await mkdir(userData, { recursive: true });
await writeFile(path.join(userData, 'config.json'), JSON.stringify({
  providers: [{ id: 'p-ui', name: 'Probe', baseUrl: 'http://127.0.0.1:1/v1', apiFormat: 'chat-completions', apiKey: 'test-key', models: [{ id: 'ui-model', contextWindow: 200000 }], enabled: true }],
  activeProviderId: 'p-ui', language: 'zh', theme: 'dark', onboarded: true
}, null, 2), 'utf8');

// ---------- 预置：3 个项目，默认项目里 5 个会话 ----------
const sessionsDir = path.join(defaultProject, '.finalcheck', 'sessions');
process.env.FINALCHECK_PROJECTS_FILE = path.join(userData, 'projects.json');
process.env.FINALCHECK_DEFAULT_PROJECT = defaultProject;
process.env.FINALCHECK_SESSIONS_DIR = sessionsDir;
const projectsLib = await import(pathToFileURL(path.join(root, 'desktop/src/main/projects.mjs')).href);
const sessionsLib = await import(pathToFileURL(path.join(root, 'desktop/src/main/sessions.mjs')).href);
await projectsLib.ensureDefaultProject();
for (const name of ['P1-第二', 'P2-第三']) {
  await mkdir(path.join(projectsRoot, name), { recursive: true });
  await projectsLib.addProject(path.join(projectsRoot, name), { name });
  await sleep(5); // createdAt 决定默认顺序
}
for (let i = 1; i <= 5; i++) {
  const s = await sessionsLib.newSession(`会话 ${i}`);
  await sessionsLib.appendUserMessage(s.id, `第 ${i} 个会话的问题`);
  await sleep(5);
}

// ---------- 启动 ----------
// --exe=<打包产物 FinalCheck.exe>：直接测安装包里的程序（不传则用源码 + electron）
const packaged = arg('exe', '');
const electronExe = packaged || (await import(pathToFileURL(path.join(root, 'desktop/node_modules/electron/index.js')).href)).default;
const { ELECTRON_RUN_AS_NODE: _n, ...env } = process.env;
const child = spawn(electronExe, [...(packaged ? [] : [path.join(root, 'desktop')]), `--remote-debugging-port=${PORT}`, `--user-data-dir=${userData}`, '--no-first-run'], {
  env: { ...env, FINALCHECK_UI_SELFCHECK: '1', FINALCHECK_CONFIG_FILE: path.join(userData, 'config.json') },
  stdio: 'ignore', windowsHide: false
});

let ws = null; let seq = 0;
const pending = new Map();
const cdp = (method, params = {}) => new Promise((res, rej) => {
  const id = ++seq; pending.set(id, { res, rej });
  ws.send(JSON.stringify({ id, method, params }));
  setTimeout(() => { if (pending.has(id)) { pending.delete(id); rej(new Error('timeout ' + method)); } }, 30000);
});
const ev = async (expression) => {
  const r = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r?.exceptionDetails) throw new Error('eval: ' + JSON.stringify(r.exceptionDetails).slice(0, 300));
  return r?.result?.value;
};
const mouse = (type, x, y, extra = {}) => cdp('Input.dispatchMouseEvent', {
  type, x, y, button: type === 'mouseMoved' ? (extra.held ? 'left' : 'none') : 'left',
  buttons: extra.held || type === 'mousePressed' ? 1 : 0, clickCount: type === 'mouseMoved' ? 0 : 1
});

const SESSIONS = '[data-sidebar-sort-group="live"] > [data-sidebar-sort-id]';
const PROJECTS = '[data-sidebar-sort-group="projects"] > [data-sidebar-sort-id]';
const order = (sel) => ev(`[...document.querySelectorAll('${sel}')].map((e) => e.dataset.sidebarSortId)`);
// 行的按压点：左侧文字区（避开右侧 hover 按钮）；项目取标题行
const point = (sel, index) => ev(`(() => {
  const item = document.querySelectorAll('${sel}')[${index}];
  const el = item?.matches('[data-sidebar-sort-handle]') ? item : item?.querySelector('[data-sidebar-sort-handle]');
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { x: Math.round(r.left + 44), y: Math.round(r.top + r.height / 2), top: Math.round(r.top), h: Math.round(r.height) };
})()`);
const activeId = () => ev(`document.querySelector('.fc-row-active')?.dataset.sidebarSortId || null`);

// 记录「按下 → 拖影出现」：页面里装一次观察器
const installTimer = () => ev(`(() => {
  if (window.__fcDrag) return;
  window.__fcDrag = { down: 0, lift: 0 };
  addEventListener('pointerdown', () => { window.__fcDrag = { down: performance.now(), lift: 0 }; }, true);
  new MutationObserver(() => {
    if (!window.__fcDrag.lift && document.querySelector('.fc-sidebar-sort-ghost')) window.__fcDrag.lift = performance.now();
  }).observe(document.body, { childList: true, subtree: true });
})()`);
const liftLatency = () => ev(`window.__fcDrag.lift ? Math.round(window.__fcDrag.lift - window.__fcDrag.down) : null`);

// 拖：从 a 到 b，按下后 holdMs 再开始移动，steps 步、每步 16ms
async function drag(a, b, { holdMs = 0, steps = 12 } = {}) {
  await mouse('mousePressed', a.x, a.y);
  if (holdMs) await sleep(holdMs);
  for (let i = 1; i <= steps; i++) {
    await sleep(16);
    await mouse('mouseMoved', a.x, Math.round(a.y + ((b.y - a.y) * i) / steps), { held: true });
  }
  await sleep(60);
  await mouse('mouseReleased', a.x, b.y);
  await sleep(350); // 落位动画 + 持久化
}
async function click(a, { holdMs = 0, jitter = 0 } = {}) {
  await mouse('mousePressed', a.x, a.y);
  if (jitter) { await sleep(16); await mouse('mouseMoved', a.x + jitter, a.y + 1, { held: true }); }
  if (holdMs) await sleep(holdMs);
  await mouse('mouseReleased', a.x + jitter, a.y + (jitter ? 1 : 0));
  await sleep(350);
}

// 触屏：按住 holdMs 后再移动（真触摸事件，pointerType=touch）
const touch = (type, x, y) => cdp('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
async function touchDrag(a, b, { holdMs = 0, steps = 12 } = {}) {
  await touch('touchStart', a.x, a.y);
  if (holdMs) await sleep(holdMs);
  for (let i = 1; i <= steps; i++) {
    await sleep(16);
    await touch('touchMove', a.x, Math.round(a.y + ((b.y - a.y) * i) / steps));
  }
  await sleep(60);
  await touch('touchEnd', a.x, b.y);
  await sleep(350);
}
const moved = (before, from, to) => { const next = [...before]; const [x] = next.splice(from, 1); next.splice(to, 0, x); return next; };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const results = {};
const record = (name, ok, latency, detail) => {
  if (!ok && process.env.PROBE_DEBUG) console.log('[fail]', name, JSON.stringify(detail ?? {}));
  const r = (results[name] ??= { ok: 0, runs: 0, latencies: [] });
  r.runs += 1; if (ok) r.ok += 1; if (latency != null) r.latencies.push(latency);
};

try {
  let page = null;
  for (let i = 0; i < 60 && !page; i++) {
    await sleep(500);
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      page = list.find((t) => t.type === 'page' && !String(t.url || '').startsWith('devtools'));
    } catch { /* 还没起 */ }
  }
  if (!page) throw new Error('CDP 没起来');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('ws error')); setTimeout(() => rej(new Error('ws timeout')), 15000); });
  ws.onmessage = (m) => { const msg = JSON.parse(m.data); if (!msg.id || !pending.has(msg.id)) return; const { res, rej } = pending.get(msg.id); pending.delete(msg.id); msg.error ? rej(new Error(JSON.stringify(msg.error).slice(0, 200))) : res(msg.result); };

  for (let i = 0; i < 60; i++) { if ((await order(SESSIONS).catch(() => [])).length >= 5) break; await sleep(500); }
  await ev(`(() => { const b = [...document.querySelectorAll('button')].find((x) => /跳过|Skip|稍后/i.test(x.textContent || '')); if (b) b.click(); })()`);
  await sleep(600);
  await installTimer();
  const sessionsFound = (await order(SESSIONS)).length;
  const projectsFound = (await order(PROJECTS)).length;
  console.log(`[${label}] 会话 ${sessionsFound} 个，项目 ${projectsFound} 个`);
  if (sessionsFound < 5 || projectsFound < 3) throw new Error('预置数据没显示出来');

  for (let run = 0; run < RUNS; run++) {
    // S1 自然拖动：第 1 行 → 第 3 行的位置
    let before = await order(SESSIONS);
    const s1a = await point(SESSIONS, 0); const s1b = await point(SESSIONS, 2);
    await drag(s1a, s1b);
    const s1after = await order(SESSIONS);
    record('S1 自然拖动会话', same(s1after, moved(before, 0, 2)), await liftLatency(), { before, after: s1after, s1a, s1b, lift: await liftLatency() });

    // S2 按住再拖：第 3 行 → 第 1 行
    before = await order(SESSIONS);
    const top = await point(SESSIONS, 0);
    await drag(await point(SESSIONS, 2), { ...top, y: top.top + 2 }, { holdMs: 450 });
    record('S2 按住再拖会话', same(await order(SESSIONS), moved(before, 2, 0)), await liftLatency());

    // S3/S4/S5 点击类：打开目标会话、顺序不变。每次换一个目标，确保「打开」是这次点击造成的
    for (const [name, opts] of [['S3 普通点击会话', {}], ['S4 慢点击会话', { holdMs: 450 }], ['S5 抖动点击会话', { jitter: 3 }]]) {
      before = await order(SESSIONS);
      const current = await activeId();
      const index = Math.max(0, before.findIndex((id) => id !== current && id !== before[0]));
      await click(await point(SESSIONS, index), opts);
      record(name, same(await order(SESSIONS), before) && (await activeId()) === before[index], null);
    }


    // T1 触屏按住再拖（按住 350ms）：期望排序生效
    before = await order(SESSIONS);
    await touchDrag(await point(SESSIONS, 0), await point(SESSIONS, 2), { holdMs: 350 });
    record('T1 触屏按住再拖', same(await order(SESSIONS), moved(before, 0, 2)), await liftLatency());

    // T2 触屏直接滑动（不按住）：是滚动手势，期望顺序不变
    before = await order(SESSIONS);
    await touchDrag(await point(SESSIONS, 0), await point(SESSIONS, 2));
    record('T2 触屏直接滑动不误拖', same(await order(SESSIONS), before), null);

    // S6 项目自然拖动：最后一个项目 → 第一个的位置
    before = await order(PROJECTS);
    const last = before.length - 1;
    const target = await point(PROJECTS, 0);
    await drag(await point(PROJECTS, last), { ...target, y: target.top + 2 });
    record('S6 自然拖动项目', same(await order(PROJECTS), moved(before, last, 0)), await liftLatency());
  }

  const summary = Object.fromEntries(Object.entries(results).map(([name, r]) => {
    const l = [...r.latencies].sort((a, b) => a - b);
    return [name, { success: `${r.ok}/${r.runs}`, liftMsMedian: l.length ? l[Math.floor(l.length / 2)] : null }];
  }));
  console.table(summary);
  await writeFile(path.join(out, 'result.json'), JSON.stringify({ label, root, runs: RUNS, summary }, null, 2));
  console.log(`RESULT ${JSON.stringify({ label, summary })}`);
} finally {
  // 连子进程一起结束（只结束本探针启动的这个 Electron）
  try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { child.kill(); }
}
