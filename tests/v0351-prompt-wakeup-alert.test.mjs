// 0.35.1：
//  ① 系统提示词按 Claude Code 的结构重写（分节原则；浏览器 / 桌面细则进工具说明；不写具体软件名、事故经过、版本号、日期）
//  ② 每条用户消息后的简短提醒（见 v0347-parallel-mobile 里的回合提醒测试）
//  ③ 工具目的字段：run_command 的 label 必填、浏览器 / 桌面动作的 action_summary 必填；读写搜不加；时间线显示目的
//  ④ 定时唤醒 schedule_wakeup + 后台命令 [ALERT] 行中途叫醒
//  ⑤ 底部滚动卡顿：「回到底部」按钮的显隐不再让 App 整树重渲染
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { getSystemPromptParts, AGENT_TOOLS_SCHEMA, SUBAGENT_TOOLS_SCHEMA } from '../desktop/src/main/agent-service.mjs';
import { createBgTaskManager, BG_ALERT_MAX } from '../desktop/src/main/bg-tasks.mjs';
import { createAgentTools } from '../desktop/src/main/agent-tools.mjs';
import { createFlag } from '../desktop/src/renderer/lib/flag-store.mjs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const schemaOf = (name) => AGENT_TOOLS_SCHEMA.find((x) => x.function.name === name)?.function;

/* ---------- ① 提示词 ---------- */

