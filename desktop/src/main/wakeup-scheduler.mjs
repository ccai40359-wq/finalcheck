import { loadWakeups, saveWakeups } from './wakeup-store.mjs';
import { dueItems, advanceDue, sanitizeItems, REPEAT_ONCE } from './wakeups.mjs';

const TICK_MS = 15_000;
let timer = null;
let items = [];
let running = false;
let getDataRootFn = null;
let deliver = async () => {};
let cancel = async () => {};
let enable = async () => {};
let queue = Promise.resolve();
let tickPending = null;

function serialize(operation) {
  const result = queue.then(operation);
  queue = result.catch(() => {});
  return result;
}

export function listWakeups() {
  return items.map((it) => ({ ...it }));
}

export function isRunning() { return running; }

export function startScheduler({ getDataRoot = null, onDue = null, onCancel = null, onEnable = null, skipLoad = false } = {}) {
  return serialize(async () => {
    if (running) return { ok: true, already: true, count: items.length };
    getDataRootFn = getDataRoot;
    deliver = onDue || (async () => { throw new Error('定时唤醒队列不可用'); });
    cancel = onCancel || (async () => {});
    enable = onEnable || (async () => {});
    const loaded = skipLoad ? null : await loadWakeups(getDataRootFn);
    if (loaded) items = loaded.items;
    running = true;
    timer = setInterval(() => { void tick(); }, TICK_MS);
    void tick();
    return { ok: true, count: items.length, ...(loaded ? { file: loaded.file, loadError: loaded.error || null } : { skipLoad: true }) };
  });
}

export function stopScheduler() {
  if (timer) clearInterval(timer);
  timer = null;
  running = false;
  return { ok: true };
}

async function replaceItems(next) {
  const result = await saveWakeups(next, getDataRootFn);
  if (!result.ok) throw new Error(result.error);
  items = next;
}

export function tick(at = Date.now()) {
  if (!running) return Promise.resolve({ fired: 0 });
  if (tickPending) return tickPending;
  tickPending = serialize(async () => {
    if (!running) return { fired: 0 };
    let errorMessage;
    for (const item of dueItems(items, at)) {
      try {
        // Repeated delivery after a crash uses the same occurrence key.
        await deliver({ ...item });
        const advanced = advanceDue(item, { at, outcome: 'ok' });
        const next = advanced
          ? items.map((entry) => entry.id === item.id ? advanced : entry)
          : items.filter((entry) => entry.id !== item.id);
        await replaceItems(next);
        return { fired: 1 };
      } catch (error) {
        errorMessage = String(error?.message || error);
        console.warn('[wakeups] ' + errorMessage);
      }
    }
    return { fired: 0, ...(errorMessage ? { error: errorMessage } : {}) };
  }).finally(() => { tickPending = null; });
  return tickPending;
}

export function addWakeup(item) {
  return serialize(async () => {
    const [valid] = sanitizeItems([item]);
    if (!valid) return { ok: false, error: '缺少任务' };
    if (items.length >= 50) return { ok: false, error: '定时任务已达上限（50 条），先删几条' };
    await replaceItems([...items, valid]);
    return { ok: true, item: { ...valid } };
  });
}

export function removeWakeup(id) {
  return serialize(async () => {
    const want = String(id ?? '');
    const next = items.filter((it) => it.id !== want);
    const removed = next.length !== items.length;
    const cancelled = await cancel(want);
    if (removed) await replaceItems(next);
    return { ok: removed || Boolean(cancelled?.length), count: items.length };
  });
}

export function setWakeupEnabled(id, enabled) {
  return serialize(async () => {
    const want = String(id ?? '');
    const item = items.find((it) => it.id === want);
    if (!item) return { ok: false, error: '任务不存在' };
    const updated = { ...item, enabled: enabled === true };
    if (updated.enabled) await enable(want);
    else await cancel(want);
    await replaceItems(items.map((it) => it === item ? updated : it));
    return { ok: true, item: updated };
  });
}

export function disableAllWakeups() {
  return serialize(async () => {
    const enabled = items.filter((it) => it.enabled !== false);
    await cancel(null, enabled.map((it) => it.id));
    await replaceItems(items.map((it) => ({ ...it, enabled: false })));
    return { ok: true, disabled: enabled.length, count: items.length };
  });
}

export function __setItemsForTest(next) {
  items = sanitizeItems(next);
  return items.length;
}

export { REPEAT_ONCE };
