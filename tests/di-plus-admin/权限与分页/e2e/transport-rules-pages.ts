import { expect, type Locator, type Page, type Response } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { isDeepStrictEqual as same } from 'node:util';
import { site, api } from './context';

export const transportBatch = 'DEMO-DV-0102A';
export const transportSteps = ['create','reject-text','reject-min','reject-max','lower','upper','clear','disable'] as const;
export type TransportStep = typeof transportSteps[number];
export type TransportState = {
  id: string; version: number; disabled: boolean; text: string; number: string;
  textCode: string; numberCode: string; revision: number;
};
export type TransportIO = {
  quiet(): Promise<void>;
  snapshot(): TransportState;
  download(): void;
  picker(): void;
  write(step: TransportStep, expected: {
    method: 'POST' | 'PUT'; path: string; body?: object; file?: Buffer; expectedCode: 0 | 30001;
  }, click: () => Promise<void>): Promise<{ status: number; code: number; data?: unknown; msg?: string }>;
};

const transport = '/admin/basic/transport';
const workspace = '/admin/pageFields/basicTransport';
const address = site + '/#/business/basic/transport/list';
const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const textName = '演练款号0102A', numberName = '演练数量0102A';
const cases = {
  'reject-text': [0, 'KH23', '1', '「'+textName+'」，格式不符合要求'],
  'reject-min': [0, 'KH-0023', '0.99', '「'+numberName+'」，数值不能小于 1'],
  'reject-max': [0, 'KH-0023', '10.01', '「'+numberName+'」，数值不能大于 10'],
  lower: [0, 'KH-0023', '1', ''],
  upper: [1, 'KH-0024', '10', ''],
  clear: [2, '#清空', '#清空', ''],
} as const;
type ImportStep = keyof typeof cases;
type Readback = Pick<TransportState, 'id'|'version'|'disabled'|'text'|'number'>;

function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw Error('W38 运输方式验收中止，' + reason);
}
function button(root: Locator, label: string) {
  return root.locator('button:visible').filter({hasText: new RegExp('^\\s*'+[...label].join('\\s*')+'\\s*$')});
}
function rowState(id: string, version: number): Readback {
  check(/^[1-9]\d{15,18}$/.test(id) && Number.isInteger(version) && version >= 0 && version <= 4, '主键或版本不符');
  return {
    id, version, disabled: version === 4,
    text: version === 1 ? 'KH-0023' : version === 2 ? 'KH-0024' : '',
    number: version === 1 ? '1' : version === 2 ? '10' : '',
  };
}

// 导出的原生模板只能含本批一行。改值前及回写后都要逐格核实，禁止使用旧版或其他样本。
function workbook(bytes: Buffer, s: TransportState, step: ImportStep) {
  const expected = [
    ['模块','页面版本','记录主键','记录版本','编码或单号','名称',textName+' ['+s.textCode+']',numberName+' ['+s.numberCode+']'],
    ['basicTransport',String(s.revision),s.id,String(s.version),'',transportBatch,s.text,s.number],
  ];
  const script = String.raw`
import io,json,sys,zipfile
from openpyxl import load_workbook
expected,values=json.loads(sys.argv[1])
def verify(data):
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        assert len(z.infolist()) < 100 and sum(x.file_size for x in z.infolist()) < 4194304
        assert not any('externallinks' in k.lower() or 'vbaproject' in k.lower() for k in z.namelist())
    book=load_workbook(io.BytesIO(data),keep_links=False)
    sheet=book.active
    assert len(book.sheetnames)==1 and sheet.max_row==2 and sheet.max_column==8 and not sheet.merged_cells
    assert not any(c.data_type=='f' or c.hyperlink or c.comment for row in sheet for c in row)
    assert [[c.value if c.value is not None else '' for c in row] for row in sheet]==expected
    return book
book=verify(sys.stdin.buffer.read())
book.active['G2']=expected[1][6]=values[0]
book.active['H2']=expected[1][7]=values[1]
out=io.BytesIO()
book.save(out)
verify(out.getvalue())
sys.stdout.buffer.write(out.getvalue())
`;
  const result = spawnSync('python',['-E','-P','-B','-X','utf8','-c',script,JSON.stringify([expected,cases[step].slice(1,3)])],
    {input:bytes, windowsHide:true, timeout:20_000, maxBuffer:1048576});
  check(result.status === 0 && result.stdout.length > 500 && result.stdout.length < 524288, '模板身份、版本或单元格不符');
  return result.stdout;
}

