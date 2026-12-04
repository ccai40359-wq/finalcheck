// 项目在 git 仓库里时，<项目>/.finalcheck/（会话记录 / 记忆 / 本地数据库）要写进 .git/info/exclude（0.36.0）。
// 起因：在用户仓库里跑 FinalCheck 后 git status 一直挂着 .finalcheck/，一句 git add -A 就会把对话内容提交进去。
// 对照探针：scripts/probe-git-exclude.mjs（0.35.9 在仓库根 / 子目录两种布局下都会暂存会话文件，0.36.0 为 0）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { excludeDataDirFromGit } from '../desktop/src/main/projects.mjs';

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
function repo() {
  const dir = mkdtempSync(path.join(tmpdir(), 'fc-exclude-'));
  git(dir, 'init', '-q');
  return dir;
}
const exclude = (dir) => readFileSync(path.join(dir, '.git', 'info', 'exclude'), 'utf8');

test('项目=仓库根：写入 /.finalcheck/，git status 不再显示会话目录；重复调用不重复写', () => {
  const dir = repo();
  try {
    mkdirSync(path.join(dir, '.finalcheck', 'sessions'), { recursive: true });
    writeFileSync(path.join(dir, '.finalcheck', 'sessions', 's.jsonl'), '{"text":"私人对话"}\n');
    assert.match(git(dir, 'status', '--porcelain'), /\.finalcheck/);
    assert.equal(excludeDataDirFromGit(dir), true);
    assert.equal(excludeDataDirFromGit(dir), true);
    assert.equal(exclude(dir).match(/^\/\.finalcheck\/$/gm)?.length, 1);
    assert.doesNotMatch(git(dir, 'status', '--porcelain'), /\.finalcheck/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('项目=仓库子目录：只排除这个子目录下的 .finalcheck，路径用正斜杠、从仓库根锚定', () => {
  const dir = repo();
  try {
    const project = path.join(dir, 'apps', 'web');
    mkdirSync(path.join(project, '.finalcheck'), { recursive: true });
    writeFileSync(path.join(project, '.finalcheck', 'x.json'), '{}');
    excludeDataDirFromGit(project);
    assert.match(exclude(dir), /^\/apps\/web\/\.finalcheck\/$/m);
    git(dir, 'add', '-A');
    assert.equal(git(dir, 'diff', '--cached', '--name-only'), '');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('.git 是文件（worktree / submodule）时不动', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'fc-exclude-'));
  try {
    writeFileSync(path.join(dir, '.git'), 'gitdir: ../elsewhere\n');
    assert.equal(excludeDataDirFromGit(dir), false);
    assert.equal(existsSync(path.join(dir, '.git', 'info')), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('不在 git 仓库里：什么都不写，也不抛错', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'fc-exclude-'));
  try {
    // tmpdir 本身可能在某个仓库里（极少见）：只断言不抛错、不在项目里建 .git
    assert.doesNotThrow(() => excludeDataDirFromGit(dir));
    assert.equal(existsSync(path.join(dir, '.git')), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
