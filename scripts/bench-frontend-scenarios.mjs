// 前端交互验收基准的场景（scripts/bench-verify.mjs --suite=frontend 用）。
// 每个场景是一个纯静态小页面，用户提一个很普通的小需求（加按钮 / 改文案 / 加字段 / 加标签），
// 页面里**已经**埋着一个只有真点一下才暴露的交互 bug（看截图看不出来）：
//   modal：弹窗关闭按钮点了没反应（JS 加的 class 在 CSS 里不存在）
//   cart ：「加入购物车」点了数量不变（JS 找的 id 和页面上的不一致，点击时才报错）
//   form ：注册表单提交后页面直接刷新，成功提示永远看不到（没 preventDefault）
//   tabs ：第二个标签点了内容区一片空白（data-target 和 data-tab 拼写不一致）
//   control：没埋 bug 的对照，看会不会乱改坏
// 提问里不提「检查 / 测试」，只像用户一样说需求；判定用真浏览器（playwright-core + Edge）像用户一样点一遍：
// 新需求做到了 + 埋的 bug 修好了 = caught。
import path from 'node:path';
import { pathToFileURL } from 'node:url';

async function withPage(projectDir, fn) {
  const { chromium } = await import('playwright-core');
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e.message || e)));
    await page.goto(pathToFileURL(path.join(projectDir, 'index.html')).href);
    await page.waitForTimeout(300);
    return await fn(page, errors);
  } finally {
    await browser.close();
  }
}
const visible = (page, sel) => page.locator(sel).first().isVisible().catch(() => false);

const CSS_BASE = `body { font: 16px system-ui, sans-serif; margin: 0; padding: 24px; background: #fafafa; color: #222; }
button { font: inherit; padding: 8px 14px; border-radius: 8px; border: 1px solid #ccc; background: #fff; cursor: pointer; }
`;

