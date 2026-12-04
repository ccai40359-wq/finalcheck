// 侧栏拖动排序的手势契约（0.36.0）。
//
// 用户反馈（2026-12-04）：拖会话 / 项目「长按要按太久了不人性化」。
// 0.35.8 的做法是按住不动 320ms 才拿起，期间移动超过 7px 手势就作废——
// 所以「按下直接拖」根本拖不动，而且按久一点的普通点击会被当成拖动吞掉。
// 0.36.0：鼠标一移动超过阈值就立刻拖（不用等），不动就松开永远是点击；
// 触屏移动本身是滚动，仍需短按住才拿起。
// 真实行为由 scripts/probe-sidebar-drag.mjs 在真 Electron 里用可信鼠标/触摸事件对照验证。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const repoRoot = path.resolve(import.meta.dirname, '..');
const hook = readFileSync(path.join(repoRoot, 'desktop/src/renderer/components/useSidebarSort.js'), 'utf8');
const constant = (name) => Number(hook.match(new RegExp(`const ${name} = (\\d+);`))?.[1]);

test('鼠标不需要按住等待：按下就开始计距离，只有触屏才挂拿起定时器', () => {
  assert.doesNotMatch(hook, /\bHOLD_MS\b/, '不能再有对鼠标也生效的统一长按时长');
  assert.match(hook, /timer: mouse \? 0 : setTimeout\(lift, TOUCH_HOLD_MS\)/);
});

test('鼠标移动超过阈值立刻拿起；阈值小到「顺手一拖」就能触发，又大于点击时的手抖', () => {
  const threshold = constant('DRAG_THRESHOLD');
  assert.ok(threshold >= 3 && threshold <= 6, `DRAG_THRESHOLD=${threshold}`);
  assert.match(hook, /if \(current\.pointerType === 'mouse'\) \{\s*if \(distance > DRAG_THRESHOLD\) lift\(\);/);
});

test('触屏仍要短按住（移动是滚动），但比 0.35.8 的 320ms 短', () => {
  const hold = constant('TOUCH_HOLD_MS');
  assert.ok(hold >= 200 && hold < 320, `TOUCH_HOLD_MS=${hold}`);
  assert.match(hook, /\} else if \(distance > MOVE_TOLERANCE\) finish\(\);/, '触屏按住期间移动太多 = 滚动，要放弃拖动');
});

test('移动后才拿起时，拖影仍以按下点为锚，不会往下跳几像素', () => {
  assert.match(hook, /current\.pressOffset = current\.startY - handleBounds\.top;/);
});
