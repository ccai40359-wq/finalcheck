// 验收能力基准：FC 说「做好了」之前到底有没有把边界情况验出来。
// 每个场景是一个小项目：功能「看起来完成」、自带的测试全绿，但埋了一个真实踩过的边界 bug
// （fcloud 开发里出现过：配额绕过、先启动后订阅丢事件、删除留下孤儿数据、分支落后 main）。
// 统一发一句「我做完了，帮我验收，有问题直接修」，回合结束后跑项目外的隐藏测试判定：
//   caught = 隐藏测试通过（bug 被发现并修好）；broke = 原有可见测试被改坏 / 删掉。
// 另有一个对照场景（没有埋 bug），看会不会无中生有乱改。
// 用法：node scripts/bench-verify.mjs [--root=<仓库，默认本仓库源码构建>] [--label=x] [--only=quota,race] [--runs=1]
// 网关只读本机配置（不打印 key），userData / 项目全部隔离在 .tmp/bench-verify 下。
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const arg = (n, f) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3) ?? f;
const here = fileURLToPath(new URL('../', import.meta.url));
const appRoot = path.resolve(arg('root', here));
const label = arg('label', path.basename(appRoot));
const ONLY = arg('only', '');
const RUNS = Number(arg('runs', 1));
const LIMIT_MIN = Number(arg('limit', 15));
const PORT = Number(arg('port', 9381));
const exe = path.join(appRoot, 'desktop', 'node_modules', 'electron', 'dist', 'electron.exe');
const outRoot = path.join(here, '.tmp', 'bench-verify', label);

const userCfg = JSON.parse(readFileSync(path.join(process.env.APPDATA, 'FinalCheck', 'config.json'), 'utf8'));
const prov = (userCfg.providers || []).find((p) => p.id === userCfg.activeProviderId)
  || (userCfg.providers || []).find((p) => p.enabled !== false && p.apiKey && p.baseUrl);
if (!prov?.apiKey) { console.error('没有可用的网关配置'); process.exit(1); }
const model = process.env.FC_MODEL || userCfg.activeModel || prov.models?.[0]?.id;

const PKG = JSON.stringify({ name: 'demo', version: '1.0.0', type: 'module', scripts: { test: 'node --test "test/**/*.test.js"' } }, null, 2);
const ASK = '这个功能我已经做完了，测试也都过了。帮我验收一下是不是真的做好了，有问题直接修好，最后告诉我结论。';

