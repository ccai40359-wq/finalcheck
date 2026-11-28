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

test('行业标杆规则：在 dev 轨提示词里，且同时覆盖「新建→主流」与「已有→现有栈」两侧', () => {
  assert.match(devBase, /技术选型跟行业标杆走/, '策略行必须存在于 dev 轨');
  assert.match(devBase, /npm create vite@latest/, '建站必须给具体起工程命令');
  assert.match(devBase, /禁止把多个手写 HTML 文件当网站交付/, '裸 HTML 必须显式禁令');
  assert.match(devBase, /选型看的是交付物形态，不是工作量/, '与「小事直接做」规则的优先级要写明');
  assert.match(devBase, /默认用当前主流的技术栈起工程，手写老方案不算交付/, '新建必须主流起工程（手写老方案不算交付）');
  assert.match(devBase, /已有项目.*跟着项目现有技术栈.*走/, '已有项目必须跟现有栈（不许引入第二套框架）');
  // 顺序：策略行要在「分工提速」之后、「本地模型用显卡」之前（同属动手前的决策层）
  const iSplit = devBase.indexOf('分工提速');
  const iRule = devBase.indexOf('技术选型跟行业标杆走');
  const iGpu = devBase.indexOf('本地模型用显卡');
  assert.ok(iSplit >= 0 && iRule > iSplit && iGpu > iRule, '插入位置：分工提速 → 行业标杆 → 显卡规则');
});

test('行业标杆规则：给出可执行的具体标杆，不是口号', () => {
  assert.match(devBase, /npm create vite@latest`?（React \+ TypeScript）起工程/, '前端标杆=Vite+React 起工程命令');
  assert.match(devBase, /禁止把多个手写 HTML 文件当网站交付/, '裸 HTML 显式禁令');
  assert.match(devBase, /HuggingFace transformers \+ PEFT \/ LoRA/, '微调标杆=HF+PEFT/LoRA');
  assert.match(devBase, /web_search「现在主流怎么做 X」/, '不确定时要先查主流（给出动作）');
  assert.match(devBase, /爬虫.*Playwright/, '爬虫标杆=Playwright');
});

test('行业标杆规则不与既有规则冲突：没动「分工提速」和显卡规则的原文', () => {
  assert.match(devBase, /分工提速（要你动手的任务，效率第一/, '分工提速原文保留');
  assert.match(devBase, /本地模型用显卡（同样的活 N 卡比 CPU 快几十倍）/, '显卡规则原文保留');
});
