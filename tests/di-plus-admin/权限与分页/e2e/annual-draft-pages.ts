import { expect, type Locator } from '@playwright/test';
import { base, check, design, digest, filename, mime, name, note, sample, title, workbook,
  type Key, type Step } from './annual-draft-contract';
import type { Run, Window } from './annual-draft-network';

const button = (root:Locator,label:string) => root.locator('button:visible')
  .filter({hasText:new RegExp('^\\s*'+[...label].join('\\s*')+'\\s*$')});

export function pages(w:Window,run:Run) {
  const {page:p,quiet,counts,stage} = w;
  const {s,prior} = run;
  const panel = p.locator('.record-panel:visible');
  const tools = p.locator('.table-operate-block:visible');
  const modal = p.locator('.ant-modal-confirm:visible');
  const save = panel.locator('[data-design-button="保存"]:visible');
  const cell = () => panel.locator('td[data-field="'+s.fieldCode+'"]:visible input:visible');
  const row = () => p.locator('tr.ant-table-row:visible[data-row-key="'+s.planId+'"]');

  async function visit() {
    stage('visit');
    const hash = '#/business/annual/plan/list';
    await p.goto('http://127.0.0.1:18300/'+hash,{waitUntil:'domcontentloaded'});
    const form = p.locator('form.query-form:visible');
    const keyword = form.locator('input[placeholder^="单号"]:visible');
    await keyword.waitFor({timeout:30000});
    await quiet();
    check(new URL(p.url()).hash === hash && counts.lists>0, 'annual-route');
    const term = s.number || name;
    await keyword.fill(term);
    await Promise.all([
      p.waitForResponse(r=>{
        const url = new URL(r.url());
        return r.request().method()==='GET' && url.pathname===base+'/page' && url.searchParams.get('keyword')===term;
      }),
      button(form,'查询').click(),
    ]);
    await quiet();
    if (s.planId) await expect(row()).toContainText(s.number);
    else await expect(p.locator('tr.ant-table-row:visible[data-row-key]')).toHaveCount(0);
  }
  async function draft(fill:boolean) {
    stage('draft');
    await button(tools,'新建年度企划').click();
    await panel.locator('[data-change-field="name"] input:visible').waitFor();
    await quiet();
    if (!fill) return;
    await panel.locator('[data-change-field="name"] input:visible').fill(name);
    async function choose(k:Key,head = false) {
      stage('choose-'+k);
      const label = prior.sourceLabels[k];
      const box = panel.locator((head ? '[data-change-field="' : 'td[data-field="')+k+'"]:visible .ant-select:visible');
      await box.locator('.ant-select-selector:visible').click();
      const dropdown = p.locator('.ant-select-dropdown:visible');
      await dropdown.waitFor();
      await quiet();
      const match = dropdown.locator('.ant-select-item-option:visible').filter({ has:p.getByText(label,{exact:true}) });
      if (!await match.count()) await box.locator('input[role=combobox]').fill(label);
      await expect(match).toHaveCount(1);
      await quiet();
      const choices = w.options.get(k) || [];
      const chosen = choices.filter(r=>r.label===label || r.value===prior.source[k]);
      check(chosen.length===1 && chosen[0].value===prior.source[k] && chosen[0].label===label,'choice-'+k);
      note('choose-'+k,{value:chosen[0].value,label:chosen[0].label,matches:chosen.length});
      await match.click();
      await expect(box.locator('.ant-select-selection-item:visible')).toHaveText(label);
      await expect(dropdown).toHaveCount(0);
      await quiet();
    }
    await choose('productYear',true);
    await choose('seasonId',true);
    await button(panel,'添加额度').click();
    for (const id of ['seriesId','middleId','categoryId'] as const) await choose(id);
    await expect(panel.locator('td[data-field="quantity"]:visible input:visible')).toHaveValue('1');
    await expect(save).toBeEnabled();
    if (s.fieldCode) await expect(cell()).toHaveValue('');
    note('draft',{name,source:prior.source,labels:prior.sourceLabels,quantity:1,empty:true});
  }

  async function editor() {
    stage('designer');
    const before = counts.designs;
    await button(panel.locator('.detail-column-actions:visible'),s.fieldCode && s.revision<prior.revision+3 ? '列设置':'新增列').click();
    const drawer = p.locator('.ant-drawer-content:visible').filter({has:p.getByText('编辑页面',{exact:true})});
    const input = drawer.getByPlaceholder('例如 IP');
    await input.waitFor();
    await quiet();
    check(counts.designs>before,'designer-read');
    const i = s.revision-prior.revision;
    await expect(input).toHaveValue(i===1 || i===2 ? title(i) : '');
    return {drawer,input};
  }
  async function publish(step:'add'|'touch'|'remove',preview=false) {
    const {drawer,input}=await editor();
    stage(step+'-designer');
    if (step === 'remove') {
      check(s.version === 3 && s.status === 'VOID' && !s.value && s.fieldCode, 'remove-safe');
      await button(drawer,'删除明细列').click();
      await expect(modal).toContainText('删除「'+title(2)+'」？');
      await button(modal,'确认删除').click();
      await expect(drawer).toContainText('待删除 1 项');
    } else {
      await input.fill(title(step==='add'?1:2));
      await input.press('Tab');
      await expect(drawer.getByRole('checkbox',{name:'允许筛选'})).toBeChecked();
    }
    const action=button(drawer,'发布页面');
    await expect(action).toBeEnabled();
    if (preview) return;
    const n=counts.designs;
    await Promise.all([p.waitForResponse(r=>r.request().method()==='GET' && new URL(r.url()).pathname===design),
      w.send(action,step)]);
    await quiet();
    check(counts.designs>n,'published');
  }
  async function open() {
    stage('reopen');
    const n=counts.details;
    await row().getByText(s.number,{exact:true}).click();
    await expect(panel).toContainText(s.number);
    await expect(panel).toContainText(s.status==='VOID' ? '已作废':'草稿');
    await quiet();
    check(counts.details>n && s.lineId,'detail');
    if (s.status==='DRAFT') {
      await expect(cell()).toBeEditable();
      await expect(cell()).toHaveValue(s.value);
      await expect(save).toBeDisabled();
    } else await expect(save).toHaveCount(0);
  }
  async function submit(step:'create'|'reject'|'save'|'clear') {
    stage(step+'-submit');
    const n=counts.details;
    if (step==='clear') {
      await expect(cell()).toHaveValue(sample);
      await cell().fill('');
      await cell().press('Tab');
    }
    if (step==='save' || step==='reject') await expect(cell()).toHaveValue(sample);
    await expect(save).toBeEnabled();
    if (step==='reject') {
      await Promise.all([p.getByText('页面设计已变更，请刷新后重试',{exact:true}).first().waitFor(),w.send(save,step)]);
      await expect(cell()).toHaveValue(sample);
      check(counts.details===n,'unexpected-refresh');
    } else {
      await Promise.all([p.waitForResponse(r=>r.request().method()==='GET' &&
        new URL(r.url()).pathname===base+'/'+s.planId),w.send(save,step)]);
      await quiet();
      check(counts.details>n,'auto-read');
      await expect(cell()).toHaveValue(s.value);
      await expect(save).toBeDisabled();
    }
  }
  async function sheet(step:Extract<Step,'reject'|'save'>) {
    stage(step+'-export');
    await expect(cell()).toHaveValue('');
    const excel=button(panel,'明细 Excel');
    await excel.click();
    w.download();
    const [r,d] = await Promise.all([
      p.waitForResponse(res=>res.request().method()==='GET' && new URL(res.url()).pathname===base+'/'+s.planId+'/row-fields/export'),
      p.waitForEvent('download'),p.getByText('导出已保存的动态列',{exact:true}).click(),
    ]);
    await quiet();
    check(r.status()===200 && d.suggestedFilename()==='年度企划-企划额度.xlsx' && counts.exports===1,'download');
    const bytes=await r.body(), file=workbook(bytes,s,prior);
    const proof={revision:s.revision,version:s.version,lineId:s.lineId,fieldCode:s.fieldCode,source:digest(bytes),
      prepared:digest(file),changed:'H2',value:sample};
    note(step+'-sheet',proof);
    stage(step+'-preview');
    await excel.click();
    w.picker();
    const [picker]=await Promise.all([p.waitForEvent('filechooser'),p.getByText('导入到当前草稿',{exact:true}).click()]);
    await w.review(file,step+'-preview',()=>picker.setFiles({name:filename,mimeType:mime,buffer:file}));
    await expect(modal).toContainText('将 1 条明细填入草稿？');
    await expect(cell()).toHaveValue('');
    await expect(save).toBeDisabled();
    stage(step+'-confirm');
    await w.review(file,step+'-confirm',()=>button(modal,'填入草稿').click());
    await expect(modal).toHaveCount(0);
    await expect(cell()).toHaveValue(sample);
    await expect(save).toBeEnabled();
    check(counts.previews===2, 'double-preview');
    note(step+'-confirmed',{...proof,previews:counts.previews});
    return {...proof,previews:counts.previews};
  }

  async function cancel() {
    stage('void');
    await row().getByText('草稿',{exact:true}).click();
    await expect(row()).toHaveAttribute('aria-current','true');
    await expect(p.locator('tr.ant-table-row-selected:visible')).toHaveCount(0);
    await button(tools,'作废').click();
    await expect(modal).toContainText('确认作废「'+s.number+'」？');
    await w.send(button(modal,'作废'),'void');
    await expect(modal).toHaveCount(0);
    await quiet();
  }
  return {visit,draft,editor,publish,open,submit,sheet,cancel};
}
