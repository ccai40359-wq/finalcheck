// 「会话记录会不会被提交进用户仓库」对照探针（0.36.0）。
// 真 git 仓库 → 用 FinalCheck 的项目/会话模块把它登记成项目、建一个有内容的会话 → git add -A，
// 看暂存区里有没有 .finalcheck/ 下的文件。三种布局：项目=仓库根、项目=仓库子目录、项目不是仓库。
// 用法：node scripts/probe-git-exclude.mjs --root=<要测的仓库> --label=<名>
import { execFileSync } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const arg = (name, fallback) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const here = fileURLToPath(new URL('../', import.meta.url));
const root = path.resolve(arg('root', here));
const label = arg('label', path.basename(root));
const out = path.join(here, '.tmp', 'probe-git-exclude', label);
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
process.env.FINALCHECK_PROJECTS_FILE = path.join(out, 'projects.json');
const projects = await import(pathToFileURL(path.join(root, 'desktop/src/main/projects.mjs')).href);
const sessions = await import(pathToFileURL(path.join(root, 'desktop/src/main/sessions.mjs')).href);

const cases = [
  { name: '项目=仓库根', repo: 'repo-root', project: '' },
  { name: '项目=仓库子目录', repo: 'repo-sub', project: 'apps/web' },
  { name: '项目不是 git 仓库', repo: null, project: 'plain' }
];
const rows = [];
for (const c of cases) {
  const repoDir = c.repo ? path.join(out, c.repo) : null;
  const projectDir = repoDir ? path.join(repoDir, c.project) : path.join(out, c.project);
  await mkdir(projectDir, { recursive: true });
  if (repoDir) {
    git(repoDir, 'init', '-q');
    git(repoDir, 'config', 'user.email', 'probe@example.test');
    git(repoDir, 'config', 'user.name', 'probe');
    await writeFile(path.join(projectDir, 'README.md'), '# demo\n');
  }
  await projects.addProject(projectDir, { name: c.name });
  process.env.FINALCHECK_SESSIONS_DIR = projects.sessionDirOf(projectDir);
  const s = await sessions.newSession('含隐私的会话');
  await sessions.appendUserMessage(s.id, '这是我的私人对话内容，不该进仓库');
  let staged = [];
  let status = '';
  if (repoDir) {
    status = git(repoDir, 'status', '--porcelain');
    git(repoDir, 'add', '-A');
    staged = git(repoDir, 'diff', '--cached', '--name-only').split('\n').filter((f) => f.includes('.finalcheck/'));
  }
  rows.push({
    场景: c.name,
    'git status 里有 .finalcheck': repoDir ? /\.finalcheck/.test(status) : '—',
    'add -A 后暂存的会话文件数': repoDir ? staged.length : '—',
    通过: repoDir ? staged.length === 0 : true
  });
}
console.table(rows);
console.log(`RESULT ${JSON.stringify({ label, pass: rows.every((r) => r.通过), rows })}`);
