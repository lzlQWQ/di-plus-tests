import { expect, type Download, type Locator, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { api, site } from './context';

type Ids = {
  brandA: string; brandB: string; fieldCode: string;
  userA: string; userB: string; userC: string; userId: string;
};
type Stage = 'full' | 'selfScope' | 'previewRevoke';
const batch = 'DEMO-BR-0102A';
const endpoint = api + '/admin/pageFields/productBrand/export';
const filename = '品牌档案动态字段.xlsx';
const timeout = 35_000;

function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw Error('品牌工作簿核对失败，' + reason);
}

// 验收参数和下载内容只经标准输入传递。包括共享字符串、隐藏区域、包内属性在内均检查禁显内容。
const reader = String.raw`
import io, json, sys, zipfile
from xml.etree import ElementTree
from openpyxl import load_workbook
spec = json.loads(sys.stdin.buffer.readline())
raw = sys.stdin.buffer.read()
with zipfile.ZipFile(io.BytesIO(raw)) as archive:
    files = archive.infolist()
    assert len(files) == len(set(archive.namelist())) < 80
    assert sum(f.file_size for f in files) < 4 * 1024**2
    for f in files:
        assert f.filename.endswith(('.xml', '.rels')) and 'externalLinks' not in f.filename
        xml = archive.read(f)
        assert b'<!DOCTYPE' not in xml and b'<!ENTITY' not in xml
        root = ElementTree.fromstring(xml)
        assert not any(e.get('TargetMode') == 'External' for e in root.iter())
        text = f.filename + ElementTree.tostring(root, encoding='unicode') + ''.join(root.itertext())
        assert not any(word in text for word in spec['forbidden'])
book = load_workbook(io.BytesIO(raw), keep_links=False)
assert book.sheetnames == ['品牌档案动态字段']
sheet = book.active
assert sheet.sheet_state == 'visible' and not sheet.merged_cells
assert not any(d.hidden for d in list(sheet.row_dimensions.values()) + list(sheet.column_dimensions.values()))
assert sheet.max_row == 3 and sheet.max_column in [6, 7]
assert not any(c.data_type == 'f' or c.hyperlink or c.comment for row in sheet for c in row)
header, *rows = [[v if v is not None else '' for v in row] for row in sheet.values]
stage = spec['stage']
n = len(header)
assert (n == 7 or stage == 'previewRevoke') and header == spec['header'][:n]
assert sorted(r[2] for r in rows) == sorted(spec['records'])
for row in rows:
    base, names = spec['records'][row[2]]
    assert row[:6] == base
    if n == 7:
        if names:
            assert row[6].replace('\r\n', '\n') == names
        else:
            assert row[6] in ('', '不可见')
print(n)
`;

