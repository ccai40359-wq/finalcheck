// 0.35.2：单工具推进序列不许被判成「空转」
//
// 真机事故（2026-11-30 跑 0.35.2 自带的 10 轮真模型场景）：
//   第 8 轮 AI 正常操作 price.mjs —— glob_files → list_dir → read_file → edit_file，
//   全是单工具，于是「轻闸①」连对 4 次，弹出「连续 4 轮单工具调用且无桌面操作成功，已提醒直接行动」。
//   AI 正在按顺序改文件，却被催「直接给下一步动作」——这是误报。
//
// 根因：旧判据只看「1 个调用 + 没有 computer_* 成功」，不看这一轮有没有产生实际进展。
// 纯读文件（grep/read/list/glob）当然不算「桌面操作成功」，于是一路累加。
//
// 新判据：写入成功 / 命令成功 / 文件变更 / 桌面操作成功 / 派子代理 / 写验收单 —— 任一成立即算进展，清零。
// 这条测试用源码固定住判据，并给出两组的对照（推进 vs 空转）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../desktop/src/main/agent-service.mjs', import.meta.url), 'utf8');

// 把源码里那段判据原样搬出来跑（保持与实现一字不差的语义）
function hadProgressOf(toolResults) {
  const traceOf = (r) => (r && typeof r === 'object' ? (r.trace || {}) : {});
  const okResult = (v) => v && typeof v === 'object' && v.ok !== false && !v.error;
  return toolResults.some((r) => {
    const tr = traceOf(r);
    const name = String(tr.tool || tr.name || '');
    const result = tr.result;
    if (!okResult(result)) return false;
    if (/^computer_/.test(name)) return true;
    if (name === 'edit_file' || name === 'write_file' || name === 'repair_rollback') {
      return typeof result !== 'object' ? true : (result.created === true || result.added != null || result.removed != null || result.path != null);
    }
    if (name === 'run_command') return true;
    if (name === 'spawn_agent' || name === 'run_workflow' || name === 'present_artifact' || name === 'todo_write') return true;
    return false;
  });
}

test('轻闸①：正常的单工具推进序列算「有进展」，不再误报', () => {
  // 实测那一轮的真实序列（glob → list → read → edit），逐轮都不该累加 streak
  const steps = [
    { trace: { tool: 'glob_files', result: { ok: true, matches: ['a.mjs'] } } },
    { trace: { tool: 'list_dir', result: { ok: true, entries: ['a.mjs'] } } },
    { trace: { tool: 'read_file', result: { ok: true, content: 'x', totalLines: 1 } } },
    { trace: { tool: 'edit_file', result: { ok: true, path: 'a.mjs', added: 1, removed: 1 } } }
  ];
  const flags = steps.map((s) => hadProgressOf([s]));
  assert.deepEqual(flags, [false, false, false, true], '前三步纯读不算进展，edit 那一步必须算');
  // 关键：edit 那一步一到就清零，所以不可能连续 4 轮无进展
  assert.equal(flags.filter((f) => !f).length, 3, '只有连续 3 轮无进展，达不到 4 轮阈值');
});

test('轻闸①：真正空转（连续纯读）仍然会累加', () => {
  const reads = [
    { trace: { tool: 'read_file', result: { ok: true, content: 'x' } } },
    { trace: { tool: 'grep_code', result: { ok: true, matches: [] } } },
    { trace: { tool: 'list_dir', result: { ok: true } } },
    { trace: { tool: 'glob_files', result: { ok: true, matches: [] } } }
  ];
  assert.ok(reads.every((r) => hadProgressOf([r]) === false), '纯读序列全部不算进展（这是闸门本来要抓的）');
});

test('轻闸①：失败的写入/命令不算进展（不能靠失败刷成「在推进」）', () => {
  const failures = [
    { trace: { tool: 'edit_file', result: { error: 'old_string not found' } } },
    { trace: { tool: 'write_file', result: { ok: false } } },
    { trace: { tool: 'run_command', result: { code: 1, error: 'boom' } } }
  ];
  for (const f of failures) assert.equal(hadProgressOf([f]), false, `${f.trace.tool} 失败不该算进展`);
});

test('轻闸①：源码里判据已经改成「有进展」而不是「桌面操作」', () => {
  assert.match(src, /hadProgress/, '必须有 hadProgress 判据');
  assert.match(src, /没有产生实际进展/, '提醒文案要说明是「没有进展」而不是「没有桌面操作」');
  // 旧的单一判据（只看 computer_*）不许回来
  assert.doesNotMatch(src, /const hadComputerSuccess = toolResults\.some/, '旧的 hadComputerSuccess 单一判据应已移除');
});

test('轻闸①：命令成功、派子代理、写验收单都算进展', () => {
  assert.equal(hadProgressOf([{ trace: { tool: 'run_command', result: { code: 0, stdout: 'ok' } } }]), true);
  assert.equal(hadProgressOf([{ trace: { tool: 'spawn_agent', result: { ok: true, agentId: 'a1' } } }]), true);
  assert.equal(hadProgressOf([{ trace: { tool: 'todo_write', result: { ok: true } } }]), true);
  assert.equal(hadProgressOf([{ trace: { tool: 'computer_action', result: { ok: true } } }]), true, '桌面操作成功仍算进展');
});