test('提示词：分节结构，不含具体软件名、事故经过、版本号和日期', async () => {
  for (const mode of ['dev', 'audit']) {
    const { base } = await getSystemPromptParts(mode);
    assert.ok((base.match(/^# /gm) || []).length >= 5, `${mode}：按主题分节（# 标题）`);
    assert.ok(!/微信/.test(base), `${mode}：不写具体软件名`);
    assert.ok(!/实测[：:]|E2E 实测|真机实测|事故/.test(base), `${mode}：不写事故 / 实测经过`);
    assert.ok(!/\b0\.\d{2}\.\d\b/.test(base), `${mode}：不写版本号`);
    assert.ok(!/20\d\d-\d\d-\d\d/.test(base), `${mode}：不写日期`);
    assert.ok(base.length < 6500, `${mode}：基础提示词控制在 6500 字以内（实际 ${base.length}）`);
  }
  const tools = JSON.stringify(AGENT_TOOLS_SCHEMA);
  assert.ok(!/微信/.test(tools), '工具说明也不写具体软件名');
});

test('提示词：dev 轨写进长训练硬规则和「真的设定时唤醒」', async () => {
  const { base } = await getSystemPromptParts('dev');
  assert.match(base, /用最长的样本先跑几步，测出显存峰值/);
  assert.match(base, /python -u 原样写进文件（不经管道、不过滤）/);
  assert.match(base, /Windows \/ WSL 上显存用量贴着上限不是「正好用满」而是故障/);
  assert.match(base, /schedule_wakeup 真的设定时唤醒——不设你不会自己醒来/);
  assert.match(base, /\[ALERT\] 开头的文字，系统会立刻叫醒你/);
});

test('提示词：看不了图时截图后的系统消息直接写明「自检到此为止」；dev 轨不主动建 AGENTS.md', async () => {
  const { appendToolImages } = await import('../desktop/src/main/agent-service.mjs');
  const convo = [];
  appendToolImages(convo, [{ images: [{ label: '首页' }], trace: { tool: 'capture_screenshot' } }], { vision: false });
  assert.match(convo[0].content, /视觉自检到此为止[\s\S]*不要写像素 \/ 几何 \/ 多宽度检测脚本代替眼睛/);
  const { base } = await getSystemPromptParts('dev');
  assert.match(base, /没有 AGENTS\.md 时不主动创建，除非用户要求/);
});

/* ---------- ③ 目的字段 ---------- */

test('目的字段：run_command 的 label 必填；浏览器 / 桌面动作 action_summary 必填；读写搜不加', () => {
  assert.deepEqual(schemaOf('run_command').parameters.required, ['command', 'label']);
  for (const name of ['computer_action', 'computer_sequence', 'browser_click', 'browser_type']) {
    const fn = schemaOf(name);
    assert.ok(fn, `${name} 存在`);
    assert.ok(fn.parameters.properties.action_summary, `${name} 有 action_summary`);
    assert.ok(fn.parameters.required.includes('action_summary'), `${name} 的 action_summary 必填`);
  }
  for (const name of ['read_file', 'edit_file', 'write_file', 'grep_code', 'glob_files', 'list_dir']) {
    const props = schemaOf(name)?.parameters?.properties || {};
    assert.ok(!props.label && !props.action_summary && !props.description, `${name} 不加目的字段`);
  }
  assert.ok(schemaOf('spawn_agent').parameters.required.includes('description'), 'spawn_agent 的 description 必填');
});

test('目的字段：时间线优先显示目的；后台任务也认 description 别名', () => {
  const tl = read('desktop/src/renderer/chat/ProcessTimeline.jsx');
  assert.match(tl, /const purpose = String\(a\.label \|\| a\.description \|\| ''\)\.trim\(\);/);
  assert.match(tl, /a\.action_summary/);
  assert.match(read('desktop/src/main/agent-tools.mjs'), /String\(args\?\.label \|\| args\?\.description \|\| ''\)/);
});

/* ---------- ④ 告警 / 定时唤醒 ---------- */

test('后台告警：[ALERT] 行立刻通知一次（连发合并），任务继续跑，结束时照常送完成通知', () => {
  const alerts = [];
  const m = createBgTaskManager({ onAlert: (x) => alerts.push(x.id) });
  const { id } = m.start({ sessionId: 's', kind: 'command', title: '训练监控' });
  m.append(id, 'step 10 loss 1.2\n[ALE');
  assert.equal(alerts.length, 0, '半行不算');
  m.append(id, 'RT] 显存 99%\n[ALERT] 速度掉到 1/50\nstep 11\n');
  assert.deepEqual(alerts, [id], '一阵连发只叫一次');
  assert.equal(m.hasUndelivered('s'), true);
  const got = m.takeUndelivered('s');
  assert.equal(got.length, 1);
  assert.equal(got[0].alert, true);
  assert.equal(got[0].status, 'running', '任务还在跑');
  assert.match(got[0].notice, /【后台任务告警】[\s\S]*\[ALERT\] 显存 99%[\s\S]*\[ALERT\] 速度掉到 1\/50/);
  assert.equal(m.hasUndelivered('s'), false, '送达后清空');
  m.append(id, '[ALERT] 又一次\n');
  assert.equal(alerts.length, 2, '送达之后的新告警再叫一次');
  m.finish(id, { status: 'done', exitCode: 0 });
  const end = m.takeUndelivered('s');
  assert.equal(end.length, 1);
  assert.match(end[0].notice, /【后台任务完成】[\s\S]*还没送达的告警行：\n\[ALERT\] 又一次/);
});

test('后台告警：只认命令任务、每个任务有上限、行首才算', () => {
  const alerts = [];
  const m = createBgTaskManager({ onAlert: (x) => alerts.push(x.id) });
  const agent = m.start({ sessionId: 's', kind: 'agent', title: '子代理' });
  m.append(agent.id, '[ALERT] x\n');
  assert.equal(alerts.length, 0, '子代理输出不算');
  const cmd = m.start({ sessionId: 's', kind: 'command', title: 'c' });
  m.append(cmd.id, 'note: [ALERT] 不在行首\n');
  assert.equal(alerts.length, 0, '不在行首不算');
  m.append(cmd.id, Array.from({ length: BG_ALERT_MAX + 10 }, (_, i) => `[ALERT] ${i}`).join('\n') + '\n');
  const got = m.takeUndelivered('s');
  const block = got[0].notice.split('告警行：\n')[1].split('\n输出（末尾）')[0]; // 只数告警段，不数输出尾巴
  const lines = block.split('\n').filter((l) => l.startsWith('[ALERT]'));
  assert.equal(lines.length, BG_ALERT_MAX, '每个任务最多送 BG_ALERT_MAX 行');
  assert.match(got[0].notice, /不再叫醒你/);
});

test('定时唤醒：schedule_wakeup 只给主 agent；add / list / cancel；到点消息标明不是用户新消息', async () => {
  assert.ok(schemaOf('schedule_wakeup'), '主 agent 工具表有 schedule_wakeup');
  assert.ok(!SUBAGENT_TOOLS_SCHEMA.some((s) => s.function.name === 'schedule_wakeup'), '子代理没有');
  const added = [];
  const wakeups = {
    add: async (x) => { added.push(x); return { ok: true, item: { id: 'wk-1', ...x } }; },
    list: async () => [{ id: 'wk-1', label: 'L' }],
    remove: async (id) => ({ ok: id === 'wk-1' })
  };
  const tools = createAgentTools({ repoRoot: process.cwd(), sessionId: 's', wakeups });
  assert.match((await tools.schedule_wakeup({ action: 'add', delay_minutes: 0.2, prompt: 'x' })).error, /至少 1 分钟/);
  assert.match((await tools.schedule_wakeup({ action: 'add', delay_minutes: 5 })).error, /缺少 prompt/);
  const r = await tools.schedule_wakeup({ action: 'add', delay_minutes: 30, times: 12, prompt: '看 train.log 最后 50 行', label: '盯训练' });
  assert.equal(r.ok, true);
  assert.equal(added[0].delayMs, 30 * 60000);
  assert.equal(added[0].repeat, 12, '共 12 次');
  assert.match(added[0].prompt, /^【定时唤醒】[\s\S]*不是用户的新消息[\s\S]*看 train\.log 最后 50 行/);
  await tools.schedule_wakeup({ action: 'add', delay_minutes: 10, prompt: 'once' });
  assert.equal(added[1].repeat, 0, '默认只跑一次');
  assert.deepEqual((await tools.schedule_wakeup({ action: 'list' })).wakeups, [{ id: 'wk-1', label: 'L' }]);
  assert.equal((await tools.schedule_wakeup({ action: 'cancel', id: 'wk-1' })).ok, true);
  const sub = createAgentTools({ repoRoot: process.cwd(), sessionId: 's' });
  assert.equal(sub.schedule_wakeup, undefined, '没注入 wakeups 就没有这个工具');
});

test('定时唤醒 / 告警接线：主进程入持久队列，界面接收被动通知', () => {
  const ipc = read('desktop/src/main/ipc/ipc-agent.mjs');
  assert.match(ipc, /import\(engineUrl\('desktop\/src\/main\/wakeup-scheduler\.mjs'\)\)/, 'engineUrl 加载（与 index.mjs 同一实例）');
  assert.match(ipc, /wakeups: modelWakeups\(sessionId\)/);
  assert.match(ipc, /onAlert: \(task\) =>[\s\S]*alert: true/);
  assert.match(ipc, /onAlert: \(task\) =>[\s\S]*queueBackground\(task\.sessionId\)/);
  assert.match(ipc, /kind: 'background', label: '后台任务更新'/);
  assert.match(ipc, /kind: 'wakeup', notBefore: item\.nextAt/);
});

/* ---------- ⑤ 滚动 ---------- */

test('底部滚动：「回到底部」按钮的显隐是独立小 store，只有按钮自己订阅', () => {
  const f = createFlag(false);
  let n = 0;
  const off = f.subscribe(() => { n += 1; });
  f.set(true); f.set(true); f.set(1);
  assert.equal(n, 1, '值不变不通知');
  f.set(false);
  assert.equal(n, 2);
  off();
  f.set(true);
  assert.equal(n, 2, '退订后不再通知');
  const app = read('desktop/src/renderer/App.jsx');
  assert.ok(!/useState\(false\);?\s*\/\/[^\n]*showJump|\[showJump, setShowJump\] = useState/.test(app), 'App 不再用 useState 存 showJump');
  assert.match(app, /jumpFlag=\{jumpFlagRef\.current\}/);
  const list = read('desktop/src/renderer/components/MessageList.jsx');
  assert.match(list, /function JumpToBottom\(\{ flag, onClick \}\) \{\s*const show = useFlag\(flag\);/);
});
