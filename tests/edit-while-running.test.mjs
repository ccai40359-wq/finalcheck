// 0.36.1 用户实测（截图）：回合在跑时编辑一条带图片的旧消息，旧版不回退，
// 而是把改后的消息排进队列、回合结束后接在末尾当新消息发（旧消息和之后的对话都还在）；
// 同时贴图消息每轮都弹「跨项目操作 1 个目录：…attachments\xxx.png」。
// 端到端：scripts/probe-edit-while-running.mjs（真 Electron + 假网关，v0.36.0 0/3 → 新版 5/5）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const read = (rel) => readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n');

test('回合在跑时编辑旧消息：先停当前回合、等收尾，再走回退 + 发送；不入队', () => {
  const app = read('desktop/src/renderer/App.jsx');
  const i = app.indexOf('if (runningIds[activeId] || stoppingIds[activeId]) {');
  assert.ok(i > 0);
  const busy = app.slice(i, i + 1600);
  const edit = busy.indexOf('if (!queued && editing && activeId && !opts.afterEditStop)');
  const enq = busy.indexOf('enqueueCurrent()');
  assert.ok(edit > 0 && edit < enq, '编辑分支必须在入队之前');
  const branch = busy.slice(edit, enq);
  assert.match(branch, /await stop\(\);/);
  assert.match(branch, /await waitTurnSettled\(sid\)/);
  assert.match(branch, /sendRef\.current\?\.\(null, \{ afterEditStop: true \}\)/, '用新闭包重发，且只重试一次');
  assert.match(app, /const sendOnce = async \(override = null, opts = \{\}\) =>/);
  // 回退逻辑仍在：重发时 editing 还在，slice + sessions.rewind
  assert.match(app, /if \(!queued && editing\) \{\n\s+baseMessages = messages\.slice\(0, editing\.index\);/);
});

test('贴图附件路径照旧授权，但不再弹「跨项目操作」提示', () => {
  const ipc = read('desktop/src/main/ipc/ipc-agent.mjs');
  assert.match(ipc, /const attachRoot = path\.join\(getDataRoot\(\), 'attachments'\)/);
  assert.match(ipc, /const crossShown = crossAllowed\.filter\(/);
  assert.match(ipc, /if \(crossShown\.length\) \{/);
  assert.match(ipc, /crossAllowed = cross\.allowed\.map\(\(x\) => x\.path\);/, '授权列表本身不变（附件要能读）');
});
