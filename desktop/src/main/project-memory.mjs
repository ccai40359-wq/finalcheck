// 项目根提供全局约定，子目录的 AGENTS.md 只适用于各自范围。
// remember_project 更新用户可编辑、可提交的项目规则。
import { randomUUID } from 'node:crypto';
import { lstat, open, readFile, realpath, rename, unlink } from 'node:fs/promises';
import path from 'node:path';

export const MEMORY_FILE = 'AGENTS.md';
const MAX_CHARS = 8000;
const MAX_MEMORY_SCAN_BYTES = 256 * 1024;
const RECENT_FACTS_CHARS = 1600;
const MAX_SCOPED_CHARS = 16000;
const pendingWrites = new Map();

const fileOf = (projectPath) => path.join(projectPath, MEMORY_FILE);

async function optional(operation) {
  try {
    return await operation();
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
}

function memoryEntry(file, raw, limit = MAX_CHARS, partial = false, keepFacts = false) {
  const text = raw.trim();
  if (!text) return null;
  const truncated = partial || text.length > limit;
  const note = partial ? '\n…[AGENTS.md 已截断；需要时用 read_file 读全文]'
    : `\n…[AGENTS.md 已截断，原文 ${text.length} 字符；需要时用 read_file 读全文]`;
  let snippet = text;
  if (truncated) {
    const facts = keepFacts ? recentFacts(text, limit - note.length) : '';
    snippet = text.slice(0, Math.max(0, limit - note.length - facts.length)) + note + facts;
  }
  return {
    file,
    text: snippet,
    chars: text.length,
    truncated
  };
}

function recentFacts(text, available) {
  const title = '\n\n已保存的项目记忆节选\n';
  let remaining = Math.min(RECENT_FACTS_CHARS, available) - title.length;
  const facts = [];
  for (const row of text.split(/\r?\n/).reverse()) {
    if (!/^- .+ <!-- \d{4}-\d{2}-\d{2} -->$/.test(row) || facts.includes(row)) continue;
    if (row.length + 1 > remaining) break;
    facts.unshift(row);
    remaining -= row.length + 1;
  }
  return facts.length ? title + facts.join('\n') : '';
}

async function regularFile(file) {
  const stat = await optional(() => lstat(file));
  if (stat && !stat.isFile()) throw new Error(`AGENTS.md 不是普通文件：${file}`);
  return stat;
}

export async function readProjectMemory(projectPath) {
  if (!projectPath) return null;
  const file = fileOf(projectPath);
  if (!await regularFile(file)) return null;
  return readScopedFile(file, MAX_CHARS, true);
}

function within(root, target) {
  const relative = path.relative(root, target);
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
}

async function readScopedFile(file, limit, keepFacts = false) {
  const stat = await optional(() => lstat(file));
  if (!stat?.isFile()) return null;
  // A bounded byte prefix leaves enough room for UTF-8 before limiting characters.
  const handle = await optional(() => open(file, 'r'));
  if (!handle) return null;
  try {
    const maxBytes = keepFacts ? MAX_MEMORY_SCAN_BYTES : MAX_CHARS * 4 + 4;
    const bytes = Buffer.alloc(Math.min(stat.size, maxBytes));
    const { bytesRead } = await handle.read(bytes);
    return memoryEntry(file, bytes.toString('utf8', 0, bytesRead), limit, stat.size > bytesRead, keepFacts);
  } finally { await handle.close(); }
}

export async function readScopedProjectMemory(projectPath, targetPath) {
  if (!projectPath || !targetPath) return [];
  const project = path.resolve(projectPath);
  const target = path.resolve(project, targetPath);
  if (!within(project, target)) return [];
  const root = await optional(() => realpath(project));
  if (!root) return [];

  const directories = [];
  let directory = root;
  for (const component of path.relative(project, target).split(path.sep).filter(Boolean)) {
    const next = path.join(directory, component);
    const stat = await optional(() => lstat(next));
    if (!stat) break;
    if (stat.isSymbolicLink()) return [];
    if (!stat.isDirectory()) break;
    directory = next;
    directories.push(directory);
  }
  // Reserve the available context for the most specific rules first.
  let remaining = MAX_SCOPED_CHARS;
  const entries = [];
  for (const scopedDir of directories.reverse()) {
    const resolved = await optional(() => realpath(scopedDir));
    if (!resolved || path.relative(scopedDir, resolved) !== '') continue;
    if (remaining < 120) {
      const file = fileOf(resolved);
      if ((await optional(() => lstat(file)))?.isFile()) {
        entries.push({ file, text: '作用域上下文已满。修改前请用 read_file 读取此 AGENTS.md。', truncated: true,
          relativePath: path.relative(root, file).split(path.sep).join('/') });
      }
      continue;
    }
    const entry = await readScopedFile(fileOf(resolved), Math.min(remaining, MAX_CHARS));
    if (!entry) continue;
    remaining -= entry.text.length;
    entries.push({ ...entry, relativePath: path.relative(root, entry.file).split(path.sep).join('/') });
  }
  return entries.reverse();
}

// 把一条事实插到「## 记忆」小节末尾；没有该小节就在文件末尾新建
function insertUnderSection(raw, section, line, eol) {
  const lines = raw.match(/[^\n]*\n|[^\n]+$/g) || [];
  const head = /^##\s*(.*?)\s*$/;
  let start = -1;
  for (let i = 0; i < lines.length; i++) if (head.exec(lines[i].trim())?.[1] === section) start = i;
  if (start === -1) {
    const gap = !raw ? '' : /\r?\n\r?\n$/.test(raw) ? '' : raw.endsWith('\n') ? eol : eol.repeat(2);
    return raw + gap + [`## ${section}`, '', line, ''].join(eol);
  }
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^#{1,2}\s/.test(lines[i])) { end = i; break; } // 下一个同级/更高级标题
  }
  let at = end;
  while (at > start + 1 && lines[at - 1].trim() === '') at--; // 插到本节最后一条非空之后
  const before = lines.slice(0, at).join('');
  return before + (before.endsWith('\n') ? '' : eol) + line + eol + lines.slice(at).join('');
}

