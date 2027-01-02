import type { Browser, BrowserContext } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

export const site = 'http://127.0.0.1:18300';
export const api = 'http://127.0.0.1:8300';

// 仅在原开发机上解开当前用户保存的测试态，不写明文文件，不共享其他来源。
export async function admin(browser: Browser, width: number, acceptDownloads = false): Promise<BrowserContext> {
  const file = process.env.DI_ADMIN_STATE;
  if (!file || process.env.BASE_URL !== site) throw Error('请先核实开发环境和同用户受保护的会话');
  const saved = spawnSync('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command',
    '$s=[Console]::In.ReadToEnd();[System.Net.NetworkCredential]::new("",(ConvertTo-SecureString $s)).Password'],
    { input: readFileSync(file), encoding: 'utf8', windowsHide: true, timeout: 15000, maxBuffer: 16_000_000 });
  if (saved.status || saved.stderr || !saved.stdout.trim()) throw Error('开发测试态不可用');
  let data;
  try {
    data = JSON.parse(Buffer.from(saved.stdout.trim(), 'base64').toString());
  } catch { throw Error('无法读取原开发测试态'); }
  const origins = data.state.origins.filter((entry: { origin: string }) => entry.origin === site);
  if (origins.length !== 1) throw Error('开发测试态来源不匹配');
  const cookies = data.state.cookies.filter((entry: { domain: string }) => entry.domain === '127.0.0.1');
  const ctx = await browser.newContext({
    storageState: { origins, cookies }, acceptDownloads, serviceWorkers: 'block',
    locale: 'zh-CN', viewport: { width, height: width === 390 ? 844 : 900 },
  });
  await ctx.routeWebSocket('**/*', socket => socket.close());
  await ctx.addInitScript(({ origin, session }: { origin: string; session: Record<string, string> }) => {
    if (location.origin === origin) {
      for (const [key, value] of Object.entries(session)) sessionStorage.setItem(key, value);
    }
  }, { origin: site, session: data.session });
  return ctx;
}
