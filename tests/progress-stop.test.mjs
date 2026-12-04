import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { startGateway } from '../scripts/sim/gateway.mjs';
import { createSimClient } from '../scripts/sim/client.mjs';

test('foreground execution continues past progress-only replies without broadening the task', async () => {
  const fix = '修复连接问题并给出结果。';
  const next = '我先查看一下断线日志。';
  const jobs = [
    { id: 'NEXT', text: '先修评论中提到的断线 bug，再补验证结果到 next.txt。', interim: '任务较多，我先读完整的断线 bug 评论，再看三个文件的现状。', recover: true },
    { id: 'CHECK', text: '当前仓库做 issue #16，确认进程状态并把验证结果写入 check.txt。', interim: 'EXIT=0，要确认进程是否真的还在运行（head 可能提前关闭管道）。', recover: true },
    // 0.36.3 用户实测：任务说「改这 4 处、改完跑 web 单测、推送后回复」，回复以冒号收尾只报下一步，旧版当成最终回复停了
    { id: 'COLON', text: '#89 的 base 已改成 main。请按预审评论改这 4 处，改完跑 web 单测，推送后在 PR 里逐条回复。', interim: '推送完成。现在试装本地缺的 web 依赖，好用真浏览器看一眼设置页：', recover: true },
    { id: 'NOOP', text: fix, interim: next, repeat: true },
    { id: 'DONE', text: fix, interim: '已完成，断线场景已通过验证。' },
    { id: 'ASK', text: fix, interim: '我先查看日志。需要你确认是否允许重启服务，确认后我再执行。', offeredWrite: true },
    { id: 'WAIT', text: fix, interim: '我先查看日志，等你点头后再运行。', offeredWrite: true },
    { id: 'APPROVAL', text: fix, interim: '我先查看日志，没得到你的同意，我会先停在这里。', offeredWrite: true },
    { id: 'DEFER', text: '修复断线 bug，等我看过备份再开始。', interim: next, offeredWrite: true },
    { id: 'CONFIRM', text: '修复断线 bug，计划确认后再做。', interim: next, offeredWrite: true },
    { id: 'DEFERRED', text: '修复断线 bug，等我看完再改。', interim: next, offeredWrite: true },
    { id: 'BEFORE', text: '修复断线 bug，批准之前先不动手。', interim: next, offeredWrite: true },
    { id: 'PERMISSION', text: fix, interim: '我先查看日志，麻烦您点头后再运行。', offeredWrite: true },
    { id: 'REPLAY', text: fix, interim: next, replay: true },
    { id: 'PLAN', text: '先给修复方案，等我确认之后再动手。', interim: next, offeredWrite: true },
    { id: 'STOP', text: fix, interim: next, cancelled: true },
    { id: 'STEER', text: fix, interim: next, steer: true },
    { id: 'STATUS', text: '这个断线 bug 修好了吗？', interim: next, offeredWrite: true },
    { id: 'READ', text: '只解释这条日志，别改文件。', interim: next, offeredWrite: true }
  ];

  let sim;
  const seen = new Map();
  const gateway = await startGateway({
    mode: 'script',
    respond: async (body, { kind }) => {
      if (kind !== 'main') return { content: 'Fixture' };
      const prompt = body.messages.findLast((message) => message.role === 'user' && String(message.content).includes('CASE-'));
      const id = String(prompt?.content || '').match(/CASE-([A-Z]+)/)?.[1];
      const job = jobs.find((entry) => entry.id === id);
      assert.ok(job, 'Gateway request must match an isolated test case');
      const count = (seen.get(id) || 0) + 1;
      seen.set(id, count);
      if (job.replay && (count === 1 || count === 4)) {
        return { toolCalls: [{ name: 'run_command', args: {
          label: count === 1 ? 'Write fixture evidence' : 'Replay fixture evidence',
          cwd: sim.projectDir, command: "printf '%s\\n' verified >> replay.txt"
        } }] };
      }
      if (job.replay && count === 3) {
        return { toolCalls: [{ name: 'run_command', args: {
          label: 'Read verification status', cwd: sim.projectDir, command: "printf '%s' checking"
        } }] };
      }
      if (count === 1) {
        return { toolCalls: [{ name: 'read_file', args: { path: path.join(sim.projectDir, 'fixture-input.txt') } }] };
      }
      if (count === 2 || job.repeat) return { content: job.interim, finishReason: 'stop' };
      if (count === 3 && (job.recover || job.cancelled || job.steer || job.offeredWrite)) {
        return { toolCalls: [{ name: 'write_file', args: {
          path: path.join(sim.projectDir, id.toLowerCase() + '.txt'), content: 'fixture-verified'
        } }] };
      }
      return { content: '验证完成，文件已保存。', finishReason: 'stop' };
    }
  });

  try {
    sim = await createSimClient({
      label: 'progress-stop-fc',
      gateway,
      project: { files: { 'fixture-input.txt': 'fixture status' } },
      config: { permissionMode: 'full' }
    });
    for (const job of jobs) {
      const sessionId = await sim.newSession();
      const out = await sim.send(sessionId, job.text + ' CASE-' + job.id, {
        onEvent(event, control) {
          if (job.cancelled && event.progressRetry) void control.cancel();
          if (job.steer && event.kind === 'tool-end') void control.steer('先暂停修复，只解释日志，别改文件。');
        }
      });
      const count = seen.get(job.id);
      const filename = path.join(sim.projectDir, job.id.toLowerCase() + '.txt');
      if (job.replay) {
        assert.equal(count, 5);
        assert.equal((await readFile(filename, 'utf8')).trim(), 'verified');
        assert.equal(out.trace[0].result.code, 0);
        assert.equal(out.trace[1].result.code, 0);
        assert.equal(out.trace[2].result.code, 'PROGRESS_REPLAY_SKIPPED');
      } else if (job.recover) {
        assert.equal(count, 4, job.id);
        assert.equal(await readFile(filename, 'utf8'), 'fixture-verified');
        assert.match(out.answer, /验证完成/);
        assert.deepEqual(out.tools, ['read_file', 'write_file']);
      } else {
        const written = await stat(filename).then(() => true, () => false);
        assert.equal(written, false, job.id);
        if (job.cancelled) {
          assert.ok(out.cancelled || out.interrupted);
        } else if (job.repeat) {
          assert.equal(count, 3);
          assert.equal(out.result.incompleteReply, true);
          assert.match(out.answer, /尚未完成/);
        } else {
          assert.equal(count, 2, job.id);
          assert.equal(out.answer, job.interim);
        }
      }
      if (!job.cancelled) {
        const saved = await sim.loadSession(sessionId);
        assert.ok(saved.messages.some((message) => message.role === 'assistant' && message.content === out.answer));
      }
    }
  } finally {
    await sim?.backend()?.shutdown?.();
    await sim?.close();
    await gateway.close();
  }
});
