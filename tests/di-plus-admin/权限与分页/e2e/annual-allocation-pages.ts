import { expect, type Locator, type Page, type Request, type Response } from '@playwright/test';
import { isDeepStrictEqual as same } from 'node:util';
import { spawnSync } from 'node:child_process';
import { check, digest, fresh, keys, mime, type Before, type Key } from './annual-draft-contract';

export const allocationBatch = 'DEMO-AL-0102B';
export const allocationName = allocationBatch + '-秋季企划';
export const allocationItemName = '双袋工装外套';
export const allocationSample = '秋季试样';
export const allocationFilename = 'allocation-0102B.xlsx';
export const allocationTitle = (index:number) => index === 1 ? '分配备注0102B' : '分配说明0102B';
const ui = 'http://127.0.0.1:18300', api = 'http://127.0.0.1:8300';
const plan = '/admin/annual/plan', allocation = '/admin/annual/allocation';
const design = '/admin/system/pageDesign/annualAllocation';
export const allocationActions = {
  'create-plan':['POST',plan], 'approve-plan':['PUT',plan+'/approval'],
  'create-allocation':['POST',allocation], add:['PUT',design], touch:['PUT',design],
  reject:['PUT',allocation], save:['PUT',allocation], clear:['PUT',allocation],
  'void-allocation':['PUT',allocation+'/cancellation'], remove:['PUT',design],
  'revoke-plan':['PUT',plan+'/revocation'], 'void-plan':['PUT',plan+'/cancellation'],
} as const;
export type AllocationStep = keyof typeof allocationActions;
export const allocationSteps = Object.freeze(Object.keys(allocationActions) as AllocationStep[]);
const initial = () => ({
  planId:'', lineId:'', number:'', planStatus:'', planVersion:-1,
  allocationId:'', allocationLineId:'', allocationNo:'', status:'', version:-1,
  fieldCode:'', revision:0, value:'',
});
export type AllocationState = ReturnType<typeof initial>;
export type AllocationConfig = Pick<Before,'source'|'sourceLabels'> & {operatorId:string; operatorName:string};
export type AllocationWrite = {
  step:AllocationStep; method:'POST'|'PUT'; path:string; body?:unknown;
  check:(actual:unknown)=>true; expectedCode:0|30001;
};
export type AllocationReview = {
  step:'preview'|'confirm'; file:Buffer; path:string;
  check:(req:Request)=>true; expectedCode:0|30005;
};
export type AllocationResult = {status:number; code:number; data:unknown; msg?:string};
export type AllocationRuntime = {
  page:Page;
  quiet():Promise<void>;
  write(input:AllocationWrite, click:()=>Promise<void>):Promise<AllocationResult>;
  review(input:AllocationReview, click:()=>Promise<void>):Promise<AllocationResult>;
  download():void;
  picker():void;
};

function layout(doc: any, state: AllocationState, writing = false) {
  const index = state.revision + Number(writing);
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
  check(dictionary == null && rule == null && same(attrs, { name: allocationTitle(index), kind:'TEXT', anchor:'rows.lines',
    active:true, inList:true, required:false, searchable:true, serverValidate:true }), 'layout-column');
  if (writing && index === 1) check(!code && !state.fieldCode, 'layout-add');
  else {
    check(typeof code === 'string' && /^ext_[1-9]\d{15,18}$/.test(code) &&
      (state.fieldCode ? code === state.fieldCode : index === 1 && !writing), 'layout-code');
    state.fieldCode = code;
  }
}

function upload(req: Request, file: Buffer) {
  const match = /^multipart\/form-data;\s*boundary=([-0-9A-Za-z]{12,96})$/i.exec(req.headers()['content-type'] || '');
  check(match, 'boundary');
  const prefix = '--'+match[1]+'\r\nContent-Disposition: form-data; name="file"; filename="'+allocationFilename+'"\r\nContent-Type: '+mime+'\r\n\r\n';
  check(req.postDataBuffer()?.equals(Buffer.concat([Buffer.from(prefix),file,Buffer.from('\r\n--'+match[1]+'--\r\n')])), 'file-body');
}

