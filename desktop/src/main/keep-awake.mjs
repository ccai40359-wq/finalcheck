// 任务运行期间不让系统睡眠（0.36.0）。
//
// 实测：fcloud 开发会话里一轮任务 0:51 跑到一半电脑进入睡眠，8:32 才唤醒——
// 这一轮记账 487 分钟，其中 461 分钟是机器睡着。agent 在跑的时候用户往往正离开电脑。
// 做法：引用计数。任何一个 agent 回合在跑就持有 Electron powerSaveBlocker('prevent-app-suspension')
// ——只阻止系统睡眠，不阻止屏幕关闭/锁屏；全部回合结束立刻撤销，空闲时不影响电源策略。
// 配置 keepAwakeWhileRunning: false 可关闭。无头环境（CLI / 测试台）没有 Electron，自动成空操作。
import { createRequire } from 'node:module';

const requireNative = createRequire(import.meta.url);

function electronBlocker() {
  if (!process.versions.electron) return null;
  try {
    return requireNative('electron').powerSaveBlocker ?? null;
  } catch {
    return null;
  }
}

/**
 * @param {{ blocker?: { start(type: string): number, stop(id: number): void, isStarted(id: number): boolean } | null,
 *           enabled?: () => boolean, log?: (line: string) => void }} [options]
 */
export function createKeepAwake({ blocker = electronBlocker(), enabled = () => true, log = () => {} } = {}) {
  const holders = new Set();
  let blockId = null;

  function sync() {
    const want = holders.size > 0;
    if (want && blockId === null) {
      let on = true;
      try { on = enabled() !== false; } catch { /* 读配置失败按默认开启 */ }
      if (!on || !blocker) return;
      try { blockId = blocker.start('prevent-app-suspension'); } catch { blockId = null; }
      if (blockId !== null) log(`[keep-awake] 有回合在跑：已阻止系统睡眠（blocker ${blockId}，started=${blocker.isStarted(blockId)}）`);
    } else if (!want && blockId !== null) {
      try {
        if (blocker.isStarted(blockId)) blocker.stop(blockId);
        log(`[keep-awake] 回合都结束了：已恢复系统睡眠（blocker ${blockId}，started=${blocker.isStarted(blockId)}）`);
      } catch { /* 已停 */ }
      blockId = null;
    }
  }

  return {
    /** 开始一段需要保持唤醒的工作；返回的函数调用一次即释放（重复调用无副作用）。 */
    acquire(reason = 'agent-run') {
      const token = { reason };
      holders.add(token);
      sync();
      return () => {
        if (!holders.delete(token)) return;
        sync();
      };
    },
    get active() { return blockId !== null; },
    get holders() { return holders.size; }
  };
}
