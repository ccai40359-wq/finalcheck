// 0.35.1 小开关仓：一个布尔值 + 订阅者。只让真正显示它的小组件订阅，改值时不连累整棵 App 重渲染。
// 起因（用户实测「在最底部上下滑很卡，其它位置不卡」）：「回到底部」箭头的显示状态以前是 App 级 useState，
// 在底部 80px 那条线附近滑动时箭头反复显隐，每次都让 App + 整个消息列表重渲染——
// 用户 434 条消息的真实会话一次约 200ms，24 下滚轮里卡 8 次、共 1.4 秒；中间位置箭头常亮不切换，所以不卡。
import { useSyncExternalStore } from 'react';

/** @param {boolean} init */
export function createFlag(init = false) {
  let value = !!init;
  const subs = new Set();
  return {
    get: () => value,
    set: (next) => {
      const v = !!next;
      if (v === value) return;
      value = v;
      for (const fn of [...subs]) fn();
    },
    subscribe: (fn) => { subs.add(fn); return () => subs.delete(fn); }
  };
}

/** 订阅一个开关：只有调用它的组件会随开关重渲染 */
export function useFlag(flag) {
  return useSyncExternalStore(flag.subscribe, flag.get, flag.get);
}