// 只读内存中的原生导出，核单、行、字段和两个版本后只改 H2。
function workbook(bytes: Buffer, s: AllocationState) {
  check(bytes.length > 500 && bytes.length < 524288 && fresh(s.allocationLineId) && s.version === 0, 'export');
  const expected = [
    ['模块','明细分组','页面版本','记录主键','记录版本','明细主键','原行序及识别信息（只读）',allocationTitle(s.revision)+' ['+s.fieldCode+']'],
    ['annualAllocation','lines',String(s.revision),s.allocationId,'0',s.allocationLineId,'1',''],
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
  const out = spawnSync('python',['-E','-P','-B','-X','utf8','-c',script,JSON.stringify([expected,allocationSample])],
    {input:bytes, windowsHide:true, timeout:20_000, maxBuffer:1048576});
  check(out.status === 0 && out.stdout.length > 500, 'export-rows');
  return out.stdout;
}


type Kind = 'plan'|'allocation';
const base = (k:Kind) => k === 'plan' ? plan : allocation;
const route = (k:Kind) => ui+'/#/business/annual/'+k+'/list';
const button = (host:Locator,label:string) => host.locator('button:visible')
  .filter({hasText:new RegExp('^\\s*'+[...label].join('\\s*')+'\\s*$')});
const panel = (p:Page) => p.locator('.record-panel:visible');
const tools = (p:Page) => p.locator('.table-operate-block:visible');
const modal = (p:Page) => p.locator('.ant-modal-confirm:visible');
const save = (p:Page) => panel(p).locator('[data-design-button="保存"]:visible');
const row = (host:Page|Locator,id:string) => host.locator('tr.ant-table-row:visible[data-row-key="'+id+'"]');
const absent = (obj:any,fields:string[]) => fields.every(k=>obj[k] == null);
async function read(p:Page,path:string|RegExp,where:(q:URLSearchParams)=>boolean=q=>!q.size) {
  const response = await p.waitForResponse(r=>{
    const u = new URL(r.url());
    return r.request().method()==='GET' && u.origin===api &&
      (typeof path==='string' ? u.pathname===path : path.test(u.pathname)) && where(u.searchParams);
  },{timeout:35000});
  check(response.status()===200 && !response.request().redirectedFrom() && response.request().frame()===p.mainFrame(),'get');
  const result = await response.json();
  check(result.code===0 && result.data!=null,'get-result');
  return result.data;
}

// 上层维护真实身份、路由白名单、单次写票、凭据和审计。业务上下文更换时 rt.page 返回新页。
// 仅将 /page 和 /options 的 GET 与 OPTIONS 交给 limit。转发写请求前必须调用对应票据的 check。
export function allocationPages(rt:AllocationRuntime, config:AllocationConfig) {
  const c = structuredClone(config);
  const {source,sourceLabels:labels,operatorId,operatorName} = c;
  check(same(source,{productYear:'2027',seasonId:'90',seriesId:'860723000000050',
    middleId:'860723000000100',categoryId:'860723000000101'}) &&
    ['2027','2027年'].includes(labels.productYear) && labels.seasonId==='秋季' &&
    labels.seriesId==='DEMO · 秋日工装' && labels.middleId==='DEMO · 工装系列' && labels.categoryId==='DEMO · 外套','sources');
  check(typeof operatorId==='string' && /^[1-9]\d{0,18}$/.test(operatorId) && BigInt(operatorId)<9223372036854775808n &&
    !!operatorName && operatorName===operatorName.trim() && operatorName.length<=100 &&
    !/[%_\\\x00-\x1f\x7f]/.test(operatorName),'self');
  const quota = '1 · '+[labels.seriesId,labels.middleId,labels.categoryId].join(' / ');
  const s = initial();
  const snapshot = () => ({...s});
  const cell = (p:Page) => row(panel(p),s.allocationLineId).locator('td[data-field="'+s.fieldCode+'"]:visible input:visible');
  const id = (k:Kind) => k==='plan' ? s.planId : s.allocationId;
  const number = (k:Kind) => k==='plan' ? s.number : s.allocationNo;
  const status = (k:Kind) => k==='plan' ? s.planStatus : s.status;
  const version = (k:Kind) => k==='plan' ? s.planVersion : s.version;
  const term = (k:Kind) => number(k) || (k==='plan' ? allocationName : allocationBatch);
  const patch = () => ({[s.fieldCode]:[allocationSample]});
  let next = 0, busy = false, failed = false;
  let pending: {page:Page; file:Buffer; revision:number; sha256:string}|undefined;
  let confirmed: {page:Page; revision:number}|undefined;
  let discarded:Page|undefined;
  function limit(url:URL) {
    const q=url.searchParams, path=url.pathname;
    check(url.origin===api && !url.hash && !url.username && !url.password && new Set(q.keys()).size===q.size,'read-url');
    if (path===plan+'/options') {
      const key=q.get('source') as Key;
      check([...q.keys()].every(k=>['source','keyword','parentId'].includes(k)) &&
        (keys.includes(key) || ['genderId','waveId'].includes(key)) &&
        (key==='categoryId' ? q.get('parentId')===source.middleId : !q.has('parentId')) &&
        (!q.get('keyword') || q.get('keyword')===labels[key]),'plan-options');
    } else if (path===allocation+'/options') {
      const key=q.get('source');
      const label=key==='planId' ? s.number : key==='designerId' ? operatorName : '';
      check(label && fresh(s.planId) && [...q.keys()].every(k=>['source','keyword'].includes(k)) &&
        (!q.get('keyword') || q.get('keyword')===label),'allocation-options');
      q.set('keyword',label);
    } else {
      const parent=path===plan+'/page';
      check((parent || path===allocation+'/page' && fresh(s.planId)) &&
        q.get('pageNum')==='1' && /^[1-9]\d{0,2}$/.test(q.get('pageSize') || '') &&
        [...q.keys()].every(k=>['pageNum','pageSize','keyword'].includes(k) ||
          !parent && k==='planId' && q.get(k)===s.planId),'pages');
      const keyword=q.get('keyword');
      if (parent) {
        check(!keyword || keyword===allocationName || keyword===s.number,'plan-keyword');
        q.set('keyword',keyword || term('plan'));
      } else {
        check(!keyword || keyword===allocationBatch || keyword===s.allocationNo,'allocation-keyword');
        q.set('planId',s.planId);
        // 新单无备注，首次自动刷新只能按已验证的父单查找。
        if (s.allocationNo) q.set('keyword',s.allocationNo);
        else if (s.allocationId || allocationSteps[next]==='create-allocation' && creating) q.delete('keyword');
        else q.set('keyword',allocationBatch);
      }
    }
    return url.href;
  }
  let creating=false;
  function head(k:Kind,d:any) {
    check(fresh(id(k)) && d.id===id(k) && d.status===status(k) && d.version===version(k) &&
      d.remark==null && same(d.extensions??{},{}) && (!number(k) || d.number===number(k)),'head-'+k);
    if (k==='plan') {
      check(/^YA\d{10,18}$/.test(d.number) && d.name===allocationName && d.productYear===2027 &&
        d.seasonId===source.seasonId && d.seasonIdLabel===labels.seasonId && d.brand==null &&
        !!d.approvedTime===(s.planStatus==='APPROVED'),'head-plan-content');
      s.number=d.number;
    } else {
      check(/^AA\d{10,18}$/.test(d.number) && d.planId===s.planId && d.planIdLabel===s.number &&
        d.approvedTime==null,'head-allocation-content');
      s.allocationNo=d.number;
    }
  }
  function detail(k:Kind,d:any) {
    head(k,d);
    check(Array.isArray(d.lines) && d.lines.length===1 && fresh(d.lines[0]?.id),'lines');
    const line=d.lines[0];
    if (k==='plan') {
      const used=Number(!!s.allocationId && s.status!=='VOID');
      check(![s.planId,operatorId].includes(line.id) && (!s.lineId || s.lineId===line.id) &&
        line.quantity===1 && line.allocated===used && line.remaining===1-used &&
        absent(line,['tagPrice','targetCost','theme','lineRemark','waveId','genderId','listingMonth']) &&
        same(line.rowExtensions??{},{}),'quota');
      for (const key of ['seriesId','middleId','categoryId'] as const) {
        check(line[key]===source[key] && line[key+'Label']===labels[key],'reference-'+key);
      }
      s.lineId=line.id;
    } else {
      check(![s.planId,s.lineId,s.allocationId,operatorId].includes(line.id) &&
        (!s.allocationLineId || s.allocationLineId===line.id) && line.quotaId===s.lineId &&
        line.quotaIdLabel===quota && line.designerId===operatorId && line.designerIdLabel===operatorName &&
        line.itemName===allocationItemName && absent(line,['styleId','styleIdLabel','projectName','lineRemark']) &&
        same(line.rowExtensions??{},s.value ? patch() : {}),'assignment');
      s.allocationLineId=line.id;
    }
  }
  async function run(step:AllocationStep|undefined,action:()=>Promise<void>) {
    check(!busy && !failed && (!step || allocationSteps[next]===step),'sequence');
    busy=true;
    try {
      await action();
      if (step) next++;
      return snapshot();
    } catch (e:any) {
      failed=true;
      // 不让 Playwright 的调用日志把操作人姓名、请求或界面数据带入回执。
      check(false,/^[a-zA-Z][a-zA-Z0-9-]{0,64}$/.test(e?.issue || '') ? e.issue : 'allocation-ui');
    } finally { busy=false; }
  }
  async function write(w:AllocationRuntime,step:AllocationStep,action:Locator,expected?:object) {
    const [method,path]=allocationActions[step];
    const expectedCode=step==='reject' ? 30001 : 0;
    let clicks=0,checks=0;
    await expect(action).toBeEnabled();
    const ack=await w.write({step,method,path,expectedCode,body:structuredClone(expected),check(actual) {
      check(clicks===1 && ++checks===1 && allocationSteps[next]===step,'write-ticket');
      if (path===design) layout(actual,s,true);
      else check(expected && same(actual,expected),'write-'+step);
      if (step==='create-allocation') creating=true;
      return true;
    }},async()=>{
      check(++clicks===1,'one-click');
      await action.click();
    });
    check(clicks===1 && checks===1 && ack.status===200 && ack.code===expectedCode,'ack-'+step);
    if (method==='POST') check(fresh(ack.data) && ![s.planId,s.lineId,operatorId].includes(ack.data),'new-key');
    else if (step==='save' || step==='clear') check(ack.data===s.allocationId,'update-key');
    else check(ack.data==null && (step!=='reject' || ack.msg==='页面设计已变更，请刷新后重试'),'write-result');
    return ack.data;
  }

  async function quiet(w:AllocationRuntime,p:Page,k:Kind) {
    await w.quiet();
    check(w.page===p && p.context().pages().length===1 && !p.isClosed() && p.url()===route(k),'context');
  }
  async function visit(w:AllocationRuntime,k:Kind) {
    const p=w.page;
    check(p!==discarded && !await panel(p).count() && !await modal(p).count(),'unclean-page');
    if (p.url()!==route(k)) await p.goto(route(k),{waitUntil:'domcontentloaded'});
    await p.locator('form.query-form:visible input[placeholder^="单号"]:visible').waitFor({timeout:30000});
    await quiet(w,p,k);
    return p;
  }
  async function search(w:AllocationRuntime,k:Kind) {
    const p=await visit(w,k);
    const form=p.locator('form.query-form:visible');
    const keyword=term(k);
    await form.locator('input[placeholder^="单号"]:visible').fill(keyword);
    const [page]=await Promise.all([
      read(p,base(k)+'/page',q=>q.get('pageNum')==='1' && q.get('keyword')===keyword),
      button(form,'查询').click(),
    ]);
    await quiet(w,p,k);
    const n=Number(!!id(k));
    check(Array.isArray(page.list) && page.list.length===n && Number(page.total)===n,'page-count');
    await expect(p.locator('tr.ant-table-row:visible[data-row-key]')).toHaveCount(n);
    if (n) {
      head(k,page.list[0]);
      await expect(row(p,id(k))).toContainText(number(k));
    }
    return p;
  }
  async function close(p:Page,k:Kind) {
    check(!await save(p).count() || await save(p).isDisabled(),'dirty');
    await button(panel(p).locator('.record-panel-footer:visible'),'关闭').click();
    await expect(panel(p)).toHaveCount(0);
    await quiet(rt,p,k);
    await expect(modal(p)).toHaveCount(0);
  }
  async function verify(p:Page,k:Kind,d:any,parent?:any) {
    detail(k,d);
    if (k==='allocation' && s.status!=='VOID') detail('plan',parent);
    await quiet(rt,p,k);
    const host=panel(p);
    await expect(host).toContainText(number(k));
    await expect(host).toContainText(status(k)==='VOID' ? '已作废' : status(k)==='DRAFT' ? '草稿' : '已审核');
    const tr=row(host,k==='plan' ? s.lineId : s.allocationLineId);
    await expect(tr).toHaveCount(1);
    // 普通岗能新建、审核和撤审企划，但只有分配草稿具备更新能力。
    if (status(k)==='DRAFT' && (k==='allocation' || await save(p).count())) await expect(save(p)).toBeDisabled();
    else await expect(save(p)).toHaveCount(0);
    if (k!=='allocation') return;
    await expect(host).toContainText(s.number);
    for (const [key,value] of [['designerId',operatorName],['quotaId',quota],['itemName',allocationItemName]]) {
      const field=tr.locator('td[data-field="'+key+'"]:visible');
      await expect(field).toHaveCount(1);
      const input=field.locator('input:not([role="combobox"]):visible');
      const shown=await input.count() ? await input.inputValue() : (await field.innerText()).trim();
      check(shown===value,'display-'+key);
    }
    if (s.status==='DRAFT' && s.revision>0 && s.revision<3) {
      await expect(cell(p)).toBeEditable();
      await expect(cell(p)).toHaveValue(s.value);
    }
  }
  async function open(k:Kind) {
    const p=await search(rt,k);
    check(fresh(id(k)) && number(k),'open-id');
    const [result,parent]=await Promise.all([read(p,base(k)+'/'+id(k)),
      k==='allocation' && s.status!=='VOID' ? read(p,plan+'/'+s.planId) : null,
      row(p,id(k)).getByText(number(k),{exact:true}).click()]);
    await verify(p,k,result,parent);
    return p;
  }
  async function choose(p:Page,scope:Locator,label:string,value:string,choices:()=>Response|undefined) {
    const box=scope.locator('.ant-select:visible');
    await box.locator('.ant-select-selector:visible').click();
    const drop=p.locator('.ant-select-dropdown:visible');
    await drop.waitFor();
    await rt.quiet();
    const match=drop.locator('.ant-select-item-option:visible').filter({has:p.getByText(label,{exact:true})});
    if (!await match.count()) await box.locator('input[role=combobox]').fill(label);
    await expect(match).toHaveCount(1);
    await rt.quiet();
    const response=choices();
    check(response && response.status()===200 && response.request().frame()===p.mainFrame(),'option-response');
    const {code,data}=await response.json();
    check(code===0 && Array.isArray(data) && data.length<=10000,'option-data');
    const matches=data.filter(x=>x.value===value || x.label===label);
    check(matches.length===1 && matches[0].value===value && matches[0].label===label &&
      !matches[0].disabled,'option-binding');
    await match.click();
    await expect(box.locator('.ant-select-selection-item:visible')).toHaveText(label);
    await expect(drop).toHaveCount(0);
    await rt.quiet();
  }
  // 新建页可能在下拉展开前已预取候选，监听器覆盖从导航到选定的整个区间。
  async function create(k:Kind) {
    const p=rt.page;
    const options=new Map<string,Response>();
    const collect=(r:Response)=>{
      const u=new URL(r.url());
      if (r.request().method()==='GET' && u.origin===api && u.pathname===base(k)+'/options') {
        options.set(u.searchParams.get('source') || '',r);
      }
    };
    p.on('response',collect);
    try {
      check(!id(k) && !s.revision && (k==='plan' || s.planStatus==='APPROVED' && s.planVersion===1),'create-stage');
      await search(rt,k);
      await button(tools(p),k==='plan' ? '新建年度企划' : '新建企划分配').click();
      const host=panel(p);
      await host.waitFor();
      await quiet(rt,p,k);
      let body:object;
      if (k==='plan') {
        const pick=(key:Key,header=false)=>choose(p,
          host.locator((header ? '[data-change-field="' : 'td[data-field="')+key+'"]:visible'),
          labels[key],source[key],()=>options.get(key));
        await host.locator('[data-change-field="name"] input:visible').fill(allocationName);
        await pick('productYear',true);
        await pick('seasonId',true);
        await button(host,'添加额度').click();
        for (const key of ['seriesId','middleId','categoryId'] as const) await pick(key);
        await expect(host.locator('td[data-field="quantity"]:visible input:visible')).toHaveValue('1');
        const {seriesId,middleId,categoryId,seasonId}=source;
        body={name:allocationName,productYear:2027,seasonId,lines:[{seriesId,middleId,categoryId,quantity:1}]};
      } else {
        const [parent]=await Promise.all([read(p,plan+'/'+s.planId),
          choose(p,host.locator('[data-change-field="planId"]:visible'),s.number,s.planId,()=>options.get('planId'))]);
        detail('plan',parent);
        const assign=host.locator('.overview .assign:visible');
        await expect(host.locator('.overview .summary strong:visible')).toHaveText(quota);
        await choose(p,assign,operatorName,operatorId,()=>options.get('designerId'));
        await expect(assign.locator('input.ant-input-number-input:visible')).toHaveValue('1');
        await assign.getByPlaceholder('企划款名，可逐行调整').fill(allocationItemName);
        await button(assign,'分配给设计师').click();
        await quiet(rt,p,k);
        const line=host.locator('tr.ant-table-row:visible[data-row-key^="draft-"]');
        await expect(line).toHaveCount(1);
        check((await line.locator('td[data-field="designerId"]').innerText()).trim()===operatorName,'self');
        await expect(line.locator('td[data-field="itemName"] input')).toHaveValue(allocationItemName);
        body={planId:s.planId,planVersion:1,lines:[{quotaId:s.lineId,designerId:operatorId,itemName:allocationItemName}]};
      }
      const [result,parent,key]=await Promise.all([
        read(p,new RegExp('^'+base(k)+'/[1-9]\\d{15,18}$')),
        k==='allocation' ? read(p,plan+'/'+s.planId) : null,
        write(rt,k==='plan' ? 'create-plan' : 'create-allocation',save(p),body),
      ]);
      check(fresh(key),'created');
      if (k==='plan') Object.assign(s,{planId:key,planVersion:0,planStatus:'DRAFT'});
      else Object.assign(s,{allocationId:key,version:0,status:'DRAFT'});
      await verify(p,k,result,parent);
      creating=false;
      await close(p,k);
    } finally { p.off('response',collect); }
  }
  async function transition(step:'approve-plan'|'revoke-plan'|'void-plan'|'void-allocation') {
    const k=step==='void-allocation' ? 'allocation' : 'plan';
    const action=step==='approve-plan' ? '审核' : step==='revoke-plan' ? '撤销审核' : '作废';
    const expected={'approve-plan':0,'revoke-plan':1,'void-plan':2,'void-allocation':2}[step];
    check(version(k)===expected && status(k)===(step==='revoke-plan' ? 'APPROVED' : 'DRAFT') &&
      !s.value && (step!=='revoke-plan' || s.status==='VOID' && s.revision===3),'transition');
    const p=await open(k);
    await close(p,k);
    await search(rt,k);
    const tr=row(p,id(k));
    await tr.getByText(status(k)==='DRAFT' ? '草稿' : '已审核',{exact:true}).click();
    await expect(tr).toHaveAttribute('aria-current','true');
    await expect(p.locator('tr.ant-table-row-selected:visible')).toHaveCount(0);
    await button(tools(p),action).click();
    await expect(modal(p).locator('.ant-modal-confirm-title')).toHaveText('确认'+action+'「'+number(k)+'」？');
    await write(rt,step,button(modal(p),action),{id:id(k),version:expected});
    await expect(modal(p)).toHaveCount(0);
    await quiet(rt,p,k);
    if (k==='allocation') Object.assign(s,{status:'VOID',version:3});
    else Object.assign(s,{planVersion:expected+1,planStatus:expected===0 ? 'APPROVED' : expected===1 ? 'DRAFT' : 'VOID'});
    await open(k);
    await close(p,k);
  }

  async function publish(step:'add'|'touch'|'remove',admin:AllocationRuntime) {
    check(admin.page.context()!==rt.page.context() && !pending && !s.value && fresh(s.allocationLineId) &&
      s.revision==={add:0,touch:1,remove:2}[step] &&
      (step==='remove' ? s.status==='VOID' && s.version===3 && s.fieldCode :
        s.status==='DRAFT' && s.version===0 && (step==='add' || confirmed?.revision===1 && confirmed.page===rt.page)),
    'publish-context');
    // 设计页只开空白表单。没有选择来源，没有业务保存票，也不触碰正在验证的业务弹窗。
    const p=await visit(admin,'allocation');
    await button(tools(p),'新建企划分配').click();
    const actions=panel(p).locator('.detail-column-actions:visible');
    await actions.waitFor();
    await quiet(admin,p,'allocation');
    const [before]=await Promise.all([read(p,design),button(actions,step==='add' ? '新增列' : '列设置').click()]);
    layout(before.page,s);
    check(same(before.usedFields,[]),'design-not-empty');
    const drawer=p.locator('.ant-drawer-content:visible').filter({has:p.getByText('编辑页面',{exact:true})});
    const input=drawer.getByPlaceholder('例如 IP');
    await expect(input).toHaveValue(s.revision ? allocationTitle(s.revision) : '');
    if (step==='remove') {
      await button(drawer,'删除明细列').click();
      await expect(modal(p)).toContainText('删除「'+allocationTitle(2)+'」？');
      await button(modal(p),'确认删除').click();
      await expect(drawer).toContainText('待删除 1 项');
    } else {
      await input.fill(allocationTitle(s.revision+1));
      await input.press('Tab');
      await expect(drawer.getByRole('checkbox',{name:'允许筛选'})).toBeChecked();
    }
    const [after]=await Promise.all([read(p,design),write(admin,step,button(drawer,'发布页面'))]);
    await quiet(admin,p,'allocation');
    s.revision++;
    layout(after.page,s);
    check(same(after.usedFields,[]) && s.fieldCode,'design-readback');
  }
  const book = () => allocation+'/'+s.allocationId+'/row-fields/';
  async function review(step:AllocationReview['step'],file:Buffer,trigger:()=>Promise<void>,revoked=false) {
    let clicks=0,checks=0;
    const expectedCode=revoked ? 30005 : 0;
    const path=book()+'import?section=lines';
    const result=await rt.review({step,file:Buffer.from(file),path,expectedCode,check(req) {
      check(clicks===1 && ++checks===1 && req.method()==='POST' && req.url()===api+path &&
        req.frame()===rt.page.mainFrame() && !req.redirectedFrom(),'preview-ticket');
      upload(req,file);
      return true;
    }},async()=>{
      check(++clicks===1,'preview-click');
      await trigger();
    });
    check(clicks===1 && checks===1 && result.status===200 && result.code===expectedCode &&
      (revoked ? result.data==null : same(result.data,{[s.allocationLineId]:patch()})),'preview-reply');
  }
  async function preview() {
    const p=rt.page;
    check(!pending && !confirmed && p!==discarded && s.status==='DRAFT' && s.version===0 && !s.value &&
      (s.revision===1 && allocationSteps[next]==='touch' || s.revision===2 && allocationSteps[next]==='save'),
    'preview-stage');
    await quiet(rt,p,'allocation');
    await expect(cell(p)).toHaveValue('');
    await expect(save(p)).toBeDisabled();
    const excel=button(panel(p),'明细 Excel');
    await excel.click();
    rt.download();
    const [response,download]=await Promise.all([
      p.waitForResponse(r=>r.request().method()==='GET' && r.url()===api+book()+'export?section=lines'),
      p.waitForEvent('download'),p.getByText('导出已保存的动态列',{exact:true}).click(),
    ]);
    await quiet(rt,p,'allocation');
    check(response.status()===200 && response.request().frame()===p.mainFrame() &&
      download.suggestedFilename()==='企划分配-设计师分配.xlsx','download');
    // 以实际保存给用户的字节验表，避免浏览器把响应正文按字符集解码。
    const stream=await download.createReadStream();
    const chunks:Buffer[]=[];
    let length=0;
    for await(const part of stream) {
      length+=part.length;
      check(length<524288,'download-limit');
      chunks.push(Buffer.from(part));
    }
    check(!await download.failure(),'download-failed');
    const file=workbook(Buffer.concat(chunks),s);
    const sha256=digest(file);
    await excel.click();
    rt.picker();
    const [picker]=await Promise.all([p.waitForEvent('filechooser'),p.getByText('导入到当前草稿',{exact:true}).click()]);
    await review('preview',file,()=>picker.setFiles({name:allocationFilename,mimeType:mime,buffer:file}));
    await expect(modal(p)).toContainText('将 1 条明细填入草稿？');
    await expect(cell(p)).toHaveValue('');
    await expect(save(p)).toBeDisabled();
    pending={page:p,file,revision:s.revision,sha256};
  }
  async function confirm(mode?:'revoked') {
    const p=rt.page;
    check(pending && !confirmed && p===pending.page && pending.revision===s.revision &&
      digest(pending.file)===pending.sha256,'preview-owner');
    await expect(modal(p)).toContainText('将 1 条明细填入草稿？');
    await review('confirm',pending.file,()=>button(modal(p),'填入草稿').click(),mode==='revoked');
    await expect(modal(p)).toHaveCount(0);
    await quiet(rt,p,'allocation');
    if (mode==='revoked') {
      if (await cell(p).count()) await expect(cell(p)).toHaveValue('');
      if (await save(p).count()) await expect(save(p)).toBeDisabled();
      discarded=p;
    } else {
      await expect(cell(p)).toHaveValue(allocationSample);
      await expect(save(p)).toBeEnabled();
      confirmed={page:p,revision:s.revision};
    }
    pending=undefined;
  }
  async function submit(step:'reject'|'save'|'clear') {
    const clear=step==='clear';
    check(!pending && s.status==='DRAFT' && s.planStatus==='APPROVED' && s.revision===2 && s.fieldCode &&
      s.version===Number(clear) && (clear ? !confirmed && s.value===allocationSample :
        !s.value && confirmed?.page===rt.page && confirmed.revision===(step==='reject' ? 1 : 2)),'submit-stage');
    const p=rt.page;
    if (clear && !await panel(p).count()) await open('allocation');
    await quiet(rt,p,'allocation');
    await expect(cell(p)).toHaveValue(allocationSample);
    if (clear) {
      await expect(save(p)).toBeDisabled();
      await cell(p).fill('');
      await cell(p).press('Tab');
      await expect(cell(p)).toHaveValue('');
    }
    const expected={id:s.allocationId,version:s.version,removedIds:[],
      lines:[{id:s.allocationLineId,rowExtensions:clear ? {[s.fieldCode]:[]} : patch()}],
      ...(clear ? {} : {rowImportRevision:confirmed!.revision})};
    if (step==='reject') {
      let reloaded=false;
      const observe=(r:Response)=>{
        if (r.request().method()==='GET' && r.url()===api+allocation+'/'+s.allocationId) reloaded=true;
      };
      p.on('response',observe);
      try {
        await Promise.all([p.getByText('页面设计已变更，请刷新后重试',{exact:true}).first().waitFor(),
          write(rt,step,save(p),expected)]);
        await quiet(rt,p,'allocation');
        await expect(cell(p)).toHaveValue(allocationSample);
        check(!reloaded,'rejected-refresh');
        discarded=p;
      } finally { p.off('response',observe); }
    } else {
      const [result,parent]=await Promise.all([
        read(p,allocation+'/'+s.allocationId),read(p,plan+'/'+s.planId),write(rt,step,save(p),expected),
      ]);
      s.version++;
      s.value=clear ? '' : allocationSample;
      await verify(p,'allocation',result,parent);
      await close(p,'allocation');
    }
    confirmed=undefined;
  }
  return Object.freeze({
    snapshot,limit,
    createPlan:()=>run('create-plan',()=>create('plan')),
    approvePlan:()=>run('approve-plan',()=>transition('approve-plan')),
    createAllocation:()=>run('create-allocation',()=>create('allocation')),
    publish:(step:'add'|'touch'|'remove',admin:AllocationRuntime)=>run(step,()=>publish(step,admin)),
    reopen:()=>run(undefined,async()=>{
      check(!pending && !confirmed && s.status==='DRAFT' && (!discarded || discarded.isClosed()),'reopen');
      if (await panel(rt.page).count()) await close(rt.page,'allocation');
      await open('allocation');
    }),
    preview:()=>run(undefined,preview),
    confirm:(mode?:'revoked')=>run(undefined,()=>confirm(mode)),
    // 旧权限快照先失效、界面未发起第二次预览时，外层单独核实拒绝表现并关闭旧页。
    discardPreview:()=>run(undefined,async()=>{
      check(pending && pending.page.isClosed() && !confirmed,'preview-not-closed');
      discarded=pending.page;
      pending=undefined;
    }),
    submit:(step:'reject'|'save')=>run(step,()=>submit(step)),
    clear:()=>run('clear',()=>submit('clear')),
    voidAllocation:()=>run('void-allocation',()=>transition('void-allocation')),
    revokePlan:()=>run('revoke-plan',()=>transition('revoke-plan')),
    voidPlan:()=>run('void-plan',()=>transition('void-plan')),
  });
}
