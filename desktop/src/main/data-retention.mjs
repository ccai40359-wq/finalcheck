// 0.35.4：只增不减的目录定期清理。
//
// 实测（用户机器，用了约一个月）：长输出存档 spill 410 个文件 51MB、工具截图 938 张、
// 后台任务日志 402 个、改前快照 21MB，全都从不清理。这里在启动后台删掉超过 RETENTION_DAYS 天的文件。
//
// 只删「文件修改时间」早于阈值的普通文件，再删因此变空的子目录；目录本身保留。
// 正在跑的后台任务一直在写日志，修改时间是新的，不会被删。
import { readdir, stat, unlink, rmdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export const RETENTION_DAYS = 30;
const DAY = 24 * 60 * 60 * 1000;

/** 需要定期清理的目录（不存在的会被跳过） */
export function retentionDirs(env = process.env, tmp = os.tmpdir()) {
  return [
    env.FINALCHECK_SPILL_DIR,
    env.FINALCHECK_SNAPSHOTS_DIR,
    path.join(tmp, 'finalcheck-shots'),
    path.join(tmp, 'finalcheck-bg-logs')
  ].filter(Boolean);
}

async function pruneDir(dir, cutoff, depth, out) {
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return false; }
  let empty = true;
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isSymbolicLink()) { empty = false; continue; } // 不跟链接，免得删到别处
    if (e.isDirectory()) {
      const sub = depth < 4 ? await pruneDir(full, cutoff, depth + 1, out) : false;
      if (sub) { try { await rmdir(full); out.dirs++; continue; } catch { /* 并发写入 */ } }
      empty = false;
      continue;
    }
    if (!e.isFile()) { empty = false; continue; }
    try {
      const s = await stat(full);
      if (s.mtimeMs < cutoff) { await unlink(full); out.files++; out.bytes += s.size; continue; }
    } catch { /* 被占用 / 已删 */ }
    empty = false;
  }
  return empty;
}

/**
 * 删掉 dirs 里超过 days 天没改过的文件。返回 { files, dirs, bytes }。
 * @param {{dirs?:string[], days?:number, now?:number}} [o]
 */
export async function pruneOldFiles({ dirs = retentionDirs(), days = RETENTION_DAYS, now = Date.now() } = {}) {
  const out = { files: 0, dirs: 0, bytes: 0 };
  const cutoff = now - days * DAY;
  for (const d of dirs) await pruneDir(d, cutoff, 0, out);
  return out;
}
