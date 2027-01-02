import { isDeepStrictEqual as same } from 'node:util';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import type { Request } from '@playwright/test';

export const batch = 'DEMO-AY-0102A';
export const name = batch + '-企划试单';
export const sample = '秋季试样';
export const base = '/admin/annual/plan';
export const design = '/admin/system/pageDesign/annualPlan';
export const fields = '/admin/pageFields/annualPlan';
export const actions = {
  add: ['PUT', design], create: ['POST', base], touch: ['PUT', design], reject: ['PUT', base],
  save: ['PUT', base], clear: ['PUT', base], void: ['PUT', base + '/cancellation'], remove: ['PUT', design],
} as const;
export type Step = keyof typeof actions;
export const steps = Object.keys(actions) as Step[];
export const keys = ['productYear', 'seasonId', 'seriesId', 'middleId', 'categoryId'] as const;
export type Key = typeof keys[number];
export type Before = { revision: number; source: Record<Key,string>; sourceLabels: Record<Key,string> };
export const title = (index: number) => index === 1 ? '企划备注0102A' : '企划说明0102A';
export const empty = (prior: Before) => ({
  planId: '', lineId: '', number: '', status: '', version: -1, revision: prior.revision,
  fieldCode: '', value: '',
});
export type State = ReturnType<typeof empty>;
export const digest = (v: unknown) => createHash('sha256').update(Buffer.isBuffer(v) ? v : JSON.stringify(v)).digest('hex');
export function check(value: unknown, issue: string): asserts value {
  if (!value) throw Object.assign(Error('年度企划验收条件不符'), {issue});
}
export const fresh = (s: unknown): s is string => typeof s === 'string' && /^[1-9]\d{15,18}$/.test(s);
export function note(stepId: string, data: object) {
  console.log('[TEST_CONTEXT]', JSON.stringify({stepId, actor:'原开发库测试管理员', batch, ...data}));
}
export function layout(doc: any, state: State, prior: Before, writing = false) {
  const index = state.revision - prior.revision + Number(writing);
  check(index >= 0 && index <= 3 && doc.revision === state.revision && same(doc.actions, []) &&
    Array.isArray(doc.fields) && doc.fields.length === Number(index === 1 || index === 2) &&
    Object.keys(doc).every(k => ['revision','fields','actions','appearance','removed'].includes(k)) &&
    same(doc.removed ?? [], writing && index === 3 ? [state.fieldCode] : []), 'layout-envelope');
  for (const [key, val] of Object.entries(doc.appearance ?? {})) {
    check(['order','hidden','formHidden','buttons','requiredFields','clientOnlyFields','aliases','flows','valueRules','preset']
      .includes(key) && (val == null || same(val, []) || same(val, {})), 'layout-occupied');
  }
  if (!doc.fields.length) return;
  const {code, dictionary, rule, ...attrs} = doc.fields[0];
  check(dictionary == null && rule == null && same(attrs, { name: title(index), kind:'TEXT', anchor:'rows.lines',
    active:true, inList:true, required:false, searchable:true, serverValidate:true }), 'layout-column');
  if (writing && index === 1) check(!code && !state.fieldCode, 'layout-add');
  else {
    check(typeof code === 'string' && /^ext_[1-9]\d{15,18}$/.test(code) &&
      (state.fieldCode ? code === state.fieldCode : index === 1 && !writing), 'layout-code');
    state.fieldCode = code;
  }
}

export function payload(step: Step, s: State, prior: Before, body: any) {
  if (actions[step][1] === design) return layout(body, s, prior, true);
  const {productYear,seasonId,seriesId,middleId,categoryId} = prior.source;
  if (step === 'create') {
    check(!s.planId && s.fieldCode && same(body, {name, productYear:Number(productYear), seasonId,
      lines:[{seriesId,middleId,categoryId,quantity:1}]}), 'new-plan');
    return;
  }
  const key = {id:s.planId, version:s.version};
  check(fresh(s.planId) && fresh(s.lineId) && s.status === 'DRAFT' && s.fieldCode, 'draft-identity');
  if (step === 'void') {
    check(s.version === 2 && !s.value && same(body,key), 'void-plan');
    return;
  }
  const clear = step === 'clear';
  const revision = step === 'reject' ? s.revision - 1 : s.revision;
  check(s.version === Number(clear) && same(body, {...key, removedIds:[],
    lines:[{id:s.lineId, rowExtensions:{[s.fieldCode]:clear ? [] : [sample]}}],
    ...(clear ? {} : {rowImportRevision:revision})}), 'line-patch');
}

