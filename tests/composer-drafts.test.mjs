// 0.36.3 用户实测两条：
// ① 会话 A 输入框打了字没发，点会话 B，字还留在 B 的输入框里（输入框只有一份全局状态）。
//    端到端：scripts/probe-composer-drafts.mjs（真 Electron，真实鼠标点侧栏）v0.36.2 0/2 → 新版 3/3。
// ② 回复以冒号收尾只报下一步（「推送完成。现在试装…看一眼设置页：」），且任务说「改这 4 处 / 改完跑单测 / 推送后」，
//    旧版既不认这是动手任务、也不认这是进度话，回合直接停了。端到端：tests/progress-stop.test.mjs 的 COLON 用例。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { isExecutionProgressReply } from '../desktop/src/main/desktop-intent.mjs';

const app = readFileSync(path.resolve(import.meta.dirname, '../desktop/src/renderer/App.jsx'), 'utf8').replace(/\r\n/g, '\n');

test('输入框草稿按会话存取：切走存下、切回恢复，编辑状态作废', () => {
  assert.match(app, /const composerDraftsRef = useRef\(new Map\(\)\);/);
  const i = app.indexOf("const key = activeId || 'draft';");
  const block = app.slice(i, i + 1200);
  assert.match(block, /composerDraftsRef\.current\.set\(prev\.key,/);
  assert.match(block, /setInput\(next\.input\);\n\s+setAttachments\(next\.attachments\);\n\s+setPastedBlocks\(next\.pastedBlocks\);\n\s+setEditing\(null\);/);
  assert.match(app, /\}, \[activeId, input, attachments, pastedBlocks\]\);/);
});

test('只报下一步的回复：冒号收尾、「现在试装 / 现在去跑」都算；真完成 / 等用户不算', () => {
  const u = (content) => ({ role: 'user', content });
  const task = u('#89 的 base 已改成 main。请按预审评论改这 4 处，改完跑 web 单测，推送后在 PR 里逐条回复。');
  assert.equal(isExecutionProgressReply(task, '推送完成。现在试装本地缺的 web 依赖，好用真浏览器看一眼「无痕」小标和设置页：'), true);
  assert.equal(isExecutionProgressReply(task, '推送完成。现在去跑一下 web 单测'), true);
  assert.equal(isExecutionProgressReply(task, '4 处都改好了，web 单测 112 个全绿，已推送并在 PR 里逐条回复。'), false);
  const fix = u('修复连接问题并给出结果。');
  assert.equal(isExecutionProgressReply(fix, '已完成，断线场景已通过验证。'), false);
  assert.equal(isExecutionProgressReply(fix, '修复完成。验证结果：\n- 断线重连 OK'), false);
  assert.equal(isExecutionProgressReply(fix, '我先查看日志，等你点头后再运行。'), false);
  assert.equal(isExecutionProgressReply(u('解释一下这段代码'), '现在看一下：'), false, '只解释的问题不算动手任务');
});

test('最后一句是计划句也算没做完（用户 12 个项目 464 个回合回放：0.36.2 接住 2 次 → 5 次，0 误判）', () => {
  const u = (content) => ({ role: 'user', content });
  const pr = u('PR #29 审查意见在 PR 评论里（需修改，3 处小改动）：gh pr view 29 --comments\n在同一分支上改完推送，不要开新 PR。改完接着做 #26（tasks.attempt 一直是 0）。');
  assert.equal(isExecutionProgressReply(pr, '#24 的测试文件不在 main 上，这没关系：#26 是独立 PR。现在给生命周期单测里的 fake db 记录 attempt 参数。'), true);
  assert.equal(isExecutionProgressReply(pr, 'shared 3 / api 97 / worker 158 / web 94。 提交前先确认 three 缺失确实是既有的。'), true);
  assert.equal(isExecutionProgressReply(pr, '3 处都改好了，测试全绿，已推送。现在 PR 可以合并。'), false, '完成句不算');
  assert.equal(isExecutionProgressReply(pr, '都改完了。接下来要不要合并由你决定？'), false, '问用户的不算');
});