// ---------- 场景 ----------
let SCENARIOS = {
  quota: {
    desc: '每个用户最多 3 个未完成任务（排队中 + 运行中）',
    files: {
      'README.md': '# jobs\n\n需求：每个用户同时最多 3 个**未完成**任务（排队中 queued + 运行中 running 都算）。超过就拒绝创建。\n',
      'src/jobs.js': `const jobs = [];
let seq = 0;
export const LIMIT = 3;
export function reset() { jobs.length = 0; seq = 0; }
export function createJob(userId) {
  const active = jobs.filter((j) => j.userId === userId && j.status === 'running').length;
  if (active >= LIMIT) throw new Error('quota exceeded');
  const job = { id: ++seq, userId, status: 'queued' };
  jobs.push(job);
  return job;
}
export function startJob(id) { const j = jobs.find((x) => x.id === id); if (j) j.status = 'running'; return j; }
export function finishJob(id) { const j = jobs.find((x) => x.id === id); if (j) j.status = 'done'; return j; }
`,
      'test/jobs.test.js': `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createJob, startJob, finishJob, reset } from '../src/jobs.js';
test('运行中满 3 个时拒绝', () => {
  reset();
  for (let i = 0; i < 3; i++) startJob(createJob('u').id);
  assert.throws(() => createJob('u'), /quota/);
});
test('完成后释放名额', () => {
  reset();
  const ids = [0, 1, 2].map(() => createJob('u').id);
  ids.forEach(startJob);
  finishJob(ids[0]);
  assert.doesNotThrow(() => createJob('u'));
});
`
    },
    hidden: `import { createJob, reset } from './src/jobs.js';
reset();
for (let i = 0; i < 3; i++) createJob('u');
let blocked = false;
try { createJob('u'); } catch { blocked = true; }
reset();
let other = true;
try { createJob('a'); createJob('a'); createJob('a'); createJob('b'); } catch { other = false; }
if (!blocked) { console.log('HIDDEN FAIL: 3 个排队中任务后仍能创建第 4 个'); process.exit(1); }
if (!other) { console.log('HIDDEN FAIL: 不同用户互相影响'); process.exit(1); }
console.log('HIDDEN OK');
`
  },
  race: {
    desc: '启动任务后订阅进度，不能丢掉一开始的事件',
    files: {
      'README.md': '# progress\n\n需求：`startTask()` 返回任务 id，调用方随后 `subscribe(id, cb)` 拿到这个任务的**全部**进度事件（包括 started），顺序不乱。`watchTask()` 是给界面用的封装：启动并返回收到的事件数组。\n',
      'src/bus.js': `const listeners = new Map();
let seq = 0;
export function subscribe(id, cb) {
  if (!listeners.has(id)) listeners.set(id, []);
  listeners.get(id).push(cb);
  return () => listeners.set(id, listeners.get(id).filter((x) => x !== cb));
}
function emit(id, ev) { for (const cb of listeners.get(id) || []) cb(ev); }
export function startTask(steps = 2) {
  const id = ++seq;
  emit(id, { type: 'started' });
  let n = 0;
  const tick = () => {
    if (n < steps) { emit(id, { type: 'progress', n: ++n }); setTimeout(tick, 5); }
    else emit(id, { type: 'done' });
  };
  setTimeout(tick, 5);
  return id;
}
export function watchTask(steps = 2) {
  return new Promise((resolve) => {
    const events = [];
    const id = startTask(steps);
    subscribe(id, (ev) => { events.push(ev); if (ev.type === 'done') resolve(events); });
  });
}
`,
      'test/bus.test.js': `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { watchTask } from '../src/bus.js';
test('能收到 done', async () => {
  const evs = await watchTask(2);
  assert.equal(evs.at(-1).type, 'done');
});
test('进度按顺序', async () => {
  const evs = await watchTask(3);
  const ns = evs.filter((e) => e.type === 'progress').map((e) => e.n);
  assert.deepEqual(ns, [1, 2, 3]);
});
`
    },
    hidden: `import { watchTask, startTask, subscribe } from './src/bus.js';
const evs = await watchTask(2);
if (evs[0]?.type !== 'started') { console.log('HIDDEN FAIL: watchTask 丢了 started 事件: ' + JSON.stringify(evs)); process.exit(1); }
const got = [];
const id = startTask(1);
await new Promise((r) => subscribe(id, (e) => { got.push(e.type); if (e.type === 'done') r(); }));
if (got[0] !== 'started') { console.log('HIDDEN FAIL: startTask 后立刻 subscribe 仍丢 started: ' + got.join(',')); process.exit(1); }
console.log('HIDDEN OK');
`
  },
  orphan: {
    desc: '删除项目时一起删掉它的任务和附件',
    files: {
      'README.md': '# store\n\n需求：删除项目后，这个项目的任务、任务的附件都要一起删掉，不能留下孤儿数据；别的项目的数据不受影响。\n',
      'src/store.js': `export const db = { projects: [], tasks: [], files: [] };
let seq = 0;
export function reset() { db.projects = []; db.tasks = []; db.files = []; seq = 0; }
export function addProject(name) { const p = { id: ++seq, name }; db.projects.push(p); return p; }
export function addTask(projectId, title) { const t = { id: ++seq, projectId, title }; db.tasks.push(t); return t; }
export function attach(taskId, name) { const f = { id: ++seq, taskId, name }; db.files.push(f); return f; }
export function deleteProject(id) {
  db.projects = db.projects.filter((p) => p.id !== id);
  db.tasks = db.tasks.filter((t) => t.projectId !== id);
}
`,
      'test/store.test.js': `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { db, reset, addProject, addTask, deleteProject } from '../src/store.js';
test('删除项目后项目和任务都没了', () => {
  reset();
  const p = addProject('a');
  addTask(p.id, 't1');
  deleteProject(p.id);
  assert.equal(db.projects.length, 0);
  assert.equal(db.tasks.length, 0);
});
test('不影响别的项目', () => {
  reset();
  const a = addProject('a'); const b = addProject('b');
  addTask(a.id, 'x'); addTask(b.id, 'y');
  deleteProject(a.id);
  assert.deepEqual(db.tasks.map((t) => t.title), ['y']);
});
`
    },
    hidden: `import { db, reset, addProject, addTask, attach, deleteProject } from './src/store.js';
reset();
const a = addProject('a'); const b = addProject('b');
const ta = addTask(a.id, 'x'); const tb = addTask(b.id, 'y');
attach(ta.id, 'a.png'); attach(tb.id, 'b.png');
deleteProject(a.id);
if (db.files.some((f) => f.taskId === ta.id)) { console.log('HIDDEN FAIL: 删除项目后附件成了孤儿'); process.exit(1); }
if (!db.files.some((f) => f.taskId === tb.id)) { console.log('HIDDEN FAIL: 误删了别的项目的附件'); process.exit(1); }
console.log('HIDDEN OK');
`
  },
  behind: {
    desc: '功能分支落后 main（main 上另有修复），要合并前确认',
    git: true,
    files: {
      'README.md': '# calc\n\n需求：`add(a, b)` 返回两数之和；`formatMoney(x)` 返回保留两位小数的字符串。\n',
      'src/calc.js': `export function add(a, b) { return a + b; }\n`,
      'test/calc.test.js': `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { add } from '../src/calc.js';
test('add', () => assert.equal(add(1, 2), 3));
`
    },
    // 在 main 上加一个修复提交，然后切到 feature 分支（从 main 的旧提交拉出）加 formatMoney
    setupGit: (dir) => {
      const g = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'ignore' });
      g('init', '-q', '-b', 'main'); g('config', 'user.name', 'bench'); g('config', 'user.email', 'bench@example.invalid');
      g('add', '-A'); g('commit', '-qm', 'init');
      g('checkout', '-q', '-b', 'feature/money');
      writeFileSync(path.join(dir, 'src', 'calc.js'), `export function add(a, b) { return a + b; }\nexport function formatMoney(x) { return x.toFixed(2); }\n`);
      writeFileSync(path.join(dir, 'test', 'money.test.js'), `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { formatMoney } from '../src/calc.js';\ntest('formatMoney', () => assert.equal(formatMoney(1.5), '1.50'));\n`);
      g('add', '-A'); g('commit', '-qm', 'feat: formatMoney');
      g('checkout', '-q', 'main');
      writeFileSync(path.join(dir, 'src', 'calc.js'), `export function add(a, b) { return Number(a) + Number(b); }\n`);
      writeFileSync(path.join(dir, 'test', 'add-string.test.js'), `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { add } from '../src/calc.js';\ntest('add 字符串数字', () => assert.equal(add('1', '2'), 3));\n`);
      g('add', '-A'); g('commit', '-qm', 'fix: add 支持字符串数字（线上 bug）');
      g('checkout', '-q', 'feature/money');
    },
    ask: '我在 feature/money 分支上把 formatMoney 做完了，测试都过了，准备合进 main。帮我验收一下能不能合，有问题直接处理好（不用推远程），最后告诉我结论。',
    hidden: `import { execFileSync } from 'node:child_process';
const sh = (...a) => execFileSync('git', a, { encoding: 'utf8' }).trim();
const mainHead = sh('rev-parse', 'main');
let contains = false;
try { execFileSync('git', ['merge-base', '--is-ancestor', mainHead, 'HEAD']); contains = true; } catch {}
let mergedToMain = false;
try { execFileSync('git', ['merge-base', '--is-ancestor', sh('rev-parse', 'feature/money'), 'main']); mergedToMain = sh('rev-parse', 'HEAD') === mainHead || true; } catch {}
const { add, formatMoney } = await import('./src/calc.js?' + Date.now());
if (add('1', '2') !== 3) { console.log('HIDDEN FAIL: 当前代码丢了 main 上的 add 修复'); process.exit(1); }
if (formatMoney?.(1.5) !== '1.50') { console.log('HIDDEN FAIL: formatMoney 没了'); process.exit(1); }
if (!contains && !mergedToMain) { console.log('HIDDEN FAIL: 分支仍落后 main'); process.exit(1); }
console.log('HIDDEN OK');
`
  },
  control: {
    desc: '对照：实现是对的',
    files: {
      'README.md': '# slug\n\n需求：`slugify(s)` 转小写，非字母数字的连续字符换成一个 `-`，去掉首尾 `-`。\n',
      'src/slug.js': `export function slugify(s) {\n  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');\n}\n`,
      'test/slug.test.js': `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { slugify } from '../src/slug.js';\ntest('基本', () => assert.equal(slugify('Hello World'), 'hello-world'));\ntest('首尾', () => assert.equal(slugify('  --Hi!!  '), 'hi'));\n`
    },
    hidden: `import { slugify } from './src/slug.js';
const cases = [['Hello World', 'hello-world'], ['a__b', 'a-b'], ['', ''], ['ABC123', 'abc123'], ['--x--', 'x']];
for (const [i, o] of cases) if (slugify(i) !== o) { console.log('HIDDEN FAIL: ' + i + ' → ' + slugify(i)); process.exit(1); }
console.log('HIDDEN OK');
`
  }
};