export function progress(s: State, step: Step, planId: string) {
  if (actions[step][1] === design) s.revision++;
  else if (step === 'create') {
    check(fresh(planId) && !s.planId, 'plan-id');
    Object.assign(s,{planId, version:0, status:'DRAFT'});
  } else if (step !== 'reject') {
    check(planId === s.planId, 'save-owner');
    s.version++;
    s.value = step === 'save' ? sample : '';
    if (step === 'void') s.status = 'VOID';
  }
}
export function verifyPlan(data: any, s: State, prior: Before, full: boolean) {
  const {source,sourceLabels} = prior;
  check(fresh(s.planId) && data.id === s.planId && data.name === name && data.version === s.version &&
    data.status === s.status && /^YA\d{10,18}$/.test(data.number) && (!s.number || data.number === s.number) &&
    data.productYear === Number(source.productYear) && data.seasonId === source.seasonId &&
    data.seasonIdLabel === sourceLabels.seasonId && !data.brand && !data.remark &&
    !data.approvedTime && same(data.extensions ?? {},{}), 'plan-read');
  s.number = data.number;
  if (!full) return;
  const row = data.lines?.[0];
  check(data.lines?.length === 1 && fresh(row.id) && row.id !== s.planId && (!s.lineId || s.lineId === row.id) &&
    row.quantity === 1 && !row.allocated && (row.remaining == null || row.remaining === 1) &&
    ['tagPrice','targetCost','theme','lineRemark','waveId','genderId','listingMonth'].every(k => row[k] == null) &&
    same(row.rowExtensions ?? {}, s.value ? {[s.fieldCode]:[s.value]} : {}), 'line-read');
  for (const k of ['seriesId','middleId','categoryId'] as const) {
    check(row[k] === source[k] && row[k+'Label'] === sourceLabels[k], 'source-' + k);
  }
  s.lineId = row.id;
}

export const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export const filename = 'annual-0102A.xlsx';
export function upload(req: Request, file: Buffer) {
  const match = /^multipart\/form-data;\s*boundary=([-0-9A-Za-z]{12,96})$/i.exec(req.headers()['content-type'] || '');
  check(match, 'boundary');
  const prefix = '--'+match[1]+'\r\nContent-Disposition: form-data; name="file"; filename="'+filename+'"\r\nContent-Type: '+mime+'\r\n\r\n';
  check(req.postDataBuffer()?.equals(Buffer.concat([Buffer.from(prefix),file,Buffer.from('\r\n--'+match[1]+'--\r\n')])), 'file-body');
}

// 只读内存中的原生导出，核单、行、字段和两个版本后只改 H2。
export function workbook(bytes: Buffer, s: State, prior: Before) {
  check(bytes.length > 500 && bytes.length < 524288 && fresh(s.lineId) && s.version === 0, 'export');
  const expected = [
    ['模块','明细分组','页面版本','记录主键','记录版本','明细主键','原行序及识别信息（只读）',title(s.revision-prior.revision)+' ['+s.fieldCode+']'],
    ['annualPlan','lines',String(s.revision),s.planId,'0',s.lineId,'1',''],
  ];
  const script = String.raw`
import io,json,sys,zipfile
from openpyxl import load_workbook
raw=sys.stdin.buffer.read()
expected,value=json.loads(sys.argv[1])
with zipfile.ZipFile(io.BytesIO(raw)) as z:
    assert len(z.infolist())<100 and sum(x.file_size for x in z.infolist())<4194304
    assert not any('externalLinks' in k or 'vbaProject' in k for k in z.namelist())
def verify(raw):
    book=load_workbook(io.BytesIO(raw),keep_links=False)
    sheet=book.active
    assert len(book.sheetnames)==1 and sheet.max_row==2 and sheet.max_column==8 and not sheet.merged_cells
    assert not any(c.data_type=='f' or c.hyperlink or c.comment for row in sheet for c in row)
    assert [[c.value if c.value is not None else '' for c in row] for row in sheet]==expected
    return book
book=verify(raw)
book.active['H2']=expected[1][7]=value
out=io.BytesIO()
book.save(out)
verify(out.getvalue())
sys.stdout.buffer.write(out.getvalue())
`;
  const out = spawnSync('python',['-E','-P','-B','-X','utf8','-c',script,JSON.stringify([expected,sample])],
    {input:bytes, windowsHide:true, timeout:20_000, maxBuffer:1048576});
  check(out.status === 0 && out.stdout.length > 500, 'export-rows');
  return out.stdout;
}
