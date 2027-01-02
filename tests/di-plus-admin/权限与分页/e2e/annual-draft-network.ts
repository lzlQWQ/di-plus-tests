import type { Browser, Locator, Request } from '@playwright/test';
import { isDeepStrictEqual as same } from 'node:util';
import { admin, api, site } from './context';
import { actions, base, batch, check, design, digest, fields, keys, layout, name, note, payload, progress,
  sample, title, upload, verifyPlan, type Before, type Key, type State, type Step } from './annual-draft-contract';

const staticFile = /^\/(?:$|(?:@vite|@id|node_modules|src|\.vite|assets|public|brand|fonts|icons|static|images|img|locales|theme)\/|(?:favicon|logo)[-.\w]*$)/;
const login = '/admin/login';
const support = [login,login+'/permission-version','/admin/support/message/unread-count','/admin/support/dict/data/list'];
type Ticket = {step:Step; request?:Request};
type Preview = {file:Buffer; request?:Request; phase:string};
export type Run = {
  prior:Before; s:State; actor:string; expectedActor?:string;
  witness:(step:Step,phase:'sent'|'ack'|'read',data:object)=>void;
};
export const issue = (e:any) => /^[a-zA-Z][a-zA-Z0-9-]{1,72}$/.test(e?.issue ?? '') ? e.issue : 'runtime';