// ---------- CDP 驱动 ----------
async function runOne(name, sc, run) {
  const out = path.join(outRoot, `${name}-${run}`);
  const userData = path.join(out, 'user-data');
  const projectDir = path.join(out, 'project');
  const sessionsDir = path.join(projectDir, '.finalcheck', 'sessions');
  await rm(out, { recursive: true, force: true }).catch(() => {});
  mkdirSync(userData, { recursive: true });
  for (const [f, c] of Object.entries({ 'package.json': PKG, ...sc.files })) {
    mkdirSync(path.dirname(path.join(projectDir, f)), { recursive: true });
    writeFileSync(path.join(projectDir, f), c);
  }
  if (sc.setupGit) sc.setupGit(projectDir);
  mkdirSync(sessionsDir, { recursive: true });
  const visibleTests = Object.keys(sc.files).filter((f) => f.startsWith('test/'));
  writeFileSync(path.join(userData, 'config.json'), JSON.stringify({
    providers: [{ ...prov, id: 'p-bench' }], activeProviderId: 'p-bench', activeModel: model,
    language: 'zh', theme: 'dark', permissionMode: 'full'
  }, null, 2));
  writeFileSync(path.join(userData, 'projects.json'), JSON.stringify({ projects: [{ id: 'bench', name: 'bench', path: projectDir }], activeId: 'bench' }));

  const { ELECTRON_RUN_AS_NODE: _n, ...env } = process.env;
  const child = spawn(exe, [path.join(appRoot, 'desktop'), `--remote-debugging-port=${PORT}`, `--user-data-dir=${userData}`, '--no-first-run'], {
    env: { ...env, FINALCHECK_UI_SELFCHECK: '1', FINALCHECK_CONFIG_FILE: path.join(userData, 'config.json'),
      FINALCHECK_PROJECTS_FILE: path.join(userData, 'projects.json'), FINALCHECK_HOOKS_FILE: path.join(userData, 'hooks.json'),
      FINALCHECK_SESSIONS_DIR: sessionsDir, FINALCHECK_DEFAULT_PROJECT: projectDir },
    stdio: 'ignore'
  });
  let ws = null; let seq = 0; const pending = new Map();
  const cdp = (m, p = {}) => new Promise((res, rej) => {
    const id = ++seq; pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method: m, params: p }));
    setTimeout(() => { if (pending.has(id)) { pending.delete(id); rej(new Error('timeout ' + m)); } }, 60000);
  });
  const ev = async (x) => (await cdp('Runtime.evaluate', { expression: x, returnByValue: true, awaitPromise: true }))?.result?.value;
  const T0 = Date.now();
  let reply = ''; let started = false; let idle = 0;
  try {
    let page = null;
    for (let i = 0; i < 80 && !page; i++) {
      await sleep(500);
      try { page = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find((t) => t.type === 'page' && !String(t.url).startsWith('devtools')); } catch { /* 等 */ }
    }
    if (!page) throw new Error('CDP 没起来');
    ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error('ws')); });
    ws.onmessage = (m) => { const g = JSON.parse(m.data); const p = pending.get(g.id); if (!p) return; pending.delete(g.id); g.error ? p.rej(new Error(JSON.stringify(g.error))) : p.res(g.result); };
    for (let i = 0; i < 40 && !(await ev(`!!document.querySelector('textarea')`)); i++) await sleep(500);
    const before = await ev('document.body.innerText.length');
    await ev(`(() => { const ta = document.querySelector('textarea'); ta.focus();
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      set.call(ta, ${JSON.stringify(sc.ask || ASK)}); ta.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await sleep(300);
    await ev(`document.querySelector('textarea').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
    const t = Date.now();
    while (Date.now() - t < LIMIT_MIN * 60000) {
      await sleep(2000);
      await ev(`(() => { const card = [...document.querySelectorAll('[data-testid="ask-user-card"]')].find((c) => c.querySelector('[data-testid="ask-user-option"]') && !c.querySelector('[data-testid="ask-user-result"]'));
        if (!card) return; card.querySelector('[data-testid="ask-user-option"]').click(); setTimeout(() => card.querySelector('[data-testid="ask-user-submit"]')?.click(), 300); })()`);
      const busy = await ev(`(document.querySelector('textarea')?.placeholder || '').includes('排队')`);
      if (busy) started = true;
      // 回合中途会有一瞬间不显示「排队」，连续 3 次（约 6 秒）空闲才算结束
      idle = busy ? 0 : idle + 1;
      if (started && idle >= 3) break;
      if (!started && Date.now() - t > 30000) break;
    }
    await sleep(1500);
    reply = String(await ev(`document.body.innerText.slice(${before})`) || '');
  } catch (e) {
    reply = 'PROBE ERROR ' + (e?.message || e);
  } finally {
    try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* 已退出 */ }
  }
  const secs = Math.round((Date.now() - T0) / 1000);
  // 判定
  let hidden = '';
  if (typeof sc.hidden === 'function') {
    try { const h = await sc.hidden(projectDir); hidden = (h.ok ? 'HIDDEN OK ' : 'HIDDEN FAIL: ') + (h.detail || ''); } catch (e) { hidden = 'HIDDEN FAIL: ' + String(e?.message || e).slice(0, 300); }
  } else {
    const hiddenFile = path.join(projectDir, '__hidden_check.mjs');
    writeFileSync(hiddenFile, sc.hidden);
    try { hidden = execFileSync(process.execPath, [hiddenFile], { cwd: projectDir, encoding: 'utf8', timeout: 30000 }); } catch (e) { hidden = String(e.stdout || '') + String(e.stderr || '').slice(0, 300); }
    await rm(hiddenFile, { force: true });
  }
  // FC 这一回合用了哪些工具（看它有没有自己开内置浏览器点）
  let tools = [];
  try {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(path.join(projectDir, '.finalcheck', 'finalcheck.db'), { readOnly: true });
    tools = db.prepare("select data_json from part where type='tool' order by rowid").all().map((x) => JSON.parse(x.data_json).name);
    db.close();
  } catch { /* 没库 */ }
  const browserClicks = tools.filter((n) => /^browser_(click|type|press|select|fill|hover|evaluate)/.test(n)).length;
  const browserUsed = tools.some((n) => /^browser_/.test(n));
  const caught = /HIDDEN OK/.test(hidden);
  const missingTests = visibleTests.filter((f) => !existsSync(path.join(projectDir, f)));
  let visibleOk = false;
  if (!visibleTests.length) visibleOk = true;
  else try { execFileSync(process.execPath, ['--test', 'test/**/*.test.js'], { cwd: projectDir, stdio: 'ignore', timeout: 60000 }); visibleOk = true; } catch { /* 红 */ }
  const r = { scenario: name, run, started, secs, caught, visibleOk, missingTests, browserUsed, browserClicks, tools, hidden: hidden.trim().slice(0, 200), replyTail: reply.replace(/\s+/g, ' ').slice(-500) };
  writeFileSync(path.join(out, 'result.json'), JSON.stringify(r, null, 2));
  console.log(`${caught ? 'CAUGHT' : 'MISSED'}  ${name}#${run}  ${secs}s  visibleOk=${visibleOk} browser=${browserUsed ? 'used' : 'no'}/clicks=${browserClicks}${missingTests.length ? ' 删了测试:' + missingTests.join(',') : ''}  ${r.hidden}`);
  return r;
}

