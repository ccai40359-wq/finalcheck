// 0.35.0：像资深工程师带队——有主见（推荐就拍板）、工作量跟需求成比例、验证要短、读数字认口径、被质疑不摇摆、汇报结果先行
import test from 'node:test';
import assert from 'node:assert/strict';
import { getSystemPromptParts } from '../desktop/src/main/agent-service.mjs';

test('dev 提示词：带队风格条目都在，且排在「问还是做」之后、选型规则之前', async () => {
  const dev = (await getSystemPromptParts('dev')).base;
  assert.match(dev, /做事像资深工程师带队/);
  assert.match(dev, /给建议就拍板：推荐一个/);
  assert.match(dev, /不写「A 或 B 二选一」/);
  assert.match(dev, /工作量跟需求成比例/);
  assert.match(dev, /不加测试套件、撤销日志、README/);
  assert.match(dev, /试 2 次不通就跳过/);
  assert.match(dev, /不要建到项目目录外面/);
  assert.match(dev, /Linux 看 available/);
  assert.match(dev, /只改一次，不来回摇摆/);
  assert.match(dev, /第一句就是结果/);
  assert.match(dev, /当前模型看不了图时[\s\S]*视觉自检只做一次/);
  assert.ok(dev.indexOf('先判断这条消息要的是什么') < dev.indexOf('做事像资深工程师带队'));
  assert.ok(dev.indexOf('做事像资深工程师带队') < dev.indexOf('技术选型跟行业标杆走'));
});

test('审计轨不带 dev 的带队风格（审计有自己的证据纪律）', async () => {
  const audit = (await getSystemPromptParts('audit')).base;
  assert.ok(!audit.includes('做事像资深工程师带队'));
});
