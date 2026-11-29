// 0.34.8（暂）：技术选型「行业标杆优先」策略钉——
// 用户原话：「不管是什么项目任务，都要从行业通常做法开始。做前端或者全栈网站，主动从 react 框架开始，
// 而不是老旧的 html；模型微调训练，先看主流是怎么做的。总之就是看行业标杆怎么做，然后学习来做。」
// 钉住三件事：① 规则行在 dev 轨提示词里 ② 必须含「新建→主流方案」与「已有项目→跟现有栈」的两侧限定
// ③ 必须给出可执行的具体标杆例子（React / HF+PEFT），不能只是一句口号。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(path.join(repoRoot, 'desktop/src/main/agent-service.mjs'), 'utf8');

const devBaseStart = src.indexOf('const SYSTEM_DEV_BASE = [');
assert.ok(devBaseStart >= 0, 'SYSTEM_DEV_BASE 存在');
const devBase = src.slice(devBaseStart, devBaseStart + 8000);

// 0.35.1 提示词按 Claude Code 结构分节重写：选型规则归在「做事像资深工程师带队」一节里。
test('行业标杆规则：在 dev 轨提示词里，且同时覆盖「新建→主流」与「已有→现有栈」两侧', () => {
  assert.match(devBase, /技术选型跟行业标杆走/, '策略行必须存在于 dev 轨');
  assert.match(devBase, /npm create vite@latest/, '建站必须给具体起工程命令');
  assert.match(devBase, /禁止把多个手写 HTML 文件当网站交付/, '裸 HTML 必须显式禁令');
  assert.match(devBase, /选型看交付物形态，不看工作量/, '与「小事直接做」规则的优先级要写明');
  assert.match(devBase, /新项目 \/ 新模块用当前主流栈起工程/, '新建必须主流起工程');
  assert.match(devBase, /已有项目跟着现有技术栈和惯例走，不引第二套框架/, '已有项目必须跟现有栈');
  const iLead = devBase.indexOf('# 做事像资深工程师带队');
  const iRule = devBase.indexOf('技术选型跟行业标杆走');
  const iNext = devBase.indexOf('# 动手');
  assert.ok(iLead >= 0 && iRule > iLead && iNext > iRule, '选型规则在「带队」一节里');
});

test('行业标杆规则：给出可执行的具体标杆，不是口号', () => {
  assert.match(devBase, /npm create vite@latest`（React \+ TypeScript）/, '前端标杆=Vite+React 起工程命令');
  assert.match(devBase, /HuggingFace transformers \+ PEFT \/ LoRA/, '微调标杆=HF+PEFT/LoRA');
  assert.match(devBase, /不确定主流是什么 → 先 web_search 查完再动手/, '不确定时要先查主流（给出动作）');
  assert.match(devBase, /爬虫 → Playwright/, '爬虫标杆=Playwright');
});

test('行业标杆规则不与既有规则冲突：分工与显卡规则都还在', () => {
  assert.match(devBase, /# 分工与并行（效率第一，token 不用省）/, '分工一节保留');
  assert.match(devBase, /跑本地模型（OCR \/ 语音识别 \/ LLM \/ 图像生成 \/ 视频转码）用显卡/, '显卡规则保留');
});
