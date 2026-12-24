/** @author lzl */
import { test, expect, type Page, type Locator } from '@playwright/test';
import { randomBytes } from 'node:crypto';

function record(phase: string, stepId: string, value: unknown) {
  console.info(
    '[TEST_CONTEXT] ' +
      JSON.stringify({
        caseId: test.info().title.split(' ')[0],
        account: '配置测试账号',
        stepId,
        phase,
        [phase === 'before' ? 'input' : phase === 'resource' ? 'resources' : 'actual']: value,
      }),
  );
}
const button = (scope: Page | Locator, text: string) =>
  scope.locator('button:visible').filter({ hasText: new RegExp('^\\s*' + [...text].join('\\s*') + '\\s*$') });
const field = (p: Page, key: string) => p.locator('#form_item_' + key + ':visible');
const suffix = () => randomBytes(4).toString('hex').toUpperCase();

async function open(p: Page, path: string) {
  const route = '/#/business/partner/' + path + '/list';
  const list = '/admin/partner/' + path.replace('-', '/') + (path.includes('-') ? '/tree' : '/page');
  record('before', '打开' + path, route);
  const [res] = await Promise.all([p.waitForResponse((r) => new URL(r.url()).pathname === list), p.goto(route)]);
  const { code } = await res.json();
  record('actual', '打开' + path, { http: res.status(), code });
  expect(code).toBe(0);
  const main = p.locator('.partner-' + path.replace(/.*-category/, 'category') + '-page:visible');
  await expect(button(main, '新建').last()).toBeEnabled();
  return main;
}

async function save(p: Page, path: string, values: Record<string, string>, extra: object = {}) {
  const step = '新建' + path + (values.code ?? '');
  record('before', step, { ...values, ...extra });
  for (const [key, value] of Object.entries(values)) await field(p, key).fill(value);
  const [res] = await Promise.all([
    p.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/admin/partner/' + path), {
      timeout: 12000,
    }),
    button(p, '保存').last().click(),
  ]);
  const { code, data, msg } = await res.json();
  if (code === 0)
    record('resource', step, { path, id: data, ...values, ...extra, owner: '测试账号所在企业', state: '已创建' });
  record('actual', step, {
    http: res.status(),
    code,
    id: code === 0 ? data : undefined,
    error: code ? msg : undefined,
  });
  expect(code).toBe(0);
  expect(data).toMatch(/^\d+$/);
  return data as string;
}

async function invalid(p: Page, expected: string[], input: string) {
  let writes = 0;
  p.on('request', (r) => {
    if (r.method() === 'POST' && r.url().includes('/admin/partner/')) writes++;
  });
  record('before', '校验', input);
  await button(p, '保存').last().click();
  const errors = p.locator('.ant-form-item-explain-error:visible');
  await errors.nth(expected.length - 1).waitFor();
  const messages = await errors.allTextContents();
  record('actual', '校验', { messages, writes });
  expect(messages).toEqual(expect.arrayContaining(expected));
  expect(writes).toBe(0);
}

