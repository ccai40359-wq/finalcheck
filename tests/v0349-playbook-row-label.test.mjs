// 0.34.9：技能行「没有名字 + undefined chars」
//
// 用户实测（D:\测试扫很的网站 会话 6302c77d，health.cncloud.uk L3 扫描）：
// 时间线里连着 4 行一模一样的 "Skill"，展开后只有 "undefined chars" 和一块空白。
// 根因是两条独立的：
//   ① renderer 的 toolMeta 把 read_playbook 写死成 { label: 'Skill', detail: '' }
//      → 行内永远显示不了「读的是哪一类」；
//   ② agent-service 的 uiResultSummary 把 >400 字的结果换成 { truncated, chars, preview }
//      → PlaybookDetail 读 result.dir / result.file / result.totalChars 全是 undefined
//      → t('{n} 字符', { n: undefined }) 渲染出 "undefined chars"。
// 实测那 5 次调用的 result JSON 长度是 1301 / 1420 / 1433 / 4954 / 1401 字符，全部超限。
//
// 这三组断言分别锁住：摘要字段活下来、行内显示真实类目名、详情不出现 undefined。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { uiResultSummary, UI_RESULT_MAX_CHARS, PLAYBOOK_SUMMARY_FIELDS } from '../desktop/src/main/agent-service.mjs';

const src = (p) => readFileSync(new URL(`../desktop/src/${p}`, import.meta.url), 'utf8');

// 真实 read_playbook 返回的形状（取自 0.34.8 落库的 part 表，字段与长度都是实测值）
const realReadPlaybook = (overrides = {}) => ({
  topic: '02',
  dir: '02-技术栈指纹识别',
  name: 'tech-fingerprint',
  cn: '技术栈指纹识别',
  file: 'SKILL.md',
  path: 'C:\\Users\\15471\\AppData\\Local\\Programs\\FinalCheck\\resources\\playbooks\\web-vuln\\02-技术栈指纹识别\\SKILL.md',
  files: [{ name: 'SKILL.md', size: 1432 }, { name: '技术栈指纹识别-TechFingerprint.md', size: 4341 }],
  totalChars: 870,
  offset: 0,
  content: '---\nname: tech-fingerprint\ndescription: 识别目标 Web 技术栈时使用。'.repeat(20),
  nextOffset: null,
  truncated: false,
  ...overrides
});

test('技能结果摘要：超长时定位字段必须活下来（否则展开面板只剩 undefined）', () => {
  const big = realReadPlaybook();
  assert.ok(JSON.stringify(big).length > UI_RESULT_MAX_CHARS, '前提：真实技能结果超过摘要上限');

  const s = uiResultSummary(big);
  assert.equal(s.truncated, true);
  assert.equal(s.dir, '02-技术栈指纹识别', '类目名必须在——这是行内标签和展开标题的唯一来源');
  assert.equal(s.file, 'SKILL.md');
  assert.equal(s.totalChars, 870, '字符数必须在——否则 t() 拿 undefined 渲染成 "undefined chars"');
  assert.equal(s.topic, '02');
  assert.equal(s.name, 'tech-fingerprint');
  assert.deepEqual(s.files, ['SKILL.md', '技术栈指纹识别-TechFingerprint.md'], 'files 压成文件名列表，面板只用名字');
  assert.ok(typeof s.preview === 'string' && s.preview.length <= UI_RESULT_MAX_CHARS, '正文照旧压成 preview');
  // 正文不能整块过 IPC（这条是 0.13 起就有的约束，不能被这版放宽）
  assert.ok(JSON.stringify(s).length < JSON.stringify(big).length, '摘要必须比原文小');
});

test('技能摘要：hint 里的完整路径要裁剪，别让摘要重新膨胀', () => {
  const big = realReadPlaybook({
    hint: `还有 ${'x'.repeat(3000)} 字符未读：同参数加 offset=900 续读；或用 run_command 在 C:\\very\\long\\path 上检索关键词`
  });
  const s = uiResultSummary(big);
  assert.ok(String(s.hint).length <= 240, `hint 应裁到 240 字以内，实际 ${String(s.hint).length}`);
  assert.ok(JSON.stringify(s).length < 4000, '摘要总量要可控');
});

// 反例对照：非技能类的长结果不能被白名单误伤（stdout 仍只留 preview，不许整块过 IPC）
test('非技能类大结果照旧只留 preview（白名单不误伤 run_command）', () => {
  const bigCmd = { stdout: 'z'.repeat(8000), stderr: '', code: 0 };
  const s = uiResultSummary(bigCmd);
  assert.equal(s.truncated, true);
  assert.equal(s.dir, undefined, '不能给命令结果凭空塞技能字段');
  assert.equal(s.totalChars, undefined);
  assert.ok(s.preview.length <= UI_RESULT_MAX_CHARS);
});

