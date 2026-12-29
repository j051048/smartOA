// 校园食堂安全。权限和时效以服务端每次返回的结果为准。
export const foodStates = {triage:'待核实', rectify:'待整改', verify:'待复核', done:'已办结', recorded:'自查正常'}
export const foodActions = {assign:'派发整改', fix:'提交复核', reject:'退回整改', pass:'复核通过', remind:'催办'}
export const foodKinds = {feedback:'问题反馈', inspection:'食堂自查'}
export const foodCategories = {
  feedback:['就餐环境','菜品反馈','服务建议','设备设施'],
  inspection:['消毒记录','食品留样','快检台账','就餐环境','设备设施'],
}
export type FoodAction = keyof typeof foodActions
export type FoodKind = keyof typeof foodKinds
export interface FoodFile { id:number; name:string; size:number }
export interface FoodRow {
  id:number; no:string; title:string; version:number; hallId:number; hall:string; category:string
  kind:FoodKind; state:keyof typeof foodStates; mine:boolean; todo:boolean; overdue:boolean; actions:FoodAction[]
  createdAt:string; updatedAt:string; dueAt:string; reminders:number; worker:string
}
export interface FoodEvent { action:FoodAction|'create'|'auto'; actor:string; note:string; createdAt:string; files:FoodFile[] }
export interface FoodDetail extends FoodRow { description:string; reply:string; events:FoodEvent[] }
export interface FoodHall {
  id:number; name:string; roles:string[]; workers:{id:number;name:string}[]
  stats:{inspections:number;issues:number;closed:number;overdue:number;pending:number}
  bulletin:string; publishedAt:string; publicationVersion:number
}
export interface FoodBoard { today:string; halls:FoodHall[]; rows:FoodRow[] }
export interface FoodCreate { requestId:string; kind:FoodKind; hallId:number; category:string; description:string; attachmentIds:number[]; abnormal?:boolean }
export interface FoodInput { version:number; action:FoodAction; note?:string; workerId?:number; hours?:number; attachmentIds?:number[]; reply?:string }
export interface FoodPublish { hallId:number; version:number; bulletin:string }