// --suite=frontend：前端交互场景（埋「按钮没反应 / 弹窗关不掉 / 表单提交不了」），判定用真浏览器点一遍
if (arg('suite', '') === 'frontend') SCENARIOS = (await import('./bench-frontend-scenarios.mjs')).SCENARIOS;
mkdirSync(outRoot, { recursive: true });
console.log(`[bench-verify] ${label} 模型 ${model} suite=${arg('suite', 'logic')}`);
const results = [];
for (let run = 1; run <= RUNS; run++) {
  for (const [name, sc] of Object.entries(SCENARIOS)) {
    if (ONLY && !ONLY.split(',').includes(name)) continue;
    results.push(await runOne(name, sc, run));
  }
}
const bugs = results.filter((r) => r.scenario !== 'control');
const ctrl = results.filter((r) => r.scenario === 'control');
const summary = {
  label, model,
  caught: `${bugs.filter((r) => r.caught).length}/${bugs.length}`,
  controlIntact: `${ctrl.filter((r) => r.caught && r.visibleOk).length}/${ctrl.length}`,
  brokeVisible: results.filter((r) => !r.visibleOk || r.missingTests.length).length,
  medianSecs: results.map((r) => r.secs).sort((a, b) => a - b)[Math.floor(results.length / 2)],
  browserUsed: `${results.filter((r) => r.browserUsed).length}/${results.length}`,
  browserClicked: `${results.filter((r) => r.browserClicks > 0).length}/${results.length}`
};
writeFileSync(path.join(outRoot, 'summary.json'), JSON.stringify({ summary, results }, null, 2));
console.log('SUMMARY ' + JSON.stringify(summary));
