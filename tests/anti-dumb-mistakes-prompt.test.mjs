// 0.34.8：针对真实降智事故的提示词防线钉——
// 事故 1（BUtesting LLM微调会话 #399）：用户问「显存占多少」估算题，AI 启动把 18GB 模型加载进显存的
//        实测脚本 → 用户机器卡死。规则 ① 当时存在但模型没执行 → 把这个具体陷阱写死进规则 + 回合提醒。
// 事故 2（同会话 #381）：AI 为验证「253 种 shape → JIT 编译」假设 stop 掉跑了 2.5 小时、
//        save_strategy="epoch" 无存盘的训练——假设后来被证伪，2.5 小时全白费。
// 事故 3：时长误报（770 总步数 vs 831 每 epoch 步数混着报）+ 猜测当诊断。
// 三条新防线（估算不实测 / 长任务=用户资产 / 猜测标推测+数字重算）必须存在于系统提示词与回合提醒。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(path.join(repoRoot, 'desktop/src/main/agent-service.mjs'), 'utf8');
const iBase = src.indexOf('const SYSTEM_DEV_BASE = [');
const devBase = src.slice(iBase, iBase + 16000);
const iNote = src.indexOf('export const DISPATCH_NOTE');
const note = src.slice(iNote, iNote + 3000);

test('防线 1：估算类问题只估不测，禁止加载模型 / 占满显卡的实测脚本', () => {
  assert.match(src, /估算类问题（占多少 \/ 多大 \/ 多久 \/ 够不够）只用已有数据和公开规格估算/, '估算铁律必须写明问题形态');
  assert.match(src, /绝不为此启动会加载模型 \/ 占满显卡 \/ 内存 \/ 磁盘的实测脚本/, '禁令必须点名「加载模型进显存」这个具体陷阱');
  assert.match(src, /答案标注「估算」/, '答案必须标「估算」');
  assert.match(src, /哪怕在本项目任务里/, '必须覆盖「动手任务语境下的提问」这个真实事故场景');
  assert.match(note, /估算类问题（占多少 \/ 多大 \/ 多久）只估不测/, '回合提醒也要有（do 回合内同样适用）');
});

test('防线 2：长任务是用户资产——停掉前必须确认 checkpoint 并等用户确认', () => {
  assert.match(devBase, /长任务（训练 \/ 下载 \/ 构建 \/ 爬取这类跑了很久的后台任务）是用户的资产，不是你的实验耗材/, '资产定位必须写明');
  assert.match(devBase, /checkpoint \/ 产物文件真的在磁盘上，查过再说话/, '先查产物再说话');
  assert.match(devBase, /配置是 save_strategy="epoch" \/ 没有中间存盘的任务.*绝不主动停/, '无存盘配置绝不主动停');
  assert.match(devBase, /失败的假设不值得拿 2\.5 小时去验证/, '真实事故写进规则（教训具象化）');
  assert.match(note, /跑了很久的后台任务（训练 \/ 下载 \/ 构建爬取）是用户的资产/, '回合提醒同样覆盖');
});

test('防线 3：猜测标推测 + 重要数字重算', () => {
  assert.match(devBase, /没实测的结论必须标「推测」/, '猜测必须标注');
  assert.match(devBase, /重要数字（步数 \/ 时长 \/ 显存 \/ 大小）报之前重算一遍/, '数字重算');
  assert.match(devBase, /别把「总共步数」和「每 epoch 步数」混着报/, '真实事故的具体形态写进规则');
});
