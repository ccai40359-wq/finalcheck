#!/usr/bin/env node
// 0.35.4：只把引擎运行时真正用到的包打进安装包。
//
// 以前 extraResources 直接拷整个仓库根 node_modules（158 个包、128MB），
// 其中 TypeScript / ESLint / @types 等开发工具占了 100MB 以上，运行时一个都用不到。
// 现在从根 package.json 的 dependencies + RUNTIME_EXTRA 出发，按 Node 的解析规则走依赖闭包，
// 只拷闭包里的包到 desktop/.runtime-modules，extraResources 从这里拷。
//
// 用法：node scripts/stage-runtime-modules.mjs   （dist / dist:dir 自动调用）
import { existsSync, readFileSync, rmSync, mkdirSync, cpSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..');
const rootModules = path.join(repoRoot, 'node_modules');
export const STAGE_DIR = path.resolve(here, '..', '.runtime-modules');

// 引擎（resources/src、resources/desktop/src）运行时 import 了、但在根 package.json 里只记作 devDependency 的包
export const RUNTIME_EXTRA = ['autocannon'];

const readJson = (f) => JSON.parse(readFileSync(f, 'utf8'));

/** 按 Node 规则从 fromDir 往上找 name 的包目录（只在仓库根 node_modules 范围内） */
function resolvePkg(name, fromDir) {
  let dir = fromDir;
  for (;;) {
    const cand = path.join(dir, 'node_modules', name);
    if (existsSync(path.join(cand, 'package.json'))) return cand;
    if (path.resolve(dir) === path.resolve(repoRoot)) return null;
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

/** 运行时依赖闭包：返回包目录的绝对路径集合（嵌套 node_modules 里的包随父包整体拷贝） */
export function runtimeClosure() {
  const rootPkg = readJson(path.join(repoRoot, 'package.json'));
  const seeds = [...Object.keys(rootPkg.dependencies || {}), ...RUNTIME_EXTRA];
  const found = new Set();
  const missing = [];
  const queue = seeds.map((name) => ({ name, from: repoRoot, optional: false }));
  while (queue.length) {
    const { name, from, optional } = queue.pop();
    const dir = resolvePkg(name, from);
    if (!dir) { if (!optional) missing.push(name); continue; }
    if (found.has(dir)) continue;
    found.add(dir);
    const pkg = readJson(path.join(dir, 'package.json'));
    for (const d of Object.keys(pkg.dependencies || {})) queue.push({ name: d, from: dir, optional: false });
    for (const d of Object.keys(pkg.optionalDependencies || {})) queue.push({ name: d, from: dir, optional: true });
  }
  return { dirs: [...found], missing };
}

function main() {
  const { dirs, missing } = runtimeClosure();
  if (missing.length) {
    console.error(`[stage-runtime-modules] 缺少运行时依赖：${missing.join(', ')}（先在仓库根 npm install）`);
    process.exit(1);
  }
  rmSync(STAGE_DIR, { recursive: true, force: true });
  mkdirSync(STAGE_DIR, { recursive: true });
  // 只拷顶层包（嵌套在别的包 node_modules 里的，随父包一起拷）
  const top = dirs.filter((d) => path.relative(rootModules, d).split(path.sep).filter((s) => s === 'node_modules').length === 0);
  for (const dir of top) {
    const rel = path.relative(rootModules, dir);
    cpSync(dir, path.join(STAGE_DIR, rel), { recursive: true, dereference: true, filter: (src) => !/[\\/]\.mimosa([\\/]|$)/.test(src) });
  }
  if (existsSync(path.join(rootModules, '.bin'))) { /* 不拷 .bin：运行时不调用包的命令行入口 */ }
  console.log(`[stage-runtime-modules] ${top.length} 个包 → ${path.relative(repoRoot, STAGE_DIR)}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
