// 双轨纪律（2026-11-14 用户定案）：检验严格 fail-closed；开发听人类命令优先。
// 选轨按任务类型：验收/体检/审计/渗透等 → audit 轨；
// 写码/改码/工具活 → dev 轨（SYSTEM_DEV_BASE：人类指令优先 + 底线三条）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getSystemPromptParts } from '../desktop/src/main/agent-service.mjs';

test('双轨：audit 轨保留验收 fail-closed 纪律，dev 轨是人类指令优先', async () => {
  const audit = await getSystemPromptParts('audit');
  const dev = await getSystemPromptParts('dev');

  // audit 轨：授权明确后，档位和维度仍须先确认。
  assert.match(audit.base, /# 开始验收前先问清（已明确授权验收时优先于验收执行规则）/);
  assert.match(audit.base, /# 验收纪律/);
  assert.match(audit.base, /安全验收助手/);
  assert.ok(!/人类指令优先/.test(audit.base), 'audit 轨不得混入 dev 纪律');

  // dev 轨：明确授权就直接执行，同时保留三个安全边界。
  assert.match(dev.base, /明确要求动手时，在授权范围内直接做/);
  assert.match(dev.base, /# 安全和边界[\s\S]*写操作限制在工作区[\s\S]*灾难性命令由系统拦截[\s\S]*密钥/, 'dev 轨保留写边界/灾难命令拦截/密钥三条底线');
  assert.match(dev.base, /最小验证/, 'dev 轨保留「改完跑最小验证」');
  assert.ok(!/开始验收前先问清/.test(dev.base), 'dev 轨不得被验收前置反问绊住');
  assert.ok(!/# 验收纪律/.test(dev.base), 'dev 轨不带验收档位纪律');

  // 两轨共享：路径转义硬规则、工作流、语言纪律、方法论目录
  for (const p of [audit, dev]) {
    assert.match(p.base, /优先写正斜杠/, '路径转义硬规则两轨都要');
    assert.match(p.base, /depends_on/, '工作流纪律两轨都要');
    assert.ok(p.skills.length > 0, '方法论目录两轨都注入');
  }
});

test('选轨：默认 audit；getSystemPromptParts 缓存按 mode 分开', async () => {
  const d1 = await getSystemPromptParts('dev');
  const d2 = await getSystemPromptParts('dev');
  assert.equal(d1.base, d2.base, '同 mode 缓存一致');
  const audit = await getSystemPromptParts('audit');
  assert.notEqual(d1.base, audit.base, 'dev/audit 提示词不同');
  // 未知 mode 回落 audit（fail-closed：拿不准就用严格轨）
  const fallback = await getSystemPromptParts('unknown-mode');
  assert.equal(fallback.base, audit.base);
});