async function writeAtomic(file, contents, mode) {
  const temporary = path.join(path.dirname(file), `.${MEMORY_FILE}.${randomUUID()}.tmp`);
  try {
    const handle = await open(temporary, 'wx', mode);
    try {
      await handle.writeFile(contents, 'utf8');
      await handle.sync();
    } finally { await handle.close(); }
    await rename(temporary, file);
  } finally { await optional(() => unlink(temporary)); }
}

function ruleVisibility(file, raw, line) {
  const bytes = Buffer.from(raw);
  const entry = memoryEntry(file, bytes.subarray(0, MAX_MEMORY_SCAN_BYTES).toString('utf8'), MAX_CHARS, bytes.length > MAX_MEMORY_SCAN_BYTES, true);
  return { visible: entry.text.includes(line), truncated: entry.truncated };
}

// AGENTS.md 是项目「宪法」：下次任何人/任何 agent 打开项目都该成立的事实，不是任务日志。
// 2026-11-18 用户实测：模型把一次 PPT 任务的产物清单（13 页、6 个质检脚本名…）整段写成一条记忆，
// PPT 一改这条就变成错误信息。所以：按类别分节 + 写入前校验 + 支持就地更新旧条目。
export const MEMORY_KINDS = {
  overview: '项目概况',   // 用途、技术栈、部署形态
  commands: '常用命令',   // 怎么启动 / 构建 / 测试 / 重新生成产物
  layout: '目录约定',     // 什么东西放哪（源码 vs 产物、生成目录不要手改）
  rules: '规范与禁忌',    // 代码风格、不许做的事、用户的长期偏好
  acceptance: '验收口径', // 默认档位、必须过的闸、交付标准
};

/**
 * 写入前校验：返回不合格原因（数组为空 = 合格）。只拦「下次读到会误导人」的写法。
 * @param {string} text
 */
