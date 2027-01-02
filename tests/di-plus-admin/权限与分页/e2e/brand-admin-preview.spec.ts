import { test } from '@playwright/test';
import { createBrandAdmin } from './brand-admin';
import { admin } from './context';

test('BR-021 品牌临时岗位同名及部门预检',async({browser},info)=>{
  if (info.retry || info.config.workers!==1 || info.project.retries || info.project.use.trace!=='off' ||
    info.project.use.video!=='off' || info.project.use.screenshot!=='off' || process.env.DI_ROLE_APPLY ||
    process.env.DI_BRAND_PREVIEW!=='DEMO-BR-0102A') throw Error('仅允许只读核对');
  const ctx=await admin(browser,1366);
  try {
    const manager=await createBrandAdmin(ctx,{roleId:'',fieldCode:'',userA:'',userB:'',userC:'',userId:''},
      async()=>{throw Error('禁止提交');});
    console.log('[TEST_CONTEXT]', JSON.stringify({stepId:'brand-admin-preview',actor:'测试管理员',...await manager.preflight()}));
    await manager.close();
  } catch(e) {
    const lines=[...String((e as Error).stack).matchAll(/brand-admin\.ts:(\d+):/g)].map(m=>m[1]);
    throw Error('管理员只读预检未通过，定位 '+lines.join(','));
  } finally {await ctx.close();}
});
