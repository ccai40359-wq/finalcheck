import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applySidebarOrder, moveSidebarItem, readSidebarOrders, saveSidebarOrder, sidebarGroupKey, SIDEBAR_ORDER_KEY
} from '../desktop/src/renderer/lib/sidebar-order.mjs';

const items = (...ids) => ids.map((id) => ({ id }));
const ids = (rows) => rows.map((row) => row.id);
const stored = (...rowIds) => rowIds.map((id) => [id, false]);

test('默认沿用原顺序，移除的条目与损坏或重复的偏好不会增减条目', () => {
  const base = items('a', 'b', 'c');
  assert.equal(applySidebarOrder(base), base);
  assert.deepEqual(ids(applySidebarOrder(base, [
    ['gone', false], ['c', false], ['c', false], ['a', false], null
  ])), ['c', 'b', 'a']);
  const duplicateInput = items('a', 'a', 'b');
  assert.equal(applySidebarOrder(duplicateInput, stored('b', 'a')), duplicateInput);
});

test('显示前缀内移动不会调整后续隐藏会话，新会话与置顶变化使用默认位置', () => {
  const defaults = items('a', 'b', 'c', 'd', 'e', 'f', 'g');
  const move = moveSidebarItem(defaults, 'a', 'e');
  assert.equal(move.position, 5);
  assert.deepEqual(ids(move.items), ['b', 'c', 'd', 'e', 'a', 'f', 'g']);
  assert.deepEqual(ids(defaults), ['a', 'b', 'c', 'd', 'e', 'f', 'g']);
  assert.equal(moveSidebarItem(defaults, 'a', 'another-project'), null);
  assert.equal(moveSidebarItem(defaults, 'a', 'a'), null);

  const next = [{ id: 'd', pinned: true }, ...items('new', 'a', 'b', 'c', 'e', 'f', 'g')];
  assert.deepEqual(ids(applySidebarOrder(next, stored(...ids(move.items)))),
    ['d', 'new', 'b', 'c', 'e', 'a', 'f', 'g']);
});

test('项目、项目里的会话和归档各自持久化，写入失败时保留原顺序', () => {
  const values = new Map();
  const storage = {
    getItem: (key) => values.get(key),
    setItem: (key, value) => values.set(key, value)
  };
  const projects = sidebarGroupKey('projects');
  const live = sidebarGroupKey('live', 'p1');
  const archived = sidebarGroupKey('archived', 'p1');
  const other = sidebarGroupKey('live', 'p2');
  assert.deepEqual(readSidebarOrders(storage), {});
  const folders = saveSidebarOrder({}, projects, items('p2', 'p1'), storage);
  const sessions = saveSidebarOrder(folders, live, items('b', 'a'), storage);
  const saved = saveSidebarOrder(sessions, archived, items('d', 'c'), storage);
  const revived = readSidebarOrders(storage);
  assert.deepEqual(revived, saved);
  assert.equal(revived[other], undefined);
  assert.deepEqual(ids(applySidebarOrder(items('a', 'b'), revived[live])), ['b', 'a']);
  assert.throws(() => saveSidebarOrder(revived, live, items('a', 'b'), {
    setItem() { throw new Error('Storage quota'); }
  }), /Storage quota/);
  assert.deepEqual(readSidebarOrders(storage), saved);
  assert.deepEqual(revived[live], stored('b', 'a'));
  storage.setItem(SIDEBAR_ORDER_KEY, '[invalid');
  assert.deepEqual(readSidebarOrders(storage), {});
});