export function lintMemoryFact(text) {
  const why = [];
  if (text.length > 220) why.push(`太长（${text.length} 字）：一条只写一个事实（≤220 字），清单类内容拆成「目录约定 + 常用命令」两三条`);
  if (/第\s*\d+\s*行|\bline\s+\d+\b|\.[a-z]{1,5}:\d+\b/i.test(text)) why.push('含行号：行号会漂，下次会把模型带到错误位置——写函数名/配置键名');
  if (/已修好|已修复|已完成|修好了|搞定|刚刚|刚才|这次|本次|本轮|今天|正在|下一步|待办|TODO|进行中/i.test(text)) why.push('是进度/一次性信息：下次读到会以为还没做或已经做完——只记长期成立的事实');
  if (/\d+\s*(?:页|个文件|个脚本|条|处|张|个用例|个测试|行代码)/.test(text)) why.push('含会变的数量（如「13 页」「6 个脚本」）：内容一改就过时——写「在哪、怎么生成」，不写数量');
  const paths = text.match(/[\w.-]+\/[\w./*-]+|[\w-]+\.(?:py|js|ts|mjs|html|css|pptx|pdf|png|json|md|sh)\b/g) || [];
  if (paths.length > 4) why.push(`像产物清单（列了 ${paths.length} 个文件）：只写目录和入口命令（如「源文件在 deck/src/，用 build_deck.py 重建」），具体文件名会变`);
  return why;
}

/**
 * 记一条项目事实（或就地更新旧事实）。
 * @param {string} projectPath
 * @param {string} fact
 * @param {{kind?: keyof MEMORY_KINDS, replace?: string, force?: boolean}} [opts]
 *   kind：分节（默认 rules）；replace：要被替换的旧条目里的一段原文（找不到就报错，不会静默追加）
 */
export async function rememberProject(projectPath, fact, { kind = 'rules', replace = '', section = null } = {}) {
  const text = String(fact || '').replace(/\s+/g, ' ').trim();
  if (!text) throw new Error('要记住的内容为空');
  if (!projectPath) throw new Error('当前没有项目，无法写入项目记忆');
  const problems = lintMemoryFact(text);
  if (problems.length) {
    return { added: false, rejected: true, error: `没写入 AGENTS.md：${problems.join('；')}。改写后再调用 remember_project。` };
  }
  const heading = section || MEMORY_KINDS[kind] || MEMORY_KINDS.rules;
  const file = fileOf(await realpath(projectPath));
  const key = process.platform === 'win32' ? file.toLowerCase() : file;
  const pending = pendingWrites.get(key) || Promise.resolve();
  const next = pending.catch(() => {}).then(() => saveProjectRule(file, text, heading, replace));
  pendingWrites.set(key, next);
  try {
    return await next;
  } finally {
    if (pendingWrites.get(key) === next) pendingWrites.delete(key);
  }
}

async function saveProjectRule(file, text, heading, replace) {
  const stat = await regularFile(file);
  const raw = stat ? await readFile(file, 'utf8') : '';
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const line = `- ${text} <!-- ${new Date().toISOString().slice(0, 10)} -->`;
  const old = String(replace || '').trim();
  if (old) {
    const lines = raw.match(/[^\n]*\n|[^\n]+$/g) || [];
    const matches = lines.map((row, index) => ({ row, index })).filter(({ row }) => /^\s*- +/.test(row) && row.includes(old));
    if (matches.length > 1) return { added: false, error: '匹配多个条目，请提供可唯一定位的原文' };
    const idx = matches[0]?.index ?? -1;
    if (idx < 0) return { added: false, error: `没找到要替换的旧条目（「${old.slice(0, 40)}」）：先 read_file 看 AGENTS.md 原文，复制旧条目里的一段文字再传 replace` };
    const before = lines[idx];
    lines[idx] = line + (before.match(/\r?\n$/)?.[0] || '');
    const updated = lines.join('');
    await writeAtomic(file, updated, stat?.mode);
    return { file, added: false, replaced: true, before: before.trim(), line, ...ruleVisibility(file, updated, line) };
  }
  const existing = raw.split(/\r?\n/).find((row) => row.trim().replace(/\s+<!-- .*? -->$/, '') === '- ' + text);
  if (existing) return { file, added: false, reason: 'AGENTS.md 里已有相同内容，未重复写入', ...ruleVisibility(file, raw, existing.trim()) };
  const updated = insertUnderSection(raw, heading, line, eol);
  await writeAtomic(file, updated, stat?.mode);
  return { file, added: true, section: heading, line, ...ruleVisibility(file, updated, line) };
}
