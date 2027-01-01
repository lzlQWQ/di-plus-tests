'use strict';
// 仅用于 AX-216 的独立 Node 进程。Playwright 默认強制所有标签聚焦，会掩盖真实切签。
// 装载时去掉唯一的强制聚焦调用。磁盘依赖、Edge 和被测页面不改动。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { registerHooks } = require('node:module');
const { pathToFileURL } = require('node:url');
const path = require('node:path');
const sha = '6BE5C2EA035554E9B184B1DBC7AA5E7F1FB428DD1B5C202022858DCFAE9BEE27';
const file = path.join(path.dirname(require.resolve('playwright-core/package.json')), 'lib/coreBundle.js');
const url = pathToFileURL(file).href;
const phrase = 'this._client.send("Emulation.setFocusEmulationEnabled", { enabled: true })';
const hash = source => createHash('sha256').update(source).digest('hex').toUpperCase();
const intact = () => assert.equal(hash(fs.readFileSync(file)), sha, 'Playwright 核心版本不匹配');
let count = 0;
if (require.main === module || process.env.DI_AXIS_NATIVE === '1') {
  intact();
  const hook = registerHooks({ load(u, context, next) {
    const result = next(u, context);
    if (u !== url) return result;
    const source = Buffer.from(result.source).toString('utf8');
    assert.equal(hash(source), sha);
    assert.equal(source.split(phrase).length, 2);
    count++;
    hook.deregister();
    return { ...result, source: source.replace(phrase, 'Promise.resolve()') };
  } });
}

async function sibling(page) {
  const ctx = page.context();
  const [other] = await Promise.all([ctx.waitForEvent('page', { timeout: 8000 }),
    page.evaluate(() => { window.open('about:blank', '_blank', 'noopener'); })]);
  assert(other.url() === 'about:blank' && other.context() === ctx && ctx.pages().length === 2);
  return other;
}

async function preflight(browser) {
  assert.equal(count, 1, '须以独立 AX-216 进程预加载本文件');
  intact();
  const ctx = await browser.newContext({ offline: true, serviceWorkers: 'block', acceptDownloads: false });
  try {
    await ctx.route('**/*', route => route.abort());
    await ctx.routeWebSocket('**/*', socket => socket.close());
    const first = await ctx.newPage();
    const second = await sibling(first);
    await first.bringToFront();
    await first.waitForFunction(() => !document.hidden);
    const trace = await first.evaluateHandle(() => {
      const fact = { hidden: 0, shown: 0, simulated: 0, frames: 0 };
      document.addEventListener('visibilitychange', event => {
        if (!event.isTrusted) fact.simulated++;
        else if (document.hidden) fact.hidden++;
        else {
          fact.shown++;
          requestAnimationFrame(() => {
            if (!document.hidden) fact.frames++;
            requestAnimationFrame(() => { if (!document.hidden) fact.frames++; });
          });
        }
      });
      return fact;
    });
    await second.bringToFront();
    await first.waitForFunction(f => document.hidden && f.hidden, trace, { polling: 80, timeout: 7000 });
    await first.bringToFront();
    await first.waitForFunction(f => !document.hidden && f.frames === 2, trace, { timeout: 7000 });
    const result = await trace.jsonValue();
    await trace.dispose();
    assert.deepEqual(result, { hidden: 1, shown: 1, simulated: 0, frames: 2 });
    return result;
  } finally {
    await ctx.close();
    intact();
  }
}

module.exports = { preflight, sibling, intact };
if (require.main === module) {
  // 无业务入口。直接执行时只在临时浏览器中运行空白页预检。
  (async () => {
    const browser = await require('playwright').chromium.launch({ channel: 'msedge', headless: true,
      args: ['--disable-background-networking', '--disable-component-update', '--disable-sync', '--no-proxy-server',
        '--host-resolver-rules=MAP * ~NOTFOUND', '--disable-features=Translate'] });
    try { console.log('AX-216 BLANK', await preflight(browser)); }
    finally { await browser.close(); }
  })().catch(error => { console.error('AX-216 BLANK STOP', error.name); process.exitCode = 1; });
}