export function createTransportPages(page: Page, io: TransportIO) {
  const catalog = page.locator('.product-catalog:visible').filter({has:page.getByPlaceholder('运输方式 / 备注')});
  const drawer = page.locator('.ant-drawer-content:visible').filter({has:page.getByPlaceholder('编码、名称或记录主键')});
  const dialog = page.locator('.ant-modal-confirm:visible');
  const row = (root: Locator, id: string) => root.locator('tr.ant-table-row:visible[data-row-key="'+id+'"]');

  function environment(write: boolean) {
    const env = process.env;
    check(site === 'http://127.0.0.1:18300' && api === 'http://127.0.0.1:8300' && env.BASE_URL === site &&
      env.QA_DI_REF_DEV === 'verified-original-di-plus' && env.TEST_RUN_DIR && !env.DEBUG && !env.PWDEBUG, '原开发环境未锁定');
    if (write) check(env.DI_DV_APPLY === transportBatch && page.url() === address, '未授权写入或页面不匹配');
  }
  async function enter() {
    environment(false);
    if (page.url() === 'about:blank') await page.goto(address, {waitUntil:'domcontentloaded'});
    await catalog.waitFor();
    await io.quiet();
    check(page.url() === address, '运输方式路由不符');
  }
  async function read(match: (url: URL) => boolean) {
    const response = await page.waitForResponse((r: Response) => {
      const u = new URL(r.url());
      return r.request().method() === 'GET' && u.origin === api && match(u);
    }, {timeout:35_000});
    check(response.status() === 200, '页面回查 HTTP 状态异常');
    const body = await response.json();
    check(body.code === 0 && body.data, '页面回查业务状态异常');
    return body.data;
  }
  async function query(root: Locator, placeholder: string, path: string) {
    await io.quiet();
    const input = root.getByPlaceholder(placeholder, {exact:true});
    const form = root.locator('form').filter({has:page.getByPlaceholder(placeholder, {exact:true})});
    await input.fill(transportBatch);
    const [data] = await Promise.all([
      read(u => u.pathname === path && u.searchParams.get('keyword') === transportBatch && !u.searchParams.has('ids')),
      button(form, '查询').click(),
    ]);
    await io.quiet();
    check(await input.inputValue() === transportBatch, '查询条件已变');
    return data;
  }
  function checkCatalog(item: any, s: Readback) {
    check(item?.id === s.id && item.name === transportBatch && item.version === s.version && item.disabledFlag === s.disabled &&
      item.arrivalDays == null && !item.remark, '运输方式主键、内容、版本或状态不符');
  }
  async function inspectCatalog(s?: Readback) {
    const data = await query(catalog, '运输方式 / 备注', transport+'/page');
    const n = s ? 1 : 0;
    check(Number(data.total) === n && data.list?.length === n, '演练名称冲突或记录数不符');
    await expect(catalog.locator('tr.ant-table-row:visible')).toHaveCount(n);
    if (s) {
      checkCatalog(data.list[0], s);
      await expect(row(catalog,s.id)).toContainText(transportBatch);
      await expect(row(catalog,s.id)).toContainText(s.disabled ? '停用' : '启用');
    }
  }
  async function closeWorkspace() {
    if (await drawer.isVisible()) {
      await drawer.locator('.ant-drawer-close:visible').click();
      await drawer.waitFor({state:'hidden'});
      await io.quiet();
    }
  }
  async function inspectWorkspace(s: TransportState) {
    if (!await drawer.isVisible()) {
      await Promise.all([
        read(u => u.pathname === workspace+'/page' && !u.searchParams.has('ids')),
        button(catalog.locator('.company-tools:visible'),'动态字段').click(),
      ]);
    }
    const data = await query(drawer, '编码、名称或记录主键', workspace+'/page');
    const entry = data.rows?.[0];
    const extensions = s.text ? {[s.textCode]:[s.text], [s.numberCode]:[s.number]} : {};
    check(Number(data.total) === 1 && data.rows?.length === 1 && entry?.id === s.id && !entry.code && entry.label === transportBatch &&
      entry.version === s.version && entry.editable === true && same(entry.extensions ?? {}, extensions), '工作簿单行回读与版本或值不符');
    await expect(drawer.locator('tr.ant-table-row:visible')).toHaveCount(1);
    const line = row(drawer,s.id);
    await expect(line).toContainText(transportBatch);
    const positions = new Set<number>();
    for (const [label, value] of [[textName, s.text], [numberName, s.number]]) {
      const header = drawer.locator('thead th:visible').filter({hasText:label});
      await expect(header).toHaveCount(1);
      const index = await header.evaluate(cell => (cell as HTMLTableCellElement).cellIndex);
      check(index >= 0 && !positions.has(index), '工作簿列位置重复或缺失');
      positions.add(index);
      await expect(line.locator(':scope > td').nth(index)).toHaveText(value || '—');
    }
    await expect(button(drawer, '下载维护模板')).toBeEnabled();
  }

  async function preflight() {
    await enter();
    await closeWorkspace();
    await inspectCatalog();
    await expect(button(catalog,'新建')).toBeEnabled();
    return {writes:0, collisions:0};
  }
  async function create(s: TransportState) {
    check(!s.id && s.version === -1 && !s.disabled && !s.text && !s.number && !s.textCode && !s.numberCode && s.revision === 0,
      '不允许覆盖已有档案或布局');
    await preflight();
    await button(catalog, '新建').click();
    const form = page.locator('.record-panel:visible').filter({has:page.locator('[data-design-button="保存"]')});
    await form.locator('[data-change-field="name"] input:visible').fill(transportBatch);
    const [detail, ack] = await Promise.all([
      read(u => u.pathname.startsWith(transport+'/') && /^[1-9]\d{15,18}$/.test(u.pathname.slice(transport.length+1))),
      io.write('create', {method:'POST',path:transport,body:{name:transportBatch},expectedCode:0},
        () => form.locator('[data-design-button="保存"]').click()),
    ]);
    check(ack.status === 200 && ack.code === 0 && typeof ack.data === 'string', '创建回执异常');
    const after = rowState(ack.data,0);
    checkCatalog(detail, after);
    await button(form, '关闭').click();
    await form.waitFor({state:'hidden'});
    await inspectCatalog(after);
    return after;
  }
  async function disable(s: TransportState) {
    await closeWorkspace();
    await inspectCatalog(s);
    const box = row(catalog,s.id).locator('input.ant-checkbox-input');
    if (!await box.isChecked()) await box.locator('xpath=ancestor::label[1]').click();
    await expect(box).toBeChecked();
    await button(catalog,'停用').click();
    await expect(dialog).toContainText('确认停用 1 条记录？');
    const ack = await io.write('disable', {method:'PUT',path:transport+'/disabled',
      body:{id:s.id,version:3,disabledFlag:true},expectedCode:0}, () => button(dialog,'停用').click());
    check(ack.status === 200 && ack.code === 0 && ack.data == null, '停用回执异常');
    await dialog.waitFor({state:'hidden'});
    const after = rowState(s.id,4);
    await inspectCatalog(after);
    return after;
  }
  async function importWorkbook(step: ImportStep, s: TransportState) {
    const [version,,,error] = cases[step];
    await inspectWorkspace(s);
    io.download();
    const [download] = await Promise.all([page.waitForEvent('download'),button(drawer,'下载维护模板').click()]);
    check(download.suggestedFilename() === '运输方式档案动态字段维护.xlsx' && await download.failure() === null,
      '原生模板下载异常');
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of await download.createReadStream()) {
      size += chunk.length;
      check(size < 524288, '模板超过允许大小');
      chunks.push(chunk);
    }
    check(size > 500, '模板为空');
    const file = workbook(Buffer.concat(chunks), s, step);
    const name = transportBatch+'-'+step+'.xlsx';
    await io.quiet();
    io.picker();
    const [picker] = await Promise.all([page.waitForEvent('filechooser'),button(drawer,'导入更新').click()]);
    await picker.setFiles({name,mimeType:mime,buffer:file});
    await expect(dialog).toContainText('确认更新动态字段？');
    await expect(dialog).toContainText(name);
    const expectedCode = error ? 30001 : 0;
    const message = error || '已更新 1 条记录';
    const [ack] = await Promise.all([
      io.write(step, {method:'POST',path:workspace+'/import',file,expectedCode}, () => button(dialog,'确认导入').click()),
      page.locator('.ant-message:visible').filter({hasText:message}).first().waitFor({timeout:30_000}),
    ]);
    check(ack.status === 200 && ack.code === expectedCode && (error ? ack.msg === error : ack.data === 1),
      '规则提示、状态或导入数量不符');
    if (error && await button(dialog, '取消').isVisible()) await button(dialog, '取消').click();
    await dialog.waitFor({state:'hidden'});
    await io.quiet();
    const after = rowState(s.id, error ? version : version+1);
    await inspectWorkspace({...s,...after});
    await closeWorkspace();
    await inspectCatalog(after);
    return after;
  }
  async function step(action: TransportStep): Promise<Readback> {
    check(transportSteps.includes(action), '步骤不在允许范围内');
    await enter();
    environment(true);
    const s = {...io.snapshot()};
    if (action === 'create') return create(s);
    const expected = rowState(s.id, action === 'disable' ? 3 : cases[action][0]);
    check(s.revision === 1 && /^ext_[1-9]\d{15,18}$/.test(s.textCode) && /^ext_[1-9]\d{15,18}$/.test(s.numberCode) &&
      s.textCode !== s.numberCode && s.version === expected.version && !s.disabled && s.text === expected.text && s.number === expected.number,
      '演练布局、版本或前值不符');
    if (action === 'disable') return disable(s);
    await closeWorkspace();
    await inspectCatalog(s);
    return importWorkbook(action,s);
  }
  return {preflight,step,closeWorkspace};
}
