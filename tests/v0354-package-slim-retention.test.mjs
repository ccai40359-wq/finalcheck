// 0.35.4：安装包瘦身 + 只增不减目录的定期清理 + 内置浏览器缓存上限
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, utimesSync, existsSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runtimeClosure, RUNTIME_EXTRA } from '../desktop/scripts/stage-runtime-modules.mjs';
import { pruneOldFiles, retentionDirs, RETENTION_DAYS } from '../desktop/src/main/data-retention.mjs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const names = (dirs) => new Set(dirs.map((d) => d.split(/[\\/]node_modules[\\/]/).pop().replace(/\\/g, '/')));

test('运行时依赖闭包：带上引擎要用的包，不带开发工具', () => {
  const { dirs, missing } = runtimeClosure();
  assert.deepEqual(missing, [], '闭包里没有缺包');
  const got = names(dirs);
  const rootDeps = Object.keys(JSON.parse(read('package.json')).dependencies);
  for (const n of [...rootDeps, ...RUNTIME_EXTRA, 'koffi']) assert.ok(got.has(n), `包含 ${n}`);
  for (const n of ['typescript', 'eslint', 'eslint-plugin-react-hooks', '@types/node', '@eslint/js', 'globals']) {
    assert.ok(!got.has(n), `不包含开发工具 ${n}`);
  }
});

test('打包配置：node_modules 从运行时闭包目录拷；Git 文档不打进去；dist 先生成闭包', () => {
  const pkg = JSON.parse(read('desktop/package.json'));
  const extra = pkg.build.extraResources;
  const nm = extra.find((x) => x.to === 'node_modules');
  assert.equal(nm.from, '.runtime-modules');
  assert.ok(!extra.some((x) => x.from === '../node_modules'), '不再拷整个根 node_modules');
  assert.ok(extra.find((x) => x.to === 'gitbash-full').filter.includes('!mingw64/share/doc/**'));
  for (const s of ['dist', 'dist:dir']) assert.match(pkg.scripts[s], /stage-runtime-modules\.mjs && electron-builder/);
  assert.match(read('.gitignore'), /^desktop\/\.runtime-modules\/$/m);
});

test('定期清理：只删超过保留天数的文件和因此变空的子目录，新文件和目录本身保留', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'fc-retention-'));
  try {
    const now = Date.now();
    const old = (now - (RETENTION_DAYS + 1) * 86400000) / 1000;
    mkdirSync(path.join(root, 'a', 'olddir'), { recursive: true });
    mkdirSync(path.join(root, 'a', 'mixed'), { recursive: true });
    const f = (rel, aged) => { const p = path.join(root, rel); writeFileSync(p, 'x'.repeat(10)); if (aged) utimesSync(p, old, old); return p; };
    const o1 = f('a/old.txt', true);
    const o2 = f('a/olddir/old.json', true);
    const o3 = f('a/mixed/old.json', true);
    const n1 = f('a/new.txt', false);
    const n2 = f('a/mixed/new.json', false);
    const r = await pruneOldFiles({ dirs: [path.join(root, 'a'), path.join(root, 'missing')], now });
    assert.equal(r.files, 3);
    assert.equal(r.bytes, 30);
    for (const p of [o1, o2, o3]) assert.ok(!existsSync(p), `删掉 ${path.basename(p)}`);
    for (const p of [n1, n2]) assert.ok(existsSync(p), `保留 ${path.basename(p)}`);
    assert.ok(!existsSync(path.join(root, 'a', 'olddir')), '变空的子目录删掉');
    assert.ok(existsSync(path.join(root, 'a')), '根目录保留');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('定期清理的目录：存档 / 快照 / 截图 / 后台日志；不碰会话和配置', () => {
  const dirs = retentionDirs({ FINALCHECK_SPILL_DIR: 'S', FINALCHECK_SNAPSHOTS_DIR: 'P', FINALCHECK_SESSIONS_DIR: 'X' }, 'T');
  assert.deepEqual(dirs, ['S', 'P', path.join('T', 'finalcheck-shots'), path.join('T', 'finalcheck-bg-logs')]);
});

test('接线：启动后台跑清理（不阻塞启动）；内置浏览器缓存设上限', () => {
  const idx = read('desktop/src/main/index.mjs');
  assert.match(idx, /appendSwitch\('disk-cache-size', String\(200 \* 1024 \* 1024\)\)/);
  assert.match(idx, /import\(engineUrl\('desktop\/src\/main\/data-retention\.mjs'\)\)[\s\S]{0,80}pruneOldFiles\(\)/);
  assert.match(idx, /\}, 60_000\)\.unref\?\.\(\);/);
});

test('跨项目路径识别：网址不当成盘符路径；中文标点截断路径', async () => {
  const { extractAbsolutePaths } = await import('../desktop/src/main/cross-project.mjs');
  assert.deepEqual(extractAbsolutePaths('用内置浏览器打开 http://127.0.0.1:17922/ 看看'), [], 'http:// 里的 p:// 不是 P 盘');
  assert.deepEqual(extractAbsolutePaths('打开 https://example.com/a/b 和 ftp://x/y'), []);
  assert.deepEqual(extractAbsolutePaths('顺便看 D:/other/README.md，然后改一下'), ['D:/other/README.md']);
  assert.deepEqual(extractAbsolutePaths('在 E:/work/a（旧的）里'), ['E:/work/a']);
  assert.deepEqual(extractAbsolutePaths('去改 C:/proj/x 里的东西'), ['C:/proj/x'], '正常盘符路径照旧识别');
});
