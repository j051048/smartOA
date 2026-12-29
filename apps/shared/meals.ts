// Dates are school-local (Asia/Shanghai). Server flags govern every action.
export const dutyNames = {inspect:'食品安全员',fix:'食堂负责人',review:'食安总监',lead:'校级督办'}
export const mealNames = {breakfast:'早餐',lunch:'午餐',dinner:'晚餐'}
export const mealPeriods = {breakfast:'07:00–08:00',lunch:'11:30–12:30',dinner:'17:30–18:30'}
export const shiftStates = {scheduled:'待陪餐',submitted:'已记录',abnormal:'已转整改',missed:'未填报',cancelled:'已取消'}
export type Meal = keyof typeof mealNames
export type Duty = keyof typeof dutyNames
export interface MealPerson {id:number; name:string; unit:string; username:string}
export interface MealHall {id:number;name:string;canPlan:boolean;canSupervise:boolean}
export interface MealShift {
  id:number; version:number; hallId:number; hall:string; date:string; meal:Meal; state:keyof typeof shiftStates
  userId:number; person:string; mine:boolean; todo:boolean; overdue:boolean; reminders:number
  canSubmit:boolean; canRemind:boolean; canCancel:boolean
  submittedAt:string; caseId:number|null; caseNo:string; caseState:string
}
export interface MealDetail extends MealShift {
  note:string; files:{id:number;name:string;size:number}[]
}
export interface MealBoard {today:string; halls:MealHall[]; people:MealPerson[]; shifts:MealShift[]}
export interface MealPlan {requestId:string; hallId:number; date:string; meal:Meal; userId:number}
export interface MealSubmit {version:number;abnormal:boolean;note:string;attachmentIds:number[]}
export interface MealDuty {
  hallId:number; userId:number; person:string; duty:Duty; active:boolean
  agentId:number|null; agent:string; start:string; end:string; delegated:boolean
}
export interface MealChange {actor:string;hall:string;summary:string;reason:string;createdAt:string}
export interface MealRoles {today:string; version:number; halls:MealHall[]; people:MealPerson[]; duties:MealDuty[]; history:MealChange[]}
export interface MealRoleInput {
  version:number; hallId:number; userId:number; reason:string
  action:'grant'|'revoke'|'delegate'|'restore'|'replace'; duty?:Duty; targetId?:number; start?:string; end?:string
}
// All endpoints use the existing /api/v1 prefix.
// GET /food/roles -> MealRoles, POST /food/roles MealRoleInput -> MealRoles (super_admin only)
// grant +duty, revoke, delegate +targetId/start/end, restore, replace +targetId. reason 1..200 required.
// GET /meals -> MealBoard, POST /meals MealPlan -> MealDetail
// GET /meals/{id} -> MealDetail, POST /meals/{id}/submit MealSubmit -> MealDetail (1..500 chars, 0..4 photos)
// POST /meals/{id}/cancel {version,reason} -> MealDetail, POST /meals/{id}/remind {version} -> MealDetail
// POST /meals/{id}/change {version,userId,reason} -> MealDetail. Reason 1..200.
// Workbench.meals?:MealShift[] (today's unsubmitted personal duties only), Wx module 'meal'.
