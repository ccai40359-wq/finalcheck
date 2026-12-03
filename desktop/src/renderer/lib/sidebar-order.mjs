export const SIDEBAR_ORDER_KEY = 'finalcheck.sidebar-order.v1';

export function sidebarGroupKey(kind, projectId) {
  return JSON.stringify([kind, projectId ?? null]);
}

export function readSidebarOrders(storage) {
  try {
    const saved = JSON.parse((storage ?? globalThis.localStorage).getItem(SIDEBAR_ORDER_KEY));
    return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
  } catch {
    return {};
  }
}

export function applySidebarOrder(items, saved) {
  if (!Array.isArray(saved) || !saved.length) return items;

  const remaining = new Map(items.map((item) => [item.id, item]));
  if (remaining.size !== items.length) return items;
  const ordered = [];
  for (const entry of saved) {
    if (!Array.isArray(entry)) continue;
    const [id, pinned] = entry;
    const item = remaining.get(id);
    if (item && Boolean(item.pinned) === pinned) {
      ordered.push(item);
      remaining.delete(id);
    }
  }

  // New items and pin changes use their default slots. Fill the other slots in manual order.
  let index = 0;
  return items.map((item) => remaining.has(item.id) ? item : ordered[index++]);
}

export function moveSidebarItem(items, sourceId, targetId) {
  const from = items.findIndex((item) => item.id === sourceId);
  const to = items.findIndex((item) => item.id === targetId);
  if (from < 0 || to < 0 || from === to) return null;

  const next = [...items];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return { items: next, position: to + 1 };
}

export function saveSidebarOrder(orders, group, items, storage) {
  const next = { ...orders, [group]: items.map((item) => [item.id, Boolean(item.pinned)]) };
  (storage ?? globalThis.localStorage).setItem(SIDEBAR_ORDER_KEY, JSON.stringify(next));
  return next;
}
