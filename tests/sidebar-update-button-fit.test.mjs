// 0.36.2 用户截图：侧栏固定 212px，「Settings」+ 手机按钮 + 「Downloading 45%」放不下，
// 更新按钮被侧栏边缘切掉（Update v… / Downloading … / Restart to install 三态都超出 8-24px）。
// 端到端：scripts/probe-sidebar-update-button.mjs（真 Electron，主进程发真实 update-event 后量按钮右边缘）
//   v0.36.1 三态全部被切 → 新版三态全部完整。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const src = readFileSync(path.resolve(import.meta.dirname, '../desktop/src/renderer/components/Sidebar.jsx'), 'utf8').replace(/\r\n/g, '\n');

test('有更新按钮时 Settings 只留图标、让出宽度；更新按钮不换行不收缩', () => {
  assert.match(src, /const updateShown = sidebarUpdateButton\(sidebarUpdate\)\.visible;/);
  assert.match(src, /\{updateShown \? null : <span className="truncate">Settings<\/span>\}/);
  assert.match(src, /title="Settings" aria-label="Settings"/, '只剩图标时悬停 / 读屏仍是 Settings');
  assert.match(src, /data-testid="sidebar-update" className="ml-auto shrink-0 whitespace-nowrap/);
});
