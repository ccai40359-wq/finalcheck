// 0.35.3：界面放大（Ctrl +）后右栏内嵌浏览器错位——画面只有右栏的 1/zoom 大、往左上偏，盖住聊天区。
// 原因：渲染层报的是 CSS 像素，WebContentsView.setBounds 要的是 DIP；两者差一个主窗口 zoomFactor。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cssRectToDip } from '../desktop/src/main/rail-rect.mjs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('cssRectToDip：按缩放倍率换算；100% 原样返回', () => {
  const css = { x: 1000, y: 110, width: 600, height: 760 };
  assert.equal(cssRectToDip(css, 1), css, '100% 不换算');
  assert.deepEqual(cssRectToDip(css, 1.25), { x: 1250, y: 138, width: 750, height: 950 });
  assert.deepEqual(cssRectToDip(css, 0.8), { x: 800, y: 88, width: 480, height: 608 });
  // 右下角对齐：取整误差不累积到宽高上
  const r = cssRectToDip({ x: 333, y: 77, width: 101, height: 59 }, 1.1);
  assert.equal(r.x + r.width, Math.round((333 + 101) * 1.1));
  assert.equal(r.y + r.height, Math.round((77 + 59) * 1.1));
  for (const bad of [0, -1, NaN, undefined, 'x']) assert.equal(cssRectToDip(css, bad), css, `非法倍率 ${bad} 不换算`);
  assert.equal(cssRectToDip(null, 1.25), null);
});

test('接线：rail-rect 用主窗口 zoomFactor 换算；渲染层缩放变化也重报', () => {
  const ipc = read('desktop/src/main/ipc/ipc-agent.mjs');
  assert.match(ipc, /zoom = _e\?\.sender\?\.getZoomFactor\?\.\(\) \?\? 1/);
  assert.match(ipc, /host\.setRect\(mod\?\.cssRectToDip \? mod\.cssRectToDip\(rect, zoom\) : rect\)/);
  const pane = read('desktop/src/renderer/chat/BrowserPane.jsx');
  assert.match(pane, /@\$\{window\.devicePixelRatio\}`/);
});