for (const [kind, label, prefix] of [
  ['factory', '加工厂', 'PF'],
  ['supplier', '供应商', 'PS'],
] as const) {
  const factory = kind === 'factory';
  const cat = kind + '-category';
  test(prefix + '-01 ' + label + '分类必填', async ({ page }) => {
    await button(await open(page, cat), '新建').click();
    await invalid(page, ['请填写分类编码', '请填写分类名称'], '分类编码、名称均空');
  });

  test(prefix + '-02 ' + label + '分类新建、查询与跨树隔离', async ({ page }) => {
    const code = prefix + 'C' + suffix(),
      name = factory ? '针织外协' : '梭织面料';
    await button(await open(page, cat), '新建').click();
    const id = await save(page, kind + '/category', { code, name });
    await page.goto('about:blank');
    for (const target of [cat, factory ? 'supplier-category' : 'factory-category']) {
      const main = await open(page, target);
      record('before', '筛选' + target, { code, id });
      await main.getByPlaceholder('分类编码 / 名称').fill(code);
      await button(main, '查询').click();
      const rows = main.locator('tr[data-row-key]:visible');
      if (target !== cat)
        await expect(main.getByText('暂无数据').first().or(main.locator('.ant-empty').first()).first()).toBeVisible();
      else await expect(main.locator('tr[data-row-key="' + id + '"]')).toContainText(name);
      const ids = await rows.evaluateAll((rs) => rs.map((r) => r.getAttribute('data-row-key')));
      record('actual', '筛选' + target, { count: ids.length, match: ids.includes(id) });
      expect(ids).toEqual(target === cat ? [id] : []);
    }
  });

  async function form(p: Page) {
    const main = await open(p, kind);
    if (factory) {
      record('before', '选加工类型', '整件车缝');
      await main.locator('.partner-factory-type__row').filter({ hasText: '整件车缝' }).click();
      await button(main, '新建').last().click();
      await expect(
        field(p, 'typeIds').locator('xpath=ancestor::div[contains(@class,"ant-form-item-control-input-content")]'),
      ).toContainText('整件车缝');
      record('actual', '选加工类型', '表单带入整件车缝');
    } else await button(main, '新建').last().click();
    await field(p, 'name').waitFor();
  }

  test(prefix + '-03 ' + label + '档案必填', async ({ page }) => {
    await form(page);
    await invalid(
      page,
      factory
        ? [
            '请输入加工厂名称',
            '请输入加工厂简称',
            '请输入档案邮箱地址',
            '请输入主联系人姓名',
            '请输入联系电话',
            '请输入联系地址',
          ]
        : ['请输入供应商名称'],
      '保留默认值直接保存',
    );
  });

  test(prefix + '-04 ' + label + '不选分类自动编号、精确回查和启停', async ({ page }) => {
    await archive(page, false);
  });

  test(prefix + '-05 ' + label + '多分类有序保存、启停' + (factory ? '' : '与两级审核'), async ({ page }) => {
    await archive(page, true);
  });

  async function archive(page: Page, linked: boolean) {
    const categories: { code: string; id: string }[] = [];
    if (linked) {
      for (const name of factory ? ['衬衫加工', '西服加工'] : ['棉麻面料', '丝绸面料']) {
        const code = prefix + 'C' + suffix();
        await button(await open(page, cat), '新建').click();
        const id = await save(page, kind + '/category', { code, name });
        categories.push({ code, id });
        await page.goto('about:blank');
      }
    }
    await form(page);
    if (linked) {
      record('before', '分类多选', categories);
      const search = field(page, 'categoryIds');
      await expect(search).toBeEnabled();
      await search.locator('xpath=ancestor::div[contains(@class,"ant-select-selector")]').click();
      for (const { code } of categories) {
        await search.fill(code);
        await page.locator('.ant-select-tree-title:visible').filter({ hasText: code }).click();
      }
      await field(page, 'name').click();
      const selected = page
        .locator('.ant-form-item:visible')
        .filter({ has: search })
        .locator('.ant-select-selection-item');
      await expect(selected).toHaveCount(2);
      const tags = await selected.allTextContents();
      record('actual', '分类多选', tags);
      expect(tags).toHaveLength(2);
      if (!factory) {
        record('before', '条码绑定', '开启，方向不手选');
        const toggle = field(page, 'isProviderBarcode');
        await expect(toggle).toHaveAttribute('aria-checked', 'false');
        await toggle.click();
        const direction = page.locator('.ant-form-item:visible').filter({ has: field(page, 'bindType') });
        record('actual', '条码绑定', await direction.innerText());
        await expect(direction).toContainText('入库');
      }
    }
    const serial = parseInt(suffix(), 16);
    const name = (factory ? '云栖制衣' : '锦川纺织') + '（第' + serial + '分部）';
    const values: Record<string, string> = { name };
    if (factory)
      Object.assign(values, {
        shortName: '云栖' + serial,
        email: 'office@example.com',
        contactName: '林知夏',
        contactPhone: '13800001234',
        address: '青禾路十八号',
        produceEfficiency: '2',
      });
    const id = await save(page, kind, values, {
      编码: '留空',
      分类: categories,
      条码绑定: factory ? undefined : linked,
      ...(factory ? { 加工类型: '整件车缝' } : { 供货类型: '面料' }),
    });
    await page.goto('about:blank');
    const main = await open(page, kind);
    record('before', '回查', { name, id });
    await main.getByPlaceholder(/^编码 \/ 名称/).fill(name);
    const response = () =>
      page.waitForResponse(
        (r) => new URL(r.url()).pathname === '/admin/partner/' + kind + '/page' && r.url().includes('keyword'),
        { timeout: 15000 },
      );
    const [res] = await Promise.all([response(), button(main, '查询').click()]);
    async function verify(r: typeof res, step: string, status: number) {
      const { code, data } = await r.json();
      const row = data?.list?.find((v: { id: string }) => v.id === id);
      record('actual', step, {
        code,
        total: data?.total,
        id: row?.id,
        number: row?.code,
        nameMatch: row?.name === name,
        status: row?.status,
        categoryIds: row?.categoryIds,
        typeIds: row?.typeIds,
        efficiency: row?.produceEfficiency,
        check: row?.checkState,
        finance: row?.financeState,
        barcode: row?.isProviderBarcode,
        direction: row?.bindType,
      });
      expect(code).toBe(0);
      expect(Number(data.total)).toBe(1);
      expect(row).toMatchObject({ id, name, status });
      expect(row.code).toMatch(new RegExp('^' + prefix));
      expect(row.categoryIds ?? []).toEqual(categories.map((c) => c.id));
      if (factory) expect(Number(row.produceEfficiency)).toBe(2);
      if (linked && !factory) expect(row).toMatchObject({ isProviderBarcode: 1, bindType: 1 });
      const line = main.locator('tr[data-row-key="' + id + '"]:visible');
      await expect(line).toContainText(row.code);
      await expect(line).toContainText(status ? '启用' : '停用');
      return { line, row };
    }
    let { line, row } = await verify(res, '回查', 1);
    for (const status of [0, 1]) {
      const action = status ? '启用' : '停用';
      record('before', action, { id, status });
      await line.locator('input[type=checkbox]').check();
      await button(main, action).first().click();
      const [write, refresh] = await Promise.all([
        page.waitForResponse((r) => r.url().endsWith('/' + kind + '/status')),
        response(),
        page.locator('.ant-modal-confirm:visible .ant-btn-primary').click(),
      ]);
      expect((await write.json()).code).toBe(0);
      ({ line, row } = await verify(refresh, action, status));
    }
    if (linked && !factory) {
      for (const [action, path, check, finance] of [
        ['审核', 'approval', 1, 0],
        ['财务审核', 'finance-approval', 1, 1],
        ['撤财审', 'finance-approval', 1, 0],
        ['撤审', 'approval', 0, 0],
      ] as const) {
        record('before', action, { id, check: row.checkState, finance: row.financeState });
        await line.locator('input[type=checkbox]').check();
        await button(main, action).first().click();
        const [write, refresh] = await Promise.all([
          page.waitForResponse((r) => r.url().endsWith('/supplier/' + path)),
          response(),
          page.locator('.ant-modal-confirm:visible .ant-btn-primary').click(),
        ]);
        expect((await write.json()).code).toBe(0);
        ({ line, row } = await verify(refresh, action, 1));
        expect(row).toMatchObject({ checkState: check, financeState: finance });
      }
    }
  }
}
