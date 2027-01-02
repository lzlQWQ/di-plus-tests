import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { check, field, type State } from './people-contract';

// 只读真实下载响应，不将工作簿、姓名目录或 Python 异常文本落盘。
const args = ['-E', '-P', '-B', '-X', 'utf8', '-c'];
const validate = String.raw`
import io, json, sys, zipfile
from openpyxl import load_workbook
from xml.etree import ElementTree
spec = json.loads(sys.argv[1])
raw = sys.stdin.buffer.read()
with zipfile.ZipFile(io.BytesIO(raw)) as z:
    assert len(z.infolist()) < 100 and sum(e.file_size for e in z.infolist()) < 2**22
    for name in z.namelist():
        assert 'externalLinks' not in name and 'vbaProject' not in name
        if name.endswith(('.xml', '.rels')):
            root = ElementTree.fromstring(z.read(name))
            text = ElementTree.tostring(root, encoding='unicode')
            assert not any(v in text for v in spec['forbidden'])
            assert not any(e.get('TargetMode') == 'External' for e in root.iter())
book = load_workbook(io.BytesIO(raw), keep_links=False)
assert len(book.sheetnames) == 1
s = book.active
assert s.max_column == 7 and s.max_row == 3 and not s.merged_cells
assert not any(c.data_type == 'f' or c.hyperlink or c.comment for row in s for c in row)
header, *records = [[v if v is not None else '' for v in row] for row in s.values]
assert header == spec['header']
assert sorted(records, key=lambda r:r[2]) == sorted(spec['records'], key=lambda r:r[2])
print('verified')
`;

export function checkReader() {
  const result = spawnSync('python', [...args, 'import openpyxl'], { windowsHide: true, timeout: 10_000 });
  check(result.status === 0, '未找到可用的工作簿读取组件');
}

export function checkExcel(bytes: Buffer, state: State, cells: string[], hiddenNames: string[]) {
  check(Buffer.isBuffer(bytes) && bytes.length > 500 && bytes.length < 512 * 1024 &&
    bytes.subarray(0, 2).toString() === 'PK', '未取得原生工作簿');
  const spec = {
    header: ['模块', '页面版本', '记录主键', '记录版本', '编码或单号', '名称', field.name + ' [' + state.fieldCode + ']'],
    records: [state.a, state.b].map((r, i) =>
      ['productSizeGroup', String(state.revision), r.id, String(r.version), r.code, r.code, cells[i]]),
    forbidden: [state.userId, state.peerId, ...hiddenNames],
  };
  const result = spawnSync('python', [...args, validate, JSON.stringify(spec)], {
    input: bytes, windowsHide: true, timeout: 20_000, maxBuffer: 1024 * 1024,
  });
  check(result.status === 0 && result.stdout.toString().trim() === 'verified',
    '工作簿列、长主键、版本、姓名顺序、整格裁剪或隐藏内容核对失败');
  return createHash('sha256').update(bytes).digest('hex');
}