function inspect(bytes: Buffer, ids: Ids, stage: Stage) {
  const revoked = stage === 'previewRevoke';
  const spec = {
    stage,
    header: ['模块', '页面版本', '记录主键', '记录版本', '编码或单号', '名称', '品牌核对人0102A [' + ids.fieldCode + ']'],
    records: {
      [ids.brandA]: [['productBrand', '39', ids.brandA, '0', batch + '-01', '演练杉木0102A'], stage === 'full' ? '韩禾\n林柏' : ''],
      [ids.brandB]: [['productBrand', '39', ids.brandB, '0', batch + '-02', '演练杉木0102B'], revoked ? '' : '韩禾'],
    },
    forbidden: [ids.userA, ids.userB, ids.userC, ids.userId, '苏晴', ...(stage !== 'full' ? ['林柏'] : []),
      ...(revoked ? ['韩禾'] : [])],
  };
  const result = spawnSync('python', ['-E', '-P', '-B', '-X', 'utf8', '-c', reader], {
    windowsHide: true, timeout: 20_000, maxBuffer: 65536,
    input: Buffer.concat([Buffer.from(JSON.stringify(spec) + '\n'), bytes]),
  });
  const columns = Number(result.stdout?.toString().trim());
  check(result.status === 0 && (columns === 7 || (revoked && columns === 6)), '列、记录范围、人员显示或文件结构异常');
  return { outcome: 'downloaded' as const, rows: 2, columns, bytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex') };
}

// 调用方已在原生工作台查询本批两行，核过撤权前预览，并且仅放行本次导出 GET。
export async function verifyBrandBook(page: Page, drawer: Locator, ids: Ids, stage: Stage) {
  const keys = [ids.brandA, ids.brandB, ids.userA, ids.userB, ids.userC, ids.userId];
  check(['full', 'selfScope', 'previewRevoke'].includes(stage) && /^ext_[1-9]\d{15,18}$/.test(ids.fieldCode)
    && keys.every(id => typeof id === 'string' && /^[1-9]\d{15,18}$/.test(id)) && new Set(keys).size === keys.length,
    '批次标识不完整');
  check(drawer.page() === page && !page.isClosed() && page.url() === site + '/#/business/product/brand/list', '页面不符');
  const button = drawer.locator('button:visible').filter({ hasText: /^\s*导出筛选结果\s*$/ });
  if (stage === 'previewRevoke' && (!await drawer.isVisible() || !await button.isVisible() || await button.isDisabled())) {
    return { outcome: 'ui-blocked' as const, rows: 0, columns: 0 };
  }
  await expect(button).toBeEnabled({ timeout });
  check(await drawer.getByPlaceholder('编码、名称或记录主键', { exact: true }).inputValue() === batch, '工作台筛选条件不符');
  const rowIds = await drawer.locator('tr.ant-table-row:visible[data-row-key]').evaluateAll(
    rows => rows.map(row => row.getAttribute('data-row-key')));
  check(rowIds.length === 2 && rowIds.includes(ids.brandA) && rowIds.includes(ids.brandB), '工作台记录范围不符');

  const files: Download[] = [];
  const collect = (file: Download) => { files.push(file); };
  page.on('download', collect);
  try {
    const [res] = await Promise.all([
      page.waitForResponse(r => r.request().method() === 'GET' && r.url().split('?')[0] === endpoint, { timeout }),
      button.click({ timeout }),
    ]);
    const q = new URL(res.url()).searchParams;
    check(res.status() === 200 && !res.request().redirectedFrom() && res.request().frame() === page.mainFrame()
      && q.size === 2 && q.get('keyword') === batch && q.get('template') === 'false', '原生导出请求不符');
    const type = res.headers()['content-type']?.split(';')[0];
    if (type === 'application/json') {
      const body = await res.json();
      check(stage === 'previewRevoke' && !body.data && (body.code === 30005 ||
        (body.code === 30001 && body.msg === '没有可用的动态字段')), '导出未返回预期拒绝');
      await page.waitForEvent('download', { timeout: 1500 }).catch(error => {
        if (error.name !== 'TimeoutError') throw error;
      });
      check(!files.length, '拒绝后仍发生下载');
      return { outcome: 'server-rejected' as const, rows: 0, columns: 0, code: Number(body.code) };
    }
    check((type === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' || type === 'application/octet-stream')
      && res.headers()['content-disposition']?.includes(encodeURIComponent(filename)), '下载类型或文件名不符');
    const bytes = await res.body();
    check(bytes.length > 500 && bytes.length < 512 * 1024 && bytes.readUInt32LE() === 0x04034b50, '文件格式或大小异常');
    if (!files.length) await page.waitForEvent('download', { timeout });
    const file = files[0];
    check(file && file.url().startsWith('blob:' + site + '/') && file.suggestedFilename() === filename, '未收到原生下载');
    const stream = await file.createReadStream();
    let size = 0;
    for await (const chunk of stream) {
      check(Buffer.isBuffer(chunk) && bytes.subarray(size, size + chunk.length).equals(chunk), '下载文件与响应不一致');
      size += chunk.length;
    }
    check(size === bytes.length && !await file.failure() && files.length === 1, '文件未完整下载或重复下载');
    return inspect(bytes, ids, stage);
  } finally {
    page.off('download', collect);
    await Promise.all(files.map(file => file.delete()));
  }
}