export async function openWindow(browser:Browser, run:Run, allowed?:Step) {
  const {prior,s} = run;
  const context = await admin(browser,1366);
  const page = await context.newPage();
  let fault = false, authenticated = false, schema = false, used = false, active = 0, last = Date.now();
  let ticket: Ticket | undefined, preview: Preview | undefined;
  let exporting = false, selecting = false, stage = 'open';
  const deny = () => { fault = true; };
  const detail = () => base + '/' + s.planId;
  const book = () => detail() + '/row-fields/';
  const options = new Map<Key, {value:string;label:string}[]>();
  const counts = {details:0, lists:0, designs:0, previews:0, exports:0};
  context.on('page',deny);
  page.on('dialog',d=>{ deny(); void d.dismiss().catch(()=>{}); });
  page.on('filechooser',()=>{ if (!selecting) deny(); });
  page.on('download', d=>{
    if (!exporting || !d.url().startsWith('blob:'+site+'/') || d.suggestedFilename() !== '年度企划-企划额度.xlsx') {
      deny(); void d.cancel().catch(()=>{});
    }
    exporting = false;
  });
  const clean = () => check(!fault && context.pages().length === 1 && !page.isClosed(),'window');
  async function quiet() {
    for (let i=0; i<280; i++) {
      clean();
      if (!active && Date.now()-last > 400 && authenticated && schema && !ticket && !preview &&
        !await page.locator('.ant-spin-spinning:visible,.ant-btn-loading:visible').count()) return;
      await page.waitForTimeout(100);
    }
    check(false,'pending');
  }

  function limit(url:URL) {
    const p = url.pathname, q = url.searchParams;
    if (!q.size && (support.includes(p) || /^\/admin\/support\/(?:tableColumn|helpDoc\/list)\/\d+$/.test(p) ||
      [fields+'/extensions',design,base+'/extensions'].includes(p) || s.planId && p === detail())) return;
    if (p === '/admin/support/feedback/page') {
      check(q.size === 2 && q.get('pageNum') === '1' && q.has('pageSize'), 'feedback');
      q.set('startDate','2000-01-01'); q.set('endDate','2000-01-01');
      return;
    }
    if (p === base+'/page') {
      check(q.get('pageNum') === '1' && /^[1-9]\d{0,2}$/.test(q.get('pageSize') ?? '') &&
        [...q.keys()].every(k=>['pageNum','pageSize','keyword'].includes(k)), 'list-params');
      if (!q.get('keyword')) q.set('keyword',name);
      check(q.get('keyword') === name || s.number && q.get('keyword') === s.number,'own-keyword');
      return;
    }
    if (p === base+'/options') {
      const key = q.get('source') as Key;
      check([...q.keys()].every(k=>['source','keyword','parentId'].includes(k)) &&
        (keys.includes(key) || ['genderId','waveId'].includes(key)) &&
        (key === 'categoryId' ? q.get('parentId') === prior.source.middleId : !q.has('parentId')) &&
        (!q.get('keyword') || q.get('keyword') === prior.sourceLabels[key]),'options');
      return;
    }
    if (s.planId && exporting && p === book()+'export' && q.size === 1 && q.get('section') === 'lines') return;
    if (p === fields+'/page') {
      check(s.planId && q.size === 2 && q.get('ids') === s.planId && ['150','1'].includes(q.get('size') || ''),'owner');
      return;
    }
    if (p === fields+'/references' || p === '/admin/pageFields/productCategory/references') {
      const own = p.startsWith(fields) ? [s.planId] : [prior.source.middleId,prior.source.categoryId];
      check(['detail','list'].includes(q.get('view') || '') && q.size === 1+Number(q.has('ids')), 'projection');
      // 远程下拉会预取候选扩展。只放行本次原单和两枚已确认的演练来源键。
      const ids = (q.get('ids') || '').split(',').filter(Boolean);
      check(ids.every(id=>/^[1-9]\d{0,18}$/.test(id)) && ids.length<=200,'projection-ids');
      const scoped = ids.filter(id=>own.includes(id));
      if (scoped.length) q.set('ids',scoped.join(','));
      else q.delete('ids');
      return;
    }
    check(false,'unlisted');
  }
  function inspect(url:URL,data:any) {
    const p = url.pathname;
    if (p === login) {
      check(data?.administratorFlag === true && data.disabledFlag === false && data.permissionVersion &&
        typeof data.id === 'string' && /^[1-9]\d{0,18}$/.test(data.id), 'administrator');
      const actorKey = digest(['user',['id'],[['integer',data.id]]]).toUpperCase();
      check(!run.expectedActor || run.expectedActor === actorKey,'operator');
      const stamp = digest([batch,data.id,String(data.permissionVersion)]);
      check(!run.actor || stamp === run.actor,'identity');
      run.actor = stamp;
      authenticated = true;
    } else if (p === '/admin/support/feedback/page') {
      check(Number(data.total) === 0 && data.list.length === 0,'feedback-not-empty');
    } else if (p === base+'/page') {
      const count = Number(!!s.planId);
      check(data.list.length === count && Number(data.total) === count,'plan-count');
      if (count) verifyPlan(data.list[0],s,prior,false);
      counts.lists++;
    } else if (p === detail()) {
      verifyPlan(data,s,prior,true);
      counts.details++;
    } else if (p === design) {
      layout(data.page,s,prior);
      check(same(data.usedFields,s.value ? [s.fieldCode] : []),'owned-column');
      counts.designs++;
    } else if (p === fields+'/extensions') {
      const index = s.revision-prior.revision;
      check(data.revision === s.revision && data.fields.length === Number(index === 1 || index === 2),'schema');
      if (data.fields.length) {
        const {field,edit} = data.fields[0];
        check(edit && field.name === title(index) && field.anchor === 'rows.lines' &&
          (s.fieldCode ? field.code === s.fieldCode : index === 1 && /^ext_[1-9]\d{15,18}$/.test(field.code)), 'schema-field');
        s.fieldCode = field.code;
      }
      schema = true;
    } else if (p === base+'/options') {
      const key = url.searchParams.get('source') as Key;
      check(Array.isArray(data) && data.length<=10000, 'option-count');
      if (keys.includes(key)) options.set(key,data);
    } else if (p.endsWith('/references')) {
      const ids = (url.searchParams.get('ids') || '').split(',');
      check(data.rows.every((row:any)=>ids.includes(row.id)),'reference');
    }
  }

  await context.route('**/*',async route=>{
    const request=route.request(), url=new URL(request.url()), method=request.method(), path=url.pathname;
    let tracked = false;
    try {
      clean();
      check([api,site].includes(url.origin) && !url.username && !url.password && !url.hash &&
        request.frame() === page.mainFrame() && !request.redirectedFrom(),'origin');
      if (method === 'GET' && url.origin === site && staticFile.test(path)) return await route.continue();
      check(url.origin === api && !/%|;|\\/.test(path) && new Set(url.searchParams.keys()).size === url.searchParams.size, 'api');
      const write = ticket && path === actions[ticket.step][1] && !url.search ? ticket : undefined;
      const review = preview && path === book()+'import' && url.search === '?section=lines' ? preview : undefined;
      if (method === 'OPTIONS') {
        if (!write && !review) limit(url);
        return await route.continue({url:url.href});
      }
      check(['xhr','fetch'].includes(request.resourceType()) && !request.isNavigationRequest() &&
        !['x-http-method-override','x-method-override','x-source-id','x-source-version','x-webhook-notify','x-webhook-origin']
          .some(k=>Object.hasOwn(request.headers(),k)), 'transport');
      active++;
      tracked=true;
      if (method === 'GET') {
        check(!request.postDataBuffer(),'get-body');
        limit(url);
      } else {
        check(authenticated && schema && request.headers().origin === site && process.env.DI_ROLE_APPLY === batch, 'write-origin');
        if (review) {
          check(method === 'POST' && !review.request && s.planId && s.lineId && s.status === 'DRAFT' && s.version === 0 &&
            (allowed === 'reject' || allowed === 'save'), 'review-scope');
          upload(request,review.file);
          review.request=request;
          note(review.phase+'-sent',{method,path,sha256:digest(review.file)});
        } else {
          check(write && !used && allowed === write.step && !write.request && actions[write.step][0] === method &&
            /^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers()['content-type']), 'one-write');
          const raw = request.postDataBuffer(), body = request.postDataJSON();
          check(raw && raw.length <= 4000 && raw.equals(Buffer.from(JSON.stringify(body))),'canonical-json');
          payload(write.step,s,prior,body);
          write.request = request;
          used = true;
          run.witness(write.step,'sent',{method,path,sha256:digest(raw),...s,rowImportRevision:body.rowImportRevision});
        }
      }
      const response = await route.fetch({url:url.href,maxRedirects:0,maxRetries:0,timeout:30_000});
      try {
        check(response.status() === 200,'http');
        if (method === 'GET' && path === book()+'export') {
          check(exporting && !counts.exports && response.headers()['content-type']?.includes('spreadsheetml.sheet'),'export');
          counts.exports++;
        } else {
          const {code,data,msg,message} = await response.json();
          if (method === 'GET') { check(code === 0,'read-code'); inspect(url,data); }
          else if (review) {
            check(code === 0 && same(data,{[s.lineId]:{[s.fieldCode]:[sample]}}),'preview-row');
            counts.previews++;
            note(review.phase+'-ack',{code,lineId:s.lineId,fieldCode:s.fieldCode,value:sample});
          } else {
            check(write && write.request === request,'request');
            const step = write.step;
            if (step === 'reject') check(code === 30001 && (msg ?? message) === '页面设计已变更，请刷新后重试' && data == null,'reject');
            else {
              check(code === 0,'save-code');
              if (step === 'save' || step === 'clear') check(data === s.planId,'save-key');
              else if (step !== 'create') check(data == null,'void-response');
            }
            progress(s,step,step === 'create' ? data : s.planId);
            run.witness(step,'ack',{status:200,code,planId:s.planId,revision:s.revision,version:s.version});
          }
        }
        await route.fulfill({response});
      } finally { await response.dispose(); }
    } catch (e) {
      deny();
      const target = url.origin === api && /^\/admin\/[a-zA-Z0-9/-]+$/.test(path) ? path.replace(/\d+/g,':id') : 'other';
      note('deny',{method,path:target,stage,reason:issue(e)});
      await route.abort('blockedbyclient').catch(()=>{});
    } finally { if (tracked) {active--; last=Date.now();} }
  });

  async function send(action:Locator,step:Step) {
    await quiet();
    check(allowed === step && !used && !ticket && !preview && process.env.DI_ROLE_APPLY === batch,'submit');
    const slot:Ticket={step};
    ticket=slot;
    await Promise.all([page.waitForResponse(r=>r.request() === slot.request,{timeout:35000}),action.click()]);
    ticket=undefined;
    await quiet();
  }
  async function review(file:Buffer,phase:string,action:()=>Promise<void>) {
    await quiet();
    const slot:Preview={file,phase};
    preview=slot;
    await Promise.all([page.waitForResponse(r=>r.request() === slot.request,{timeout:35000}),action()]);
    preview=undefined;
    await quiet();
  }
  return {page,options,counts,quiet,send,review,stage:(v:string)=>{stage=v;},current:()=>stage,
    download:()=>{exporting=true;}, picker:()=>{selecting=true;}, close:()=>context.close()};
}
export type Window = Awaited<ReturnType<typeof openWindow>>;
