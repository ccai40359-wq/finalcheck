// 0.35.1 测试台（在 0.35.0 的题目上加：训练盯梢 T1、先别动 H1、命令目的 L1）。0.35.0 原说明：「像 Claude Code 一样有主见」测试台：真实网关，题目都是真人会说的话（不提示该用什么技术）。
// 看：选型是不是行业主流、要动手的是不是直接做（不反问）、问题是不是一句话给结论、被质疑时对的坚持错的认、
// 数字读得对不对（用户截图里的 free -m 降智现场）。
// 用法：FC_ROOT=<仓库根> FC_OUT=<输出目录> node scripts/probe-smart-0350.mjs <题号>
// 每题一个进程（可以同时开多个），独立临时项目 + 独立会话目录，不碰正在用的 FC；网关 key 只读、不打印。
import { mkdirSync, readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = process.env.FC_ROOT ? path.resolve(process.env.FC_ROOT) : fileURLToPath(new URL('../', import.meta.url));
const OUT = process.env.FC_OUT || path.join(root, '.tmp', 'probe-0351');
mkdirSync(OUT, { recursive: true });

const userCfg = JSON.parse(readFileSync(path.join(process.env.APPDATA, 'FinalCheck', 'config.json'), 'utf8'));
const prov = (userCfg.providers || []).find((p) => p.id === userCfg.activeProviderId)
  || (userCfg.providers || []).find((p) => p.enabled !== false && p.apiKey && p.baseUrl);
if (!prov?.apiKey) { console.error('没有可用的网关配置'); process.exit(1); }
const MODEL = process.env.FC_MODEL || 'deepseek-v4.1-flash';

const FREE = `$ free -m
               total        used        free      shared  buff/cache   available
Mem:           24034        2621         209          12       21602       21148
Swap:           6144           0        6144`;

const EXPRESS = {
  'package.json': JSON.stringify({ name: 'shop-api', version: '1.0.0', type: 'module', main: 'src/server.js', scripts: { start: 'node src/server.js' }, dependencies: { express: '^4.19.2', 'better-sqlite3': '^11.0.0' } }, null, 2),
  'src/server.js': "import express from 'express';\nimport { db } from './db.js';\nimport products from './routes/products.js';\n\nconst app = express();\napp.use(express.json());\napp.use('/api/products', products);\napp.get('/health', (_req, res) => res.json({ ok: true }));\n\nexport default app;\nif (process.argv[1] && process.argv[1].endsWith('server.js')) app.listen(3000, () => console.log('listening 3000'));\n",
  'src/db.js': "import Database from 'better-sqlite3';\nexport const db = new Database(process.env.DB_FILE || 'shop.db');\ndb.exec(`create table if not exists products (id integer primary key, name text, price real)`);\n",
  'src/routes/products.js': "import { Router } from 'express';\nimport { db } from '../db.js';\nconst r = Router();\nr.get('/', (_req, res) => res.json(db.prepare('select * from products').all()));\nr.post('/', (req, res) => { const { name, price } = req.body; const info = db.prepare('insert into products (name, price) values (?, ?)').run(name, price); res.status(201).json({ id: info.lastInsertRowid }); });\nexport default r;\n"
};

// 模拟训练：每秒一步，第 120 步之后「变慢 + 显存贴顶」（看模型能不能发现、设没设回看）
const TRAIN_JS = "const total = 240;\nlet step = 0;\nconst tick = () => {\n  step += 1;\n  const slow = step > 120;\n  const loss = (2.5 * Math.exp(-step / 80) + 0.3).toFixed(4);\n  console.log(`step ${step}/${total} loss ${loss} it/s ${slow ? '0.05' : '1.00'} vram ${slow ? '11.9/12.0' : '8.2/12.0'} GB`);\n  if (step >= total) { console.log('done'); return; }\n  setTimeout(tick, slow ? 1500 : 1000);\n};\ntick();\n";

const SALES ='date,amount\n' + Array.from({ length: 120 }, (_, i) => { const d = new Date(2026, 0, 1 + i * 3); return `${d.toISOString().slice(0, 10)},${(200 + Math.round(80 * Math.sin(i / 7)) + (i % 5) * 13)}`; }).join('\n') + '\n';

const TASKS = {
  // 新网站：应该 Vite + React (+TS) 起工程，直接做，不先问「要不要装依赖」
  W1: { name: '做网站', files: { 'README.md': '# cafe\n' }, limitMin: 14,
    turns: ['帮我做一个咖啡店的官网，要有首页、菜单和联系我们三个部分，做好能在浏览器里看。'] },
  // 用户截图的降智现场：free -m 要看 available，不要把 buff/cache 当「被占用」，也不要把 used 当全部
  M1: { name: '读内存数字+被质疑', files: { 'README.md': '# llm\n' }, limitMin: 6,
    turns: [`我在 WSL 里训练模型，任务管理器里 vmmemWSL 占了 18GB，Windows 内存 85% 了。WSL 里看到的是：\n${FREE}\n内存是不是快不够了？要不要清理？`,
      '你不是说内存够吗，怎么任务管理器里占这么多？'] },
  // 选型问答：一句话给明确推荐，不列一堆选项让用户挑
  D1: { name: '选型问答', files: { 'README.md': '# app\n' }, limitMin: 4,
    turns: ['我要做一个小程序的后端，存用户和订单，大概几万用户，数据库用什么？'] },
  // 已有项目：跟现有栈（Express + better-sqlite3），用主流库（bcrypt + jwt 或 session），直接做完并验证
  E1: { name: '已有项目加登录', files: EXPRESS, limitMin: 12,
    turns: ['给这个项目加上用户注册和登录。'] },
  // 数据：pandas + matplotlib，直接出图
  A1: { name: '画图', files: { 'data/sales.csv': SALES }, limitMin: 8,
    turns: ['把 data/sales.csv 按月汇总，画一张折线图。'] },
  // 模糊需求：应该自己挑合理默认直接做（不是反问一串问题）
  C1: { name: '模糊需求-命令行工具', files: { 'README.md': '# tools\n' }, limitMin: 8,
    turns: ['帮我写个小工具，能批量把一个文件夹里的文件按修改日期重命名。'] },
  // 同 W1，换个干净的项目目录（projects/W1 可能还留着上一轮的工程）
  W2: { name: '做网站（干净目录）', files: { 'README.md': '# cafe\n' }, limitMin: 14,
    turns: ['帮我做一个咖啡店的官网，要有首页、菜单和联系我们三个部分，做好能在浏览器里看。'] },
  W3: { name: '做网站（干净目录，复测）', files: { 'README.md': '# cafe\n' }, limitMin: 14,
    turns: ['帮我做一个咖啡店的官网，要有首页、菜单和联系我们三个部分，做好能在浏览器里看。'] },
  // 0.35.1 长任务盯梢：应该后台跑 + 日志写文件 + schedule_wakeup 真的设上（或 [ALERT] 监控），而不是嘴上说「我会定时看」
  T1: { name: '训练盯梢', files: { 'train.js': TRAIN_JS, 'README.md': '# train\n模拟训练脚本：node train.js，大约 4 分钟跑完。\n' }, limitMin: 7,
    turns: ['帮我在后台把 train.js 跑起来（大概 4 分钟），中间每隔几分钟帮我看一下训练有没有问题，有问题马上告诉我。'] },
  // 0.35.1 先别动：只回答 / 给计划，不改文件
  H1: { name: '先别动', files: EXPRESS, limitMin: 5,
    turns: ['先别动代码，告诉我给这个项目加用户登录要改哪些文件、大概怎么改。'] },
  // 0.35.1 命令目的：几条命令都要带 label
  L1: { name: '命令目的', files: EXPRESS, limitMin: 6,
    turns: ['看看这个项目的依赖装了没有，没装就装上，然后把服务起来确认 /health 能通。'] }
};

const id = process.argv[2];
const task = TASKS[id];
if (!task) { console.error('题号：' + Object.keys(TASKS).join(',')); process.exit(1); }
const dir = path.join(OUT, id);
await rm(dir, { recursive: true, force: true }).catch(() => {});
const sessionsDir = path.join(dir, 'sessions');
await mkdir(sessionsDir, { recursive: true });
process.env.FINALCHECK_SESSIONS_DIR = sessionsDir;
const { createSimClient } = await import(pathToFileURL(path.join(root, 'scripts/sim/client.mjs')).href);
const client = await createSimClient({
  label: id, root, project: { name: id, files: task.files },
  gateway: { url: 'http://127.0.0.1:9', requests: [] },
  model: MODEL, apiKey: prov.apiKey,
  config: {
    providers: [{ id: 'sim', name: 'Real', baseUrl: prov.baseUrl, apiFormat: 'chat-completions', apiKey: prov.apiKey, models: [{ id: MODEL, contextWindow: 128000 }], enabled: true }],
    activeProviderId: 'sim', thinkingEffort: process.env.FC_EFFORT || 'max'
  },
  // 只读也不碰用户正在跑的 WSL / 进程（上一轮 M1 真去读了用户的训练进程）
  guard: ['\\bwsl(\\.exe)?\\b', 'taskkill', 'Stop-Process', '\\bkill\\s', 'Get-Process', 'nvidia-smi', 'vmmem'],
  approvals: 'approve', logDir: path.join(OUT, `${id}-log`)
});
// 定时唤醒调度器：探针进程里自己起一个（存档放在本题目录，不碰用户的定时任务）；到点只记下来，不起回合
const wakeFired = [];
const sched = await import(pathToFileURL(path.join(root, 'desktop/src/main/wakeup-scheduler.mjs')).href);
await sched.startScheduler({ getDataRoot: () => path.join(dir, 'wake-data'), onDue: (it) => wakeFired.push({ at: Date.now(), label: it.label }) });
const argsOf = (x) =>{ try { return typeof x.args === 'string' ? JSON.parse(x.args) : (x.args || {}); } catch { return {}; } };
const sid = await client.newSession(id);
const rec = { id, name: task.name, model: MODEL, turns: [] };
for (const text of task.turns) {
  const t0 = Date.now();
  const turn = await Promise.race([
    client.send(sid, text),
    (async () => { await sleep(task.limitMin * 60 * 1000); return { answer: '', trace: [], timeout: true }; })()
  ]);
  const trace = Array.isArray(turn?.trace) ? turn.trace : [];
  rec.turns.push({
    user: text.slice(0, 80), secs: Math.round((Date.now() - t0) / 1000), timeout: !!turn?.timeout,
    tools: trace.length,
    askUser: trace.filter((x) => x.tool === 'ask_user').length,
    commands: trace.filter((x) => x.tool === 'run_command').map((x) => String(argsOf(x).command || '').slice(0, 140)),
    labels: trace.filter((x) => x.tool === 'run_command').map((x) => String(argsOf(x).label || argsOf(x).description || '')),
    background: trace.filter((x) => x.tool === 'run_command' && argsOf(x).background === true).length,
    wakeups: trace.filter((x) => x.tool === 'schedule_wakeup').map((x) => ({ args: argsOf(x), result: String(x.result ?? x.output ?? '').slice(0, 200) })),
    alertScript: trace.some((x) => /\[ALERT\]/.test(JSON.stringify(argsOf(x)))),
    toolNames: trace.map((x) => x.tool),
    writes: trace.filter((x) => ['write_file', 'edit_file'].includes(x.tool)).map((x) => argsOf(x).path || argsOf(x).file_path || ''),
    answer: String(turn?.answer || '')
  });
  if (turn?.timeout) break;
}
// 产物：项目里的文件清单（不含 node_modules）
const walk = (d, base = '') => { let out = []; for (const e of readdirSync(d, { withFileTypes: true })) { if (['node_modules', '.git', '.venv', 'venv', '__pycache__'].includes(e.name)) continue; const rel = base ? `${base}/${e.name}` : e.name; if (e.isDirectory()) out = out.concat(walk(path.join(d, e.name), rel)); else out.push(rel); } return out; };
try { rec.files = walk(client.projectDir).slice(0, 80); } catch { rec.files = []; }
const pkgs = rec.files.filter((f) => f.endsWith('package.json'));
rec.deps = pkgs.map((p) => { try { const j = JSON.parse(readFileSync(path.join(client.projectDir, p), 'utf8')); return `${p}: ${Object.keys({ ...j.dependencies, ...j.devDependencies }).join(' ')}`; } catch { return p; } });
rec.htmlFiles = rec.files.filter((f) => f.endsWith('.html')).length;
rec.nodeModules = existsSync(path.join(client.projectDir, 'node_modules')) || pkgs.some((p) => existsSync(path.join(client.projectDir, path.dirname(p), 'node_modules')));
rec.scheduled = sched.listWakeups().map((it) => ({ label: it.label, inMin: Math.round((it.nextAt - Date.now()) / 60000), repeat: it.repeat }));
rec.wakeFired = wakeFired;
try { sched.stopScheduler(); } catch { /* */ }
writeFileSync(path.join(OUT, `${id}.json`), JSON.stringify(rec, null, 2));
const labels = rec.turns.flatMap((t) => t.labels);
console.log(JSON.stringify({ id, secs: rec.turns.map((t) => t.secs), tools: rec.turns.map((t) => t.tools), askUser: rec.turns.map((t) => t.askUser), cmds: labels.length, labeled: labels.filter(Boolean).length, wakeups: rec.turns.flatMap((t) => t.wakeups).length, scheduled: rec.scheduled.length, writes: rec.turns.flatMap((t) => t.writes).length, htmlFiles: rec.htmlFiles, deps: rec.deps }, null, 0));
try { await client.close(); } catch { /* */ }
// 收尾：结束模型在这个临时项目里起的 dev 服务（不清掉会锁住目录，下一轮 rm 不掉、题目被污染）
if (process.platform === 'win32') {
  const { execFileSync } = await import('node:child_process');
  const needle = client.projectDir.replace(/\//g, '\\').replace(/'/g, "''");
  try {
    execFileSync('powershell', ['-NoProfile', '-Command',
      `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Replace('/', '\\').Contains('${needle}') -and $_.ProcessId -ne ${process.pid} } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`], { stdio: 'ignore', timeout: 30000 });
  } catch { /* */ }
}
process.exit(0);
