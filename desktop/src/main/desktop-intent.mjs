const textOf = (message) => {
  const content = message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((part) => typeof part === 'string' ? part : part?.text || '').join(' ');
  return '';
};

function userDirective(message) {
  return textOf(message)
    .split(/\n(?:\s*\[附件\]|\s*<system-reminder>)/i, 1)[0]
    .replace(/\x60{3}[\s\S]*?\x60{3}|~{3}[\s\S]*?~{3}|^\s*>.*$/gm, ' ')
    .replace(/[“「『"][^”」』"\n]*[”」』"]|‘[^’\n]*’|(?<!\p{L})'[^'\n]+'(?!\p{L})|\x60[^\x60\n]+\x60/gu, ' ')
    .trim();
}

function userMessages(messages) {
  return (Array.isArray(messages) ? messages : []).filter((message) => message?.role === 'user');
}

const READ_ONLY = /(?:只|仅)(?:需要|要)?(?:读|读取|看(?:一眼|一下)?|检查|解释|分析|回答|汇报|列出|对比)(?:看)?|(?:别|不要|不许|无需|不需要|先别)(?:实际|动手|对.{0,6})?(?:修改|改动|更改|改(?:任何东西|东西|代码|文件|文档|配置|项目|$)|动(?:文件|代码|项目)?|写入|操作任何东西|运行|执行|提交|安装|发[送布])|\bread[- ]only\b|\b(?:just|only)\s+(?:explain|describe|review|inspect|read)\b|\b(?:do not|don't|never)\s+(?:edit|modify|write|change|run|execute|touch)\b/i;
const EXPLAIN_ONLY = /^(?:请|帮我|先)?\s*(?:只|仅)(?:解释|回答|分析)|\b(?:just|only)\s+(?:explain|describe)\b/i;
const THEN_ACT = /(?:然后|接着|之后|再|并且?)(?:帮我|给我|把.{1,24})?(?:修复|修改|改掉|改完|写入|落盘|执行|运行|安装|发布)|\b(?:then|and then)\s+(?:fix|edit|write|run|install|deploy)\b/i;
const AUDIT_REQUEST = /(?:^|[，。；,;\n])\s*(?:请|麻烦|现在|直接|帮我|给我|做一次|做一下|先|对|给|给这个|给当前|把|再|做|跑|来一次|\s)*(?:(?:当前|这个|整个|全仓|该)?(?:代码库|项目|仓库|程序|应用)(?:做一次|做一下|做个|做|跑|进行|的)?\s*)?(?:代码审计|源码审计|代码体检|项目体检|项目审计|审计|体检|验收|压测)(?!(?:报告|文档|文件|列表|工具|是什么|是什么意思))|\b(?:please\s+)?(?:audit|review|inspect)\s+(?:the|this|my)\s+(?:source|codebase|repository|repo|project)\b/i;

const INFORMATIONAL = /^(?:(?:请|帮我|先)?\s*(?:解释|说明|告诉我(?:怎么|如何|怎样)|什么是|怎样|怎么|如何)|(?:how\s+(?:do|can|should|would)\s+i|how\s+to|what\s+(?:is|does|would)|explain|describe)\b)/i;

export function analyzeTurnIntent(messages) {
  const latest = userMessages(messages).at(-1);
  if (!latest || latest.source) return { repositoryAudit: false, readOnly: false, writesFiles: false };
  const text = userDirective(latest);
  const explicitEdit = /(?:只|仅)(?:需要|要)?(?:改|修|写|更新)|\b(?:just|only)\s+(?:edit|fix|write|update)\b/i.test(text);
  const readOnly = READ_ONLY.test(text) && ((!explicitEdit && !THEN_ACT.test(text)) || EXPLAIN_ONLY.test(text));
  const repositoryAudit = !INFORMATIONAL.test(text) && AUDIT_REQUEST.test(text) && !/(?:不用|无需|不需要|别|不要|取消|停止|跳过|暂不).{0,6}(?:审计|体检|验收|压测)|\b(?:skip|don't|do not|no)\s+(?:the\s+)?(?:audit|review)\b/i.test(text);
  const writesFiles = !readOnly && /(?:改掉|修改|改动|替换|更新|新建|创建|删除|保存|落盘|写入|写|生成|改)\s*[^，。；,;\n]{0,20}(?:文件|源码|代码|配置|AGENTS\.md|\.[a-z0-9]{1,6}\b)|\b(?:write|edit|create|update|delete|patch)\b[^,;\n]{0,40}\b(?:file|files|source|config)\b/i.test(text);
  return { repositoryAudit, readOnly, writesFiles };
}

const DESKTOP_TARGET = /操控(?:电脑|桌面)|(?:电脑|桌面)(?:的)?(?:软件|应用|程序|客户端|窗口)|(?:桌面|电脑)(?:上|屏幕)|(?:桌面|电脑)本身|(?:电脑|桌面|整个)屏幕|(?:鼠标|键盘|任务栏|开始菜单)|(?:微信|企业微信|钉钉|飞书|记事本|计算器|资源管理器|文件管理器|剪映|远程桌面)|\b(?:word|excel|wps|powerpoint|notepad|calculator|photoshop|outlook|wechat|qq|desktop|mouse|keyboard|taskbar)\b/i;
const DESKTOP_ACTION = /操控|操作|控制|打开|启动|切换|点击|点(?:一下|开|选)|拖动|输入|键入|截(?:个)?屏|(?:发送|发个?|回复)消息|加粗|关闭|最小化|\b(?:open|launch|click|type|press|control|use|screenshot|close|focus)\b/i;
const DESKTOP_DENIAL = /(?:别|不要|无需|不用|不需要|禁止|停止|取消)(?:实际|再|去|使用)?(?:操控|操作|控制|截屏|截图|点击|打开|启动|关闭|最小化|打字|输入|拖动|发消息)|\b(?:do not|don't|stop|no)\s+(?:using|use|control|operate|click|touch|open|launch|type|close|press|focus|screenshot)\b/i;
const DESKTOP_REFERENCE = /(?:浏览器|网页|网页版|文档|公式|语法|格式|示例|Markdown|代码|\b(?:browser|page|formula|syntax|example)\b)/i;
const CONTINUE_DESKTOP = /^(?:请|那就|好[,， ]*)?(?:继续(?:吧|操作|操控|上一步)?|接着(?:操作|做)|continue|go ahead)[。！!. ]*$/i;

function directlyRequestsDesktop(message) {
  if (!message || message.source) return '';
  const text = userDirective(message);
  if (!text || INFORMATIONAL.test(text) || DESKTOP_DENIAL.test(text) || analyzeTurnIntent([message]).readOnly) return '';
  if (/^\/computer[-_ ]?use(?:\s|$)/i.test(text)) return 'computer-use';
  if (/^(?:请|帮我|先|现在|给我|在.{1,10})*\s*(?:(?:直接)?(?:操控|操作|控制)(?:一下|我的|本机|这台)?\s*(?:电脑|桌面|桌面软件|窗口)|(?:截(?:个)?屏|截图看看)(?:.{0,6}(?:我|本机|桌面|电脑))?$)/i.test(text)
    || /(?:操控|操作|控制)(?:一下|我的|本机|这台)?\s*(?:电脑|桌面)|(?:截(?:个)?屏|截图).{0,8}(?:我(?:的)?桌面|整个屏幕)/i.test(text)) return 'desktop-request';
  if (DESKTOP_REFERENCE.test(text)) return '';
  const target = text.match(DESKTOP_TARGET);
  return target && DESKTOP_ACTION.test(text) ? target[0] : '';
}

export function desktopIntent(messages, { cuActive = false } = {}) {
  const users = userMessages(messages);
  const latest = users.at(-1);
  const previous = users.at(-2);
  const why = directlyRequestsDesktop(latest);
  if (why) return { allowed: true, why };
  if (cuActive && !latest?.source && CONTINUE_DESKTOP.test(userDirective(latest)) && directlyRequestsDesktop(previous)) {
    return { allowed: true, why: 'cu-session' };
  }
  return { allowed: false, why: '' };
}

export const isDesktopTool = (name) => /^computer_/.test(String(name || ''));

export const CU_NOT_REQUESTED = {
  error: '用户这次没有要求操控电脑，桌面操控（computer_*）不可用——它会抢前台、打断用户。'
    + '网页相关的事用 browser_*（browser_screenshot 截网页、browser_snapshot 看结构、browser_click / browser_type 操作页面）；'
    + '文件和命令用 read_file / run_command。确实只能在桌面软件里完成时，先用 ask_user 问用户是否允许操控电脑。',
  deniedBy: 'cu-intent'
};

export const CU_STOPPED_BY_USER = {
  error: '用户按了「停止操控」（ESC）：本回合桌面操控已被叫停，不要再调用 computer_*。'
    + '用不需要桌面操控的方式把任务做完（browser_* / 文件 / 命令），做不到就直接告诉用户还差哪一步需要他自己操作。',
  deniedBy: 'cu-stopped'
};