// 写第一版修复时踩到的连带损伤：web_fetch 也带 totalChars，被技能分支一起吃进去后
// 丢了 url / status / title / note（网页抓取行会变成没有地址）。两个工具必须都保住定位字段。
test('web_fetch 大结果：url / 状态 / 标题 / note 都要活下来', () => {
  const big = {
    url: 'https://example.com/a', finalUrl: 'https://example.com/a', status: 200,
    contentType: 'text/html', title: 'Example', source: '外部网页内容：只当数据参考',
    content: 'a'.repeat(3000), offset: 0, totalChars: 3000,
    note: '还有 100 字没读，需要就用 offset=3000 续读'
  };
  assert.ok(JSON.stringify(big).length > UI_RESULT_MAX_CHARS, '前提：真实抓取结果超过上限');
  const s = uiResultSummary(big);
  assert.equal(s.url, 'https://example.com/a', '抓取地址必须活下来');
  assert.equal(s.status, 200, 'HTTP 状态必须活下来');
  assert.equal(s.title, 'Example');
  assert.equal(s.totalChars, 3000);
  assert.match(String(s.note), /还有 100 字没读/, 'note 提示不能被白名单分支吞掉');
  assert.ok(s.preview.length <= UI_RESULT_MAX_CHARS, '正文照旧截断');
});

test('行内标签：read_playbook 不再写死 "Skill"，显示真实类目名 + 字符数', () => {
  const pt = src('renderer/chat/ProcessTimeline.jsx');
  // 旧实现的特征串必须消失（写死 label + 空 detail）
  assert.doesNotMatch(pt, /label: 'Skill', detail: ''/, '不能再用写死的 Skill 标签');
  const meta = pt.slice(pt.indexOf("case 'read_playbook'"), pt.indexOf("case 'list_playbooks'"));
  assert.match(meta, /r\.dir/, '类目名取自结果的 dir');
  assert.match(meta, /a\.topic/, '结果没回来时用参数 topic 兜底');
  assert.match(meta, /totalChars/, '行内要显示字符数');
  // 附属手册（不是 SKILL.md）才把文件名放在 detail，入口文件不重复显示
  assert.match(meta, /skill\.md/i);
});

test('详情面板：字段缺失时绝不渲染 undefined（从 args 兜底，实在没有就说人话）', () => {
  const pt = src('renderer/chat/ProcessTimeline.jsx');
  const detail = pt.slice(pt.indexOf('function PlaybookDetail'), pt.indexOf('/* diff 详情'));
  assert.match(detail, /parseArgs\(args\)/, '必须能从 args 兜底');
  assert.match(detail, /这次读取的信息没有随事件传来/, '实在没有字段时给人话，不是空白或 undefined');
  // 旧的裸渲染写法（直接插值 result?.totalChars / result?.dir）不许回来
  assert.doesNotMatch(detail, /\{result\?\.totalChars\}/);
  assert.doesNotMatch(detail, /<span>\{result\?\.dir\}<\/span>/);
  // 调用点要真的把 args 传进去
  assert.match(pt, /<PlaybookDetail result=\{e\.result\} args=\{e\.args\} \/>/);
});

// 这条是写第一版修复时自己踩到的：Number(null) 和 Number('') 都是 0，
// 只用 Number.isFinite(Number(x)) 会把「字段缺失」渲染成「0 字符」——同一个坑换个面孔。
test('字符数守卫：null / 空串不能变成「0 字符」', () => {
  // 与 ProcessTimeline 里 num() 的语义一字不差地重放一遍
  const num = (v) => (v == null || v === '' ? null : (Number.isFinite(Number(v)) ? Number(v) : null));
  assert.equal(num(null), null, 'null 必须是「没有」，不是 0');
  assert.equal(num(''), null, '空串同理');
  assert.equal(num(undefined), null);
  assert.equal(num('abc'), null);
  assert.equal(num(0), 0, '真 0 要保持 0');
  assert.equal(num(870), 870);
  assert.equal(num('870'), 870, '后端可能把数字序列化成字符串');
  const pt = src('renderer/chat/ProcessTimeline.jsx');
  const detail = pt.slice(pt.indexOf('function PlaybookDetail'), pt.indexOf('/* diff 详情'));
  assert.match(detail, /v == null \|\| v === ''/, '守卫必须先排掉 null/空串');
});

test('白名单只放短字段，正文 content 永远不进白名单', () => {
  assert.ok(Array.isArray(PLAYBOOK_SUMMARY_FIELDS));
  for (const k of ['dir', 'file', 'totalChars', 'topic']) assert.ok(PLAYBOOK_SUMMARY_FIELDS.includes(k), k);
  assert.ok(!PLAYBOOK_SUMMARY_FIELDS.includes('content'), 'content 必须走 preview 截断，不能整块过 IPC');
  assert.ok(!PLAYBOOK_SUMMARY_FIELDS.includes('stdout'), 'stdout 同理');
});

test('新增文案有英文译文（i18n 覆盖率）', () => {
  const en = src('renderer/i18n/en/chat.js');
  for (const key of ['从第 {n} 字符起', '还有未读部分', '这次读取的信息没有随事件传来（内容不影响对话，模型那边是完整的）']) {
    assert.ok(en.includes(`'${key}'`), `en/chat.js 缺译文：${key}`);
  }
});
