// 任务运行期间阻止系统睡眠（0.36.0）。
// 实测：fcloud 开发会话里一轮任务跑到一半电脑睡眠 7.7 小时（0:51 → 8:32），这一轮记账 487 分钟。
// 端到端：scripts/probe-keep-awake.mjs 在真 Electron 里跑一轮，读主进程日志看 blocker 的起停。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createKeepAwake } from '../desktop/src/main/keep-awake.mjs';

function fakeBlocker() {
  const started = new Set();
  let next = 1;
  const calls = [];
  return {
    calls,
    started,
    start(type) { calls.push(['start', type]); const id = next++; started.add(id); return id; },
    stop(id) { calls.push(['stop', id]); started.delete(id); },
    isStarted(id) { return started.has(id); }
  };
}

test('第一个回合开始才申请，最后一个回合结束才撤销；并发回合只申请一次', () => {
  const blocker = fakeBlocker();
  const awake = createKeepAwake({ blocker });
  assert.equal(awake.active, false);
  const a = awake.acquire();
  const b = awake.acquire();
  assert.deepEqual(blocker.calls, [['start', 'prevent-app-suspension']], '只阻止系统睡眠，不阻止关屏');
  a();
  assert.equal(awake.active, true, '还有一个回合在跑');
  b();
  assert.equal(awake.active, false);
  assert.equal(blocker.started.size, 0);
  assert.deepEqual(blocker.calls.at(-1), ['stop', 1]);
});

test('释放函数重复调用无副作用，不会提前撤销别人的申请', () => {
  const blocker = fakeBlocker();
  const awake = createKeepAwake({ blocker });
  const a = awake.acquire();
  const b = awake.acquire();
  a(); a(); a();
  assert.equal(awake.active, true);
  b();
  assert.equal(awake.active, false);
});

test('关闭开关或没有 Electron（CLI / 测试台）时是空操作', () => {
  const blocker = fakeBlocker();
  const off = createKeepAwake({ blocker, enabled: () => false });
  off.acquire()();
  assert.equal(blocker.calls.length, 0);
  const headless = createKeepAwake({ blocker: null });
  assert.doesNotThrow(() => headless.acquire()());
  assert.equal(headless.active, false);
});

test('接线：每个 agent 回合在 executeChat 里申请，finally 里释放；读配置 keepAwakeWhileRunning', () => {
  const root = path.resolve(import.meta.dirname, '..');
  const ipc = readFileSync(path.join(root, 'desktop/src/main/ipc/ipc-agent.mjs'), 'utf8').replace(/\r\n/g, '\n');
  const body = ipc.slice(ipc.indexOf('async function executeChat('), ipc.indexOf('async function executeChat(') + 4000);
  assert.match(body, /c\?\.keepAwakeWhileRunning !== false/);
  assert.match(body, /releaseAwake = keepAwake\.acquire\(/);
  assert.match(body, /\} finally \{\n\s+releaseAwake\(\);/);
  const backend = readFileSync(path.join(root, 'desktop/src/main/backend.mjs'), 'utf8');
  assert.match(backend, /keepAwake: await import\(engineUrl\('desktop\/src\/main\/keep-awake\.mjs'\)\)/);
});
