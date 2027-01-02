import type { FieldMap } from './axis-boundary';

// 空范围即本人。没有生产订单查询权、派工权或修改权。
export const taskStages = ['visible','noName','nameBack','noDirectory','directoryBack','noTarget','targetBack'] as const;
export type TaskStage = typeof taskStages[number];
export function isTaskStage(stage:string): stage is TaskStage {
  return taskStages.some(key => key === stage);
}
export function taskGrants(stage:TaskStage) {
  const view = { canView:true, canEdit:false };
  const fields: FieldMap = {'orderTask.number':view};
  if (stage !== 'noTarget') fields['orderTask.assigneeId'] = view;
  if (stage !== 'noName') fields['systemUser.realName'] = view;
  const leaves: Record<string,string> = {'order:task:query':'3409'};
  const parents = ['1441','3253','3408'];
  if (stage !== 'noDirectory') {
    leaves['system:user:query'] = '107';
    parents.push('1','4');
  }
  return {fields, leaves, ids:[...parents,...Object.values(leaves)].sort()};
}
