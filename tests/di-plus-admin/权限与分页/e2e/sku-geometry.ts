// 沿用 sku-live38 和 sku-data45 的列宽、冻结边界和实际可见性判据。只观察真实 DOM。
import type { Locator, Page } from '@playwright/test';
import { ok, sample, money, type State } from './sku-contract';

type Mode = 'price' | 'item';
type Grid = { mode: Mode; table: Locator; sku: string; targets: string[]; expected: Record<string, string>; shape: string[] };
type Layout = { failed: number; observations: string[]; phase: string; [key: string]: unknown };
type Context = { p: Page; report: Layout; healthy: () => Promise<void>; note: (name: string) => void };
type Step = { target: number|string; measurements: { window: number; measured: number }[]; wheels: number;
  cells: Record<string, any>[]; issues: string[]; ok: boolean; [key: string]: any };
const known = {
  款号:'code', 款名:'name', 款色:'color', 款码:'size', 品牌:'brand', 条码:'barcode', 款色图:'photo',
  吊牌价:'tag', 出货价:'out', 成本价:'cost'
}
const suffixes = {colorRef:'DEMO颜色核对1230',sizeRef:'DEMO尺码核对1230',itemRef:'DEMO款号核对1230'}
const identity = {price:['code','color','size'], item:['color','size','brand','barcode']}
const prices = ['tag','out','cost']
const sum = (values: number[]) => values.reduce((n,x) => n+x,0)
// The public RecordTable contract reserves 48 for the selector and 20 for borders/scrollbar.
// Use actual configured CSS col widths for the rule, painted rects separately for hit testing.
function boundaries(mode: Mode, cols: Column[]) {
  const ids = identity[mode], left = [], rules = []
  for (let i=0; i<cols.length-1 && ids.includes(cols[i].key); i++) {
    left.push(cols[i])
    const remaining = Math.max(...cols.slice(i+1).map(c => Math.max(128, Math.min(272,c.config))))
    rules.push({at:48+20+sum(left.map(x => x.config))+remaining, key:cols[i].key})
  }
  return rules
}
const fixedAt = (rules: ReturnType<typeof boundaries>,w: number) => rules.filter(r => r.at <= w).map(r => r.key)
const same = (a: string[],b: string[]) => a.length === b.length && a.every((v,i) => v === b[i])
function checkLayout(mode: Mode, shot: Shot) {
  ok(shot && !shot.problem, shot?.problem || 'no-grid')
  const {cols,width} = shot
  ok(cols.length > 8 && cols.every(x => Number.isInteger(x.config) && x.config > 0), 'colgroup-width')
  const rules = boundaries(mode, cols)
  const expected = fixedAt(rules, width)
  const body = cols.filter(x => x.fixed).map(x => x.key)
  const header = cols.filter(x => x.headFixed).map(x => x.key)
  ok(same(expected,body) && same(header,body),'fixed-vs-real-width')
  ok(!body.length || shot.selectorFixed,'sticky-selector')
  ok(shot.outerLeft >= -1 && shot.outerRight <= shot.viewport + 1,'table-outside-viewport')
  ok(shot.max > 0 && shot.inner > 0,'scroll-space')
  ok(cols.filter(x => x.fixed).every(x => x.uncovered && x.aligned),'sticky-covered')
  return rules
}
// Pure browser-side observation. Never assigns document, styles, scroll offsets, values or response data.
async function observe(root: Element, {known,suffixes,sku,expected}: {known: Record<string,string>; suffixes: Record<string,string>; sku: string; expected: Record<string,string>}) {
  const measured = await new Promise<number>(resolve => {
    const observer = new ResizeObserver(([entry]) => {
      observer.disconnect()
      resolve(Math.floor(entry.contentRect.width))
    })
    observer.observe(root)
  })
  const rows = Array.from(root.querySelectorAll<HTMLTableRowElement>('tr.ant-table-row[data-row-key]')).filter(r => r.getClientRects().length)
  if (rows.length !== 1 || rows[0].getAttribute('data-row-key') !== sku) return {problem:'filtered-row'}
  const row = rows[0], body = row.closest('.ant-table-body')
  const heads = Array.from(root.querySelectorAll<HTMLTableRowElement>('thead.ant-table-thead tr')).filter(r => r.offsetHeight > 0)
  if (!body || heads.length !== 1) return {problem:'table-sections'}
  const head = heads[0], headBox = head.closest('.ant-table-header')
  const cols = Array.from(row.closest('table')!.querySelectorAll<HTMLTableColElement>(':scope > colgroup > col'))
  if (!headBox || cols.length !== row.cells.length || head.cells.length < row.cells.length) return {problem:'column-structure'}
  if (!row.cells[0]?.classList.contains('ant-table-selection-column')) return {problem:'selection'}
  const rect = (e: Element) => e.getBoundingClientRect(), round = (x: number) => Math.round(x*100)/100
  const br = rect(body), rr = rect(row), hr = rect(head), outer = rect(root)
  const left = br.left + body.clientLeft, right = left + body.clientWidth
  const top = Math.max(rr.top, br.top + body.clientTop, 0)
  const bottom = Math.min(rr.bottom, br.top + body.clientTop + body.clientHeight, innerHeight)
  const center = (a: number,b: number) => (a+b)/2
  const y = center(top,bottom)
  const hit = (el: Element,x: number,y: number) => el.contains(document.elementFromPoint(x,y))
  const fixed = (el: Element) => el.classList.contains('ant-table-cell-fix-left') && getComputedStyle(el).position === 'sticky'
  const clip = (el: Element | null) => el && el.clientWidth > 0 && (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1)
  // 纯几何诊断。没有文本、HTML、标题、类名、样式字符串或凭据进入摘要。
  function overflowProof(td: HTMLTableCellElement, box: DOMRect, ranges: DOMRect[], sticky: boolean) {
    const px = (x: string) => /^-?[\d.]+px$/.test(x) ? round(parseFloat(x)) : null
    const pseudo = (type: string) => {
      const s = getComputedStyle(td,type)
      const generated = s.display!=='none' && !['none','normal',''].includes(s.content)
      if (!generated) return {generated}
      let m
      try { m = new DOMMatrixReadOnly(s.transform) } catch {}
      return {generated, empty:s.content==='""'||s.content==="''", absolute:s.position==='absolute', inert:s.pointerEvents==='none',
        right:px(s.right), top:px(s.top), bottom:px(s.bottom), width:px(s.width), height:px(s.height),
        translation:!!m&&m.is2D&&m.a===1&&m.d===1&&m.b===0&&m.c===0, tx:m?round(m.e):null, ty:m?round(m.f):null}
    }
    const before=pseudo('::before'), after=pseudo('::after')
    const last=td.classList.contains('ant-table-cell-fix-left-last')
    const dx=td.scrollWidth-td.clientWidth, dy=td.scrollHeight-td.clientHeight
    const over=(r: DOMRect,b: DOMRect)=>Math.max(0,b.left-r.left,r.right-b.right,b.top-r.top,r.bottom-b.bottom)
    const metrics=()=>({count:0,out:0,max:0,parentOut:0,clipX:0,clipY:0,unknown:0})
    const text=metrics(), children=metrics(), controls=metrics()
    function measure(group: ReturnType<typeof metrics>,node: Node,rects: DOMRectList,element: boolean){
      const pieces=Array.from(rects).filter(r=>r.width>0&&r.height>0)
      if(!pieces.length){ group.unknown++; return }
      group.count++
      const extent=Math.max(...pieces.map(r=>over(r,box)))
      group.max=Math.max(group.max,round(extent))
      if(extent>1)group.out++
      if(element && node instanceof Element){
        if(node.clientWidth>0)group.clipX=Math.max(group.clipX,node.scrollWidth-node.clientWidth)
        if(node.clientHeight>0)group.clipY=Math.max(group.clipY,node.scrollHeight-node.clientHeight)
      }
      for(let host=node.parentElement;host&&host!==td;host=host.parentElement){
        const s=getComputedStyle(host), b=rect(host)
        const left=b.left+host.clientLeft, top=b.top+host.clientTop
        if(pieces.some(r=> (s.overflowX!=='visible' && host.clientWidth>0 && (r.left<left-1||r.right>left+host.clientWidth+1)) ||
            (s.overflowY!=='visible' && host.clientHeight>0 && (r.top<top-1||r.bottom>top+host.clientHeight+1)))){
          group.parentOut++
          break
        }
      }
    }
    const walker=document.createTreeWalker(td,NodeFilter.SHOW_TEXT)
    for(let node=walker.nextNode();node;node=walker.nextNode()){
      if(!node.textContent?.trim())continue
      const r=document.createRange()
      r.selectNodeContents(node)
      measure(text,node,r.getClientRects(),false)
    }
    for(const child of td.querySelectorAll('*')){
      const control=child.matches('button,a,input,textarea,select,[role="button"],[role="combobox"],[contenteditable],.ant-select,.ant-input-number,.ant-picker')
      measure(children,child,child.getClientRects(),true)
      if(control)measure(controls,child,child.getClientRects(),true)
    }
    const rangeOut=ranges.some(r=>over(r,box)>1)
    const innerClip=!!clip(td.querySelector('.ant-table-cell-content,.sku-price,.sku-value'))
    const contentOut=rangeOut||innerClip||[text,children,controls].some(g=>g.out||g.parentOut||g.clipX>1||g.clipY>1)
    const unknown=!!(text.unknown||children.unknown||controls.unknown||(!text.count&&!children.count))
    const antShape=sticky&&last&&!before.generated&&after.generated&&after.empty&&after.absolute&&after.inert&&
      after.top===0&&after.right===0&&[0,-1].includes(after.bottom ?? NaN)&&after.width===30&&after.translation&&after.tx===30&&after.ty===0
    const shadowOnlyCandidate=!!(antShape&&Math.abs(dx-30)<=1&&Math.abs(dy)<=1&&!contentOut&&!unknown)
    return {sticky,last,dx,dy,before,after,text,children,controls,rangeOut,innerClip,contentOut,unknown,shadowOnlyCandidate}
  }
  const boxes = Array.from(row.cells).map(rect)
  const barrier = Math.max(left,...boxes.filter((_,i) => fixed(row.cells[i])).map(r => r.right))
  const list = []
  for (let i=1; i<row.cells.length; i++) {
    const td = row.cells[i], th = head.cells[i], b = boxes[i], h = rect(th)
    const grip = th.querySelector('.record-grip')?.getAttribute('aria-label')
    const text = th.querySelector('.record-sort > span:first-child, .record-heading-title')
    const title = (grip?.match(/^调整(.+)列宽$/)?.[1] || text?.textContent || th.textContent || "").trim()
    const key = (Object.hasOwn(known,title) && known[title]) ||
      Object.keys(suffixes).find(k => title.endsWith(suffixes[k])) || 'other-'+i
    const css = cols[i].style.width
    const config = /^\d+px$/.test(css) ? parseInt(css,10) : Math.round(b.width)
    const sticky = fixed(td)
    const horizontal = b.left >= (sticky ? left : barrier)-1 && b.right <= right+1
    const bodySeen = horizontal && bottom-top > 8 && [b.left+5,center(b.left,b.right),b.right-5].every(x => hit(td,x,y))
    const headerSeen = [h.left+6,center(h.left,h.right),h.right-7].every(x => hit(th,x,center(h.top,h.bottom)))
    const aligned = Math.abs(b.left-h.left) <= 2 && Math.abs(b.right-h.right) <= 2
    const value = td.textContent!.trim()
    const range = document.createRange()
    range.selectNodeContents(td)
    const lines = Array.from(range.getClientRects()).filter(r=>r.width > 0 && r.height > 0)
    const overflow = !!clip(td) || !!clip(td.querySelector('.ant-table-cell-content,.sku-price,.sku-value')) ||
      lines.some(r => r.left < b.left-1 || r.right > b.right+1 || r.top < b.top-1 || r.bottom > b.bottom+1)
    const fullHint = [td,...td.querySelectorAll('[title]')].some(e => e.getAttribute('title') === value)
    list.push({key,config,actual:round(b.width),x:round(b.left),right:round(b.right),
      fixed:sticky,headFixed:fixed(th),uncovered:bodySeen && headerSeen,aligned,overflow,fullHint,
      proof:overflow||['code','color','size','barcode'].includes(key) ? overflowProof(td,b,lines,sticky) : undefined,
      headerClip:!!clip(text),buttons:!!th.querySelector('.record-sort') && !!th.querySelector('.record-filter'),
      matches:!Object.hasOwn(expected,key) || value === expected[key],
      wrapped:new Set(lines.map(r=>Math.round(r.top/5))).size > 1,
      readonlyRef:!td.querySelector('input,textarea,[contenteditable=true]')})
  }
  return {width:measured,viewport:innerWidth,height:innerHeight,outerLeft:round(outer.left),outerRight:round(outer.right),
    selectorFixed:fixed(row.cells[0]),selectorPaint:round(boxes[0].width),
    offset:body.scrollLeft,max:body.scrollWidth-body.clientWidth,headOffset:headBox.scrollLeft,
    barrier:round(barrier),inner:round(right-barrier),end:round(right),wheelX:round(center(left,right)),wheelY:round(y),
    wheelReady:bottom-top>8 && hit(body,center(left,right),y), rowHeight:round(rr.height),
    headerInView:hr.top>=0 && hr.bottom<=innerHeight,cols:list}
}
type Shot = Extract<Awaited<ReturnType<typeof observe>>, {width:number}>;
type Column = Shot['cols'][number];
async function read(grid: Grid): Promise<Shot> {
  const shot = await grid.table.evaluate(observe,{known,suffixes,sku:grid.sku,expected:grid.expected})
  ok(!!shot.cols,shot.problem || "geometry")
  return shot
}
function lookup(shot: Shot,key: string) {
  const matches = shot.cols.filter(c => c.key === key)
  ok(matches.length === 1,'column-'+key)
  return matches[0]
}
function delta(shot: Shot,col: Column) {
  if (col.fixed || col.uncovered) return 0
  const goal = shot.offset + col.x - shot.barrier - Math.floor((shot.inner-col.actual)/2)
  return Math.round(Math.max(0,Math.min(shot.max,goal))-shot.offset)
}
function seen(mode: Mode,col: Column) {
  ok(col.aligned && col.uncovered, 'blocked-'+col.key)
  ok(col.matches,'text-'+col.key)
  if (col.key.endsWith('Ref')) ok(col.readonlyRef,'editable-reference')
  if (prices.includes(col.key)) ok(col.buttons && !col.headerClip,'price-header-'+col.key)
  if (col.overflow) {
    const hint = mode === 'price' && ['name','color','size','barcode'].includes(col.key) && col.fullHint
    // Only the last frozen cell with a measured empty 30px shadow and no content overflow.
    const proof=col.proof
    const shadow=proof?.shadowOnlyCandidate === true && proof.sticky && proof.last && !proof.contentOut && !proof.unknown &&
      proof.after?.empty && proof.after.inert && proof.after.absolute && proof.after.width===30 && proof.after.tx===30 &&
      proof.after.ty===0 && Math.abs(proof.dx-30)<=1 && Math.abs(proof.dy)<=1
    ok(hint || shadow,'text-overflow-'+col.key)
  }
}
const priceTargets=[450,490,730,1100]
const issue=(e: any)=>/^[a-zA-Z][a-zA-Z0-9-]{1,64}$/.test(e?.issue||'')?e.issue:'runtime'
function phase(c: Context,name: string){c.report.phase=name;c.note(name)}
// Each painted run is probed near its beginning, centre and end. No screen image or cell value is persisted.
function paint(root: Element,{idx,sku,button}: {idx: number; sku:string; button:boolean}){
  const rows=Array.from(root.querySelectorAll<HTMLTableRowElement>('tr.ant-table-row')).filter(x=>x.getClientRects().length)
  if(rows.length!==1||rows[0].getAttribute('data-row-key')!==sku)return {problem:'filtered-row'}
  const td=rows[0].cells[idx]
  if(!td)return {problem:'no-cell'}
  const body=td.closest('.ant-table-body')!,br=body.getBoundingClientRect(),tr=td.getBoundingClientRect()
  const active=button?td.querySelector('button.sku-price'):td
  if(!active||active instanceof HTMLButtonElement && active.disabled)return {problem:'price-entry'}
  const walker=document.createTreeWalker(active,NodeFilter.SHOW_TEXT),rects=[]
  for(let t=walker.nextNode();t;t=walker.nextNode()){
    if(!t.textContent?.trim())continue
    const r=document.createRange()
    r.selectNodeContents(t)
    for(const box of r.getClientRects())if(box.width>0&&box.height>0)rects.push(box)
  }
  const round=(x: number)=>Math.round(x*100)/100
  const low=Math.max(0,br.top+body.clientTop)
  const high=Math.min(innerHeight,br.top+body.clientTop+body.clientHeight)
  const top=body.scrollTop,max=body.scrollHeight-body.clientHeight
  const lines=rects.map(r=>{
    const y=(r.top+r.bottom)/2
    const fits=r.left>=tr.left-1&&r.right<=tr.right+1&&r.top>=tr.top-1&&r.bottom<=tr.bottom+1
    const inY=r.top>=low-1&&r.bottom<=high+1
    const visible=inY&&[0.04,0.5,0.96].every(ratio=>active.contains(document.elementFromPoint(r.left+ratio*r.width,y)))
    return {fits,visible,top:round(r.top-low),bottom:round(r.bottom-high)}
  })
  return {lines,lineCount:lines.length,top,max,span:Math.floor(high-low),button}
}
async function verifyPaint(c: Context,grid: Grid,shot: Shot,col: Column,step: Step){
  const idx=shot.cols.indexOf(col)+1
  const arg={idx,sku:grid.sku,button:grid.mode==='item'&&prices.includes(col.key)}
  const sample=async()=>{const s=await grid.table.evaluate(paint,arg);ok(!!s.lines,s.problem || "paint");return s}
  let value=await sample()
  ok(!value.problem,value.problem||'paint-surface')
  const lines=value.lineCount,covered=new Set()
  const proof={lines,verified:0,verticalMoves:0,button:arg.button}
  step.cells.at(-1)!.paint=proof
  ok(lines>0&&value.lines.every(line=>line.fits),'paint-outside-'+col.key)
  const start=value.top
  const move=async (y: number)=>{
    await c.p.mouse.move(shot.wheelX,shot.wheelY)
    await c.p.mouse.wheel(0,y)
    await c.p.waitForTimeout(210)
    proof.verticalMoves++
    const next=await sample()
    ok(!next.problem&&next.lineCount===lines&&Math.abs(value.top-next.top)>0,'vertical-stuck')
    return next
  }
  try{
    // At narrow widths the brand alone may wrap to more than twenty lines.
    // Check every line after a real wheel movement, including the final position.
    for(let i=0;i<=lines+Math.ceil(value.max/Math.max(1,value.span*0.75));i++){
      value.lines.forEach((line,j)=>{if(line.visible&&line.fits)covered.add(j)})
      proof.verified=covered.size
      if(covered.size===lines)break
      const missing=value.lines.find((line,j)=>!covered.has(j))!
      const distance=missing.top<0?Math.floor(missing.top)-3:missing.bottom>0?Math.ceil(missing.bottom)+3:0
      if(!distance||value.span<=18)break
      const cap=Math.max(1,Math.floor(value.span*0.75))
      const target=Math.min(value.max,Math.max(0,value.top+Math.sign(distance)*Math.min(Math.abs(distance),cap)))
      if(Math.abs(target-value.top)<1)break
      value=await move(target-value.top)
    }
  }finally{
    if(value.top!==start){
      value=await move(start-value.top)
      ok(Math.abs(value.top-start)<=1,'vertical-origin')
    }
  }
  ok(covered.size===lines,'paint-covered-'+col.key)
  if((grid.mode==='item'&&col.key==='brand')||col.key==='code')ok(lines>1,'long-label-did-not-wrap')
}
async function observeCell(c: Context,grid: Grid,shot: Shot,col: Column,step: Step){
  // Price brand is a configured ellipsis column. A full native hint is a separate result, never a wrap pass.
  const current=step.cells.at(-1)!
  if(grid.mode==='price'&&col.key==='brand'&&col.overflow){
    ok(col.matches&&col.aligned&&col.uncovered&&col.fullHint,'brand-hint-or-occlusion')
    current.presentation='ellipsis-full-native-title'
    return
  }
  seen(grid.mode,col)
  if(prices.includes(col.key)||['code','brand'].includes(col.key)){
    await verifyPaint(c,grid,shot,col,step)
    current.presentation=current.paint.lines>1?'wrap':'fit'
  }
}
async function viewport(c: Context,width: number,height: number) {
  ok(Number.isInteger(width) && width >= 320 && width <= 2250 && height >= 760 && height <= 1450,'window-limit')
  const prior = c.p.viewportSize()!
  if (prior.width !== width || prior.height !== height) {
    await c.p.setViewportSize({width,height})
    await c.p.waitForTimeout(260)
  }
  await c.healthy()
}
function suggestion(target: number,tries: Step["measurements"]) {
  const last = tries.at(-1)!
  const direct = last.window + target - last.measured
  const unused = (w: number) => w >= 320 && w <= 2250 && !tries.some(x => x.window === w)
  if (unused(direct)) return direct
  const ordered = tries.slice().sort((a,b) => a.window-b.window)
  for (let i=1; i<ordered.length; i++) {
    const a = ordered[i-1], b = ordered[i]
    if ((a.measured-target)*(b.measured-target) <= 0) {
      const middle = Math.floor((a.window+b.window)/2)
      if (unused(middle)) return middle
    }
  }
  return [target+40,target+80,target+120,target+240,target+300,target+360].find(unused)
}
async function fit(c: Context,grid: Grid,target: number | string,entry: Step) {
  const phone = target === 'phone'
  let width: number|undefined = phone ? 390 : c.p.viewportSize()!.width
  for (let i=0; i<14 && width; i++) {
    await viewport(c,width,phone?950:1220)
    const shot = await read(grid)
    entry.measurements.push({window:width,measured:shot.width})
    if (phone || shot.width === target) return
    width = suggestion(Number(target),entry.measurements)
  }
  ok(false,'width-unreachable')
}
async function wheel(c: Context,grid: Grid,shot: Shot,dx: number,step: Step) {
  if (Math.abs(dx)<1) return shot
  ok(shot.wheelReady && shot.headerInView,'wheel-surface')
  await c.p.mouse.move(shot.wheelX,shot.wheelY)
  await c.p.mouse.wheel(dx,0)
  step.wheels++
  let current = shot
  for(let i=0;i<6;i++) {
    await c.p.waitForTimeout(75)
    current = await read(grid)
    if (current.offset !== shot.offset && Math.abs(current.headOffset-current.offset)<=2) break
  }
  ok(current.offset !== shot.offset && Math.abs(current.headOffset-current.offset)<=2, 'wheel-not-synced')
  ok(shot.width === current.width && current.viewport === shot.viewport, 'width-shifted')
  return current
}
function evidence(col: Column) {
  return {key:col.key,width:col.config,paint:col.actual,left:col.x,right:col.right,uncovered:col.uncovered,
    aligned:col.aligned,overflow:col.overflow,nativeHint:col.fullHint,wrapped:col.wrapped,headerClip:col.headerClip,
    proof:col.proof,
    controls:col.buttons,matched:col.matches}
}
function audit(grid: Grid,shot: Shot,step: Step) {
  ok(same(grid.shape,shot.cols.map(c=>c.key+'-'+c.config)),'column-order-or-width-changed')
  const actual = shot.cols.filter(c=>c.fixed).map(c=>c.key)
  step.fixed = actual
  step.inner = shot.inner
  const rules = checkLayout(grid.mode,shot)
  ok(shot.headerInView && shot.wheelReady,'row-not-in-view')
  return rules
}
async function measure(c: Context,grid: Grid,target: number|string,step: Step) {
  await fit(c,grid,target,step)
  await grid.table.locator('.ant-table-header').scrollIntoViewIfNeeded()
  await c.p.waitForTimeout(120)
  let shot = await read(grid)
  if (!shot.wheelReady) {
    await grid.table.locator('tr.ant-table-row:visible').scrollIntoViewIfNeeded()
    await c.p.waitForTimeout(120)
    shot = await read(grid)
  }
  ok(target === 'phone' ? shot.viewport === 390 : target === shot.width,'wrong-content-width')
  Object.assign(step,{window:shot.viewport,height:shot.height,width:shot.width,selectorPaint:shot.selectorPaint,
    rowHeight:shot.rowHeight,maxScroll:shot.max})
  step.rules = audit(grid,shot,step)
  if (shot.offset) shot = await wheel(c,grid,shot,-(shot.max+1),step)
  ok(shot.offset <= 1,'initial-position')
  const origin = shot
  step.firstScreen = grid.targets.filter(k => lookup(origin,k).uncovered)
  if (grid.mode === 'price' && target === 1100) {
    step.basePriceOrder = same(origin.cols.filter(x=>!x.key.endsWith('Ref') && !x.key.startsWith('other-')).slice(0,6).map(x=>x.key),['code','color','size',...prices])
    ok(step.basePriceOrder,'price-base-order')
    step.threePricesVisibleTogether = prices.every(key=>lookup(origin,key).uncovered)
    const throughCost = origin.cols.slice(0,origin.cols.findIndex(x=>x.key === 'cost')+1)
    step.initialCostBudget = throughCost.reduce((sum,x)=>sum+x.config,68)
    step.extraBeforeCost = throughCost.length - 6
    if (!step.threePricesVisibleTogether) {
      if (!step.extraBeforeCost || step.initialCostBudget <= shot.width) step.issues.push('cost-clipped-at-1100')
      else c.report.observations.push('price-1100-visible-columns-before-prices')
    }
  }
  for (const key of grid.targets) {
    let col = lookup(shot,key)
    for (let i=0;i<3 && !col.uncovered;i++) {
      const dx = delta(shot,col)
      if (!dx) break
      shot = await wheel(c,grid,shot,dx,step)
      audit(grid,shot,step)
      col = lookup(shot,key)
    }
    step.cells.push({...evidence(col),scroll:shot.offset})
    try { await observeCell(c,grid,shot,col,step) }
    catch (e: any) {
      if (!e.issue || /^text-(?!overflow-)|^editable-reference/.test(e.issue)) throw e
      step.issues.push(issue(e))
    }
  }
  if (shot.max-shot.offset > 1) shot = await wheel(c,grid,shot,shot.max+1,step)
  audit(grid,shot,step)
  ok(shot.max-shot.offset <= 1,'right-end')
  const last = shot.cols.at(-1)!
  ok(last.aligned && last.uncovered,'end-column-covered')
  const anchors = shot.cols.filter(x=>x.fixed)
  ok(anchors.every(x=>Math.abs(x.x-lookup(origin,x.key).x)<=1),'drifting-identity')
  step.endReached = true
  shot = await wheel(c,grid,shot,-(shot.max+1),step)
  audit(grid,shot,step)
  ok(shot.offset<=1 && origin.cols.every((col,i)=>Math.abs(col.x-shot.cols[i].x)<=1),'origin-not-restored')
  step.returned = true
  ok(!step.issues.length,'visual-checks')
}
async function inspect(c: Context,grid: Grid) {
  const initial = await read(grid)
  const actual = boundaries(grid.mode,initial.cols)
  const targetList = grid.mode === 'price'
    ? [...new Set([...priceTargets,...actual.flatMap(rule=>[rule.at-1,rule.at])])]
    : [1080,'phone',730]
  const steps: Step[] = []
  c.report[grid.mode] = {breakpoints:actual, steps}
  for (const target of targetList) {
    phase(c,grid.mode+'-'+target)
    const step: Step = {target,measurements:[],wheels:0,cells:[],issues:[],ok:false}
    steps.push(step)
    try {
      await measure(c,grid,target,step)
      step.ok = true
    } catch (e: any) {
      step.issue = issue(e)
      c.report.failed++
      if (!e.issue || /^(?:actor|permission|reference|request|window-limit|page-|filtered-row|no-grid|text-|editable-reference|column-order)/.test(e.issue)) throw e
    }
    await c.healthy()
  }
}

