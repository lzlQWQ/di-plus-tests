import { check } from './annual-draft-contract';

export type AllocationProfileStage = 'base'|'editable'|'revoked'|'restored'|'empty';
export type FieldMap = Record<string,{canView:boolean;canEdit:boolean}>;
type Scope = {dataScopeType:number;viewType:number;departmentIds:string[]};

const actions = [
  'annual:plan:query','annual:plan:add','annual:plan:approve','annual:plan:unapprove','annual:plan:void',
  'annual:allocation:query','annual:allocation:add','annual:allocation:update','annual:allocation:export',
  'annual:allocation:import','annual:allocation:void','product:item:query','product:category:query','system:user:query',
];

// 管理员授予与普通岗登录回读使用同一份定义，每次都返回独立的可序列化快照。
export function allocationProfile(stage:AllocationProfileStage,code:string): {
  fields:FieldMap;commands:string[];ranges:Scope[];
} {
  check(['base','editable','revoked','restored','empty'].includes(stage),'allocation-profile');
  if (stage==='empty') return {fields:{},commands:[],ranges:[]};
  const fields:FieldMap={};
  function grant(resource:string,names:string,canEdit=false) {
    for (const name of names.split(' ')) {
      const key=resource+'.'+name;
      check(!Object.hasOwn(fields,key),'allocation-field');
      fields[key]={canView:true,canEdit};
    }
  }
  grant('productItem','productYear seasonId seriesId');
  grant('productCategory','name parentId');
  grant('systemUser','realName');
  const plan='name productYear seasonId lines seriesId middleId categoryId quantity';
  grant('annualPlan',plan+' number status approvedTime allocated remaining');
  grant('annualPlanCreate',plan,true);
  grant('annualAllocation','number status planId quotaId designerId itemName');
  grant('annualAllocation','lines',true);
  grant('annualAllocationCreate','planId lines quotaId designerId itemName',true);
  if (stage!=='base') {
    check(typeof code==='string' && /^ext_[1-9]\d{15,18}$/.test(code) &&
      BigInt(code.slice(4))<9223372036854775808n,'allocation-column');
    grant('annualAllocation',code,true);
  }
  const commands=actions.filter(k=>stage!=='revoked' || k!=='annual:allocation:import');
  // 款号分类按本部门访问，用户、企划、分配均仅本人。
  const ranges=[1,101,1098,1099].map(dataScopeType=>({
    dataScopeType,viewType:dataScopeType===101 ? 1 : 0,departmentIds:[],
  }));
  check(Object.keys(fields).length===(stage==='base'?39:40) &&
    commands.length===(stage==='revoked'?13:14),'allocation-grants');
  return {fields,commands,ranges};
}