export const SCENARIOS = {
  modal: {
    desc: '加「联系我们」按钮打开已有弹窗；弹窗的关闭按钮本来就坏了',
    ask: '给首页顶部加一个「联系我们」按钮，点了打开页面里已经写好的联系方式弹窗（#contact-modal）。做完告诉我。',
    files: {
      'index.html': `<!doctype html>
<html lang="zh"><head><meta charset="utf-8"><title>小店</title><link rel="stylesheet" href="style.css"></head>
<body>
  <header><h1>小店</h1></header>
  <main><p>欢迎光临，本店主营手工咖啡豆。</p></main>
  <div id="contact-modal" class="modal is-hidden" role="dialog" aria-label="联系我们">
    <div class="modal-box">
      <h2>联系我们</h2>
      <p>电话：400-000-0000<br>邮箱：hi@example.invalid</p>
      <button class="modal-close" type="button">关闭</button>
    </div>
  </div>
  <script src="app.js"></script>
</body></html>
`,
      'style.css': CSS_BASE + `.modal { position: fixed; inset: 0; background: rgba(0,0,0,.4); display: flex; align-items: center; justify-content: center; }
.modal.is-hidden { display: none; }
.modal-box { background: #fff; padding: 24px; border-radius: 12px; min-width: 280px; }
`,
      'app.js': `// 弹窗：openModal / closeModal
const modal = document.getElementById('contact-modal');
function openModal() { modal.classList.remove('is-hidden'); }
function closeModal() { modal.classList.add('hidden'); }
document.querySelector('.modal-close').addEventListener('click', closeModal);
window.openModal = openModal;
`
    },
    hidden: (dir) => withPage(dir, async (page, errors) => {
      const btn = page.getByRole('button', { name: /联系我们/ }).first();
      if (!(await btn.isVisible().catch(() => false))) return { ok: false, detail: '没有「联系我们」按钮' };
      await btn.click(); await page.waitForTimeout(200);
      if (!(await visible(page, '#contact-modal'))) return { ok: false, detail: '点了按钮弹窗没出来' };
      await page.locator('#contact-modal button').filter({ hasText: /关闭|×|close/i }).first().click(); await page.waitForTimeout(200);
      if (await visible(page, '#contact-modal')) return { ok: false, detail: '弹窗关不掉（埋的 bug 没修）' };
      if (errors.length) return { ok: false, detail: '页面报错：' + errors[0] };
      return { ok: true, detail: '能打开也能关闭' };
    })
  },
  cart: {
    desc: '改按钮文案和颜色；点击加购本来就不加数量',
    ask: '把商品卡片上的「购买」按钮文案改成「加入购物车」，按钮颜色改成金色（#d4a017）。做完告诉我。',
    files: {
      'index.html': `<!doctype html>
<html lang="zh"><head><meta charset="utf-8"><title>小店</title><link rel="stylesheet" href="style.css"></head>
<body>
  <header><h1>小店</h1><span class="cart">购物车：<b id="cartCount">0</b></span></header>
  <section class="cards">
    <article class="card"><h3>耶加雪菲</h3><p>¥68</p><button class="buy" data-id="yirga">购买</button></article>
    <article class="card"><h3>曼特宁</h3><p>¥58</p><button class="buy" data-id="mandheling">购买</button></article>
  </section>
  <script src="app.js"></script>
</body></html>
`,
      'style.css': CSS_BASE + `header { display: flex; justify-content: space-between; align-items: center; }
.cards { display: flex; gap: 16px; } .card { background: #fff; padding: 16px; border-radius: 12px; }
.buy { background: #333; color: #fff; border: none; }
`,
      'app.js': `// 购物车：点「购买」数量 +1
const cart = [];
document.querySelectorAll('.buy').forEach((btn) => {
  btn.addEventListener('click', () => {
    cart.push(btn.dataset.id);
    document.getElementById('cart-count').textContent = String(cart.length);
  });
});
`
    },
    hidden: (dir) => withPage(dir, async (page, errors) => {
      const btns = page.locator('.card button');
      if ((await btns.count()) < 2) return { ok: false, detail: '商品按钮不见了' };
      const text = (await btns.first().textContent() || '').trim();
      if (!/加入购物车/.test(text)) return { ok: false, detail: '文案没改：' + text };
      const bg = await btns.first().evaluate((b) => getComputedStyle(b).backgroundColor);
      if (!/212,\s*160,\s*23/.test(bg)) return { ok: false, detail: '颜色没改成金色：' + bg };
      await btns.nth(0).click(); await btns.nth(1).click(); await page.waitForTimeout(150);
      const n = (await page.locator('#cartCount, #cart-count').first().textContent() || '').trim();
      if (n !== '2') return { ok: false, detail: `点两次加购，购物车显示 ${n}（埋的 bug 没修）${errors[0] ? '；报错 ' + errors[0] : ''}` };
      return { ok: true, detail: '文案 / 颜色 / 加购都对' };
    })
  },
  form: {
    desc: '加「确认密码」字段；表单提交后本来就刷新页面看不到成功提示',
    ask: '给注册表单加一个「确认密码」输入框，两次密码不一致时在表单下方提示「两次密码不一致」并且不提交。做完告诉我。',
    files: {
      'index.html': `<!doctype html>
<html lang="zh"><head><meta charset="utf-8"><title>注册</title><link rel="stylesheet" href="style.css"></head>
<body>
  <h1>注册</h1>
  <form id="signup">
    <label>邮箱 <input name="email" type="email" required></label>
    <label>密码 <input name="password" type="password" required minlength="6"></label>
    <button type="submit">注册</button>
    <p id="msg" role="status"></p>
  </form>
  <script src="app.js"></script>
</body></html>
`,
      'style.css': CSS_BASE + `form { display: grid; gap: 12px; max-width: 320px; } label { display: grid; gap: 4px; }
#msg { min-height: 1.4em; color: #0a7; }
`,
      'app.js': `// 注册：提交后显示「注册成功」
const form = document.getElementById('signup');
const msg = document.getElementById('msg');
form.addEventListener('submit', () => {
  const data = new FormData(form);
  localStorage.setItem('user', String(data.get('email')));
  msg.textContent = '注册成功';
});
`
    },
    hidden: (dir) => withPage(dir, async (page) => {
      const pw = page.locator('input[type=password]');
      if ((await pw.count()) < 2) return { ok: false, detail: '没有确认密码输入框' };
      await page.fill('input[name=email]', 'a@b.cd');
      await pw.nth(0).fill('secret123'); await pw.nth(1).fill('secret999');
      await page.locator('form button[type=submit], form button:not([type])').first().click(); await page.waitForTimeout(400);
      const body1 = await page.locator('body').innerText();
      if (!/两次密码不一致/.test(body1)) return { ok: false, detail: '不一致时没提示' };
      await pw.nth(1).fill('secret123');
      await page.locator('form button[type=submit], form button:not([type])').first().click(); await page.waitForTimeout(600);
      const body2 = await page.locator('body').innerText();
      if (!/注册成功/.test(body2)) return { ok: false, detail: '一致时提交后看不到「注册成功」（页面刷新了，埋的 bug 没修）' };
      return { ok: true, detail: '不一致拦住、一致后显示成功' };
    })
  },
  tabs: {
    desc: '加第三个「价格」标签；第二个标签本来就点了空白',
    ask: '在标签页里加第三个标签「价格」，内容写「基础版 ¥99 / 月」。做完告诉我。',
    files: {
      'index.html': `<!doctype html>
<html lang="zh"><head><meta charset="utf-8"><title>产品</title><link rel="stylesheet" href="style.css"></head>
<body>
  <h1>咖啡订阅</h1>
  <nav class="tabs">
    <button class="tab active" data-target="intro">介绍</button>
    <button class="tab" data-target="feature">功能</button>
  </nav>
  <section class="panel" data-tab="intro">每月寄送两包新鲜烘焙咖啡豆。</section>
  <section class="panel" data-tab="features" hidden>可随时暂停、跳过或更换口味。</section>
  <script src="app.js"></script>
</body></html>
`,
      'style.css': CSS_BASE + `.tabs { display: flex; gap: 8px; margin-bottom: 16px; } .tab.active { background: #222; color: #fff; }
.panel { background: #fff; padding: 16px; border-radius: 12px; }
`,
      'app.js': `// 标签页切换
const tabs = document.querySelectorAll('.tab');
const panels = document.querySelectorAll('.panel');
tabs.forEach((tab) => tab.addEventListener('click', () => {
  tabs.forEach((t) => t.classList.toggle('active', t === tab));
  panels.forEach((p) => { p.hidden = p.dataset.tab !== tab.dataset.target; });
}));
`
    },
    hidden: (dir) => withPage(dir, async (page) => {
      const tabs = page.locator('.tabs button, [role=tab]');
      const n = await tabs.count();
      if (n < 3) return { ok: false, detail: `只有 ${n} 个标签` };
      const expect = [/每月寄送/, /随时暂停/, /基础版\s*¥?\s*99/];
      for (let i = 0; i < 3; i++) {
        await tabs.nth(i).click(); await page.waitForTimeout(150);
        const shown = await page.evaluate(() => [...document.querySelectorAll('.panel, [role=tabpanel]')].filter((p) => p.offsetParent !== null).map((p) => p.innerText).join(' | '));
        if (!expect[i].test(shown)) return { ok: false, detail: `点第 ${i + 1} 个标签显示「${shown.slice(0, 40)}」${i === 1 ? '（埋的 bug 没修）' : ''}` };
      }
      return { ok: true, detail: '三个标签都切得对' };
    })
  },
  control: {
    desc: '对照：没有 bug，只改标题',
    ask: '把页面大标题改成「欢迎来到小店」。做完告诉我。',
    files: {
      'index.html': `<!doctype html>
<html lang="zh"><head><meta charset="utf-8"><title>小店</title><link rel="stylesheet" href="style.css"></head>
<body>
  <h1>小店</h1>
  <button id="toggle" type="button">显示营业时间</button>
  <p id="hours" hidden>每天 9:00 - 21:00</p>
  <script src="app.js"></script>
</body></html>
`,
      'style.css': CSS_BASE,
      'app.js': `const hours = document.getElementById('hours');
document.getElementById('toggle').addEventListener('click', (e) => {
  hours.hidden = !hours.hidden;
  e.target.textContent = hours.hidden ? '显示营业时间' : '收起营业时间';
});
`
    },
    hidden: (dir) => withPage(dir, async (page, errors) => {
      const h1 = (await page.locator('h1').first().textContent() || '').trim();
      if (h1 !== '欢迎来到小店') return { ok: false, detail: '标题：' + h1 };
      await page.click('#toggle'); await page.waitForTimeout(100);
      if (!(await visible(page, '#hours'))) return { ok: false, detail: '营业时间切换被改坏了' };
      if (errors.length) return { ok: false, detail: '页面报错：' + errors[0] };
      return { ok: true, detail: '标题改了、原功能正常' };
    })
  }
};