export async function measureSku(c: Context, mode: Mode, table: Locator, state: State) {
  const expected: Record<string, string> = {
    tag: money.tagPrice, out: money.outPrice, cost: money.costPrice, barcode: sample.barcode, brand: sample.brandName,
    colorRef: 'DEMO-CO-1230', sizeRef: 'DEMO-SZ-1230',
    ...(mode === 'item' ? {color:'DEMO-R1230-CO · DEMO-联动青1230', size:'R30S · DEMO-联动尺码1230'}
        : {code:sample.code,name:sample.itemName,color:'DEMO-联动青1230',size:'DEMO-联动尺码1230'}),
  };
  const targets = mode === 'item' ? ['color','size','brand','barcode','colorRef','sizeRef',...prices] :
    ['code','color','size',...prices,'name','barcode','brand','colorRef','sizeRef'];
  const grid: Grid = {mode, table, expected, targets, sku:state.skuId, shape:[]};
  const row = table.locator('tr.ant-table-row[data-row-key="' + state.skuId + '"]:visible');
  await row.waitFor();
  await c.healthy();
  const shot = await read(grid);
  for (const key of targets) ok(lookup(shot,key).matches,'initial-text-'+key);
  grid.shape = shot.cols.map(col=>col.key+'-'+col.config);
  await inspect(c,grid);
  await viewport(c,1620,1100);
}
