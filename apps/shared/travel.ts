export const travelStates={
  pending:'待部门审批', finance:'待财务审核', leader:'待校领导审批', advance:'待出纳支付借款',
  active:'待差旅报账', reviewing:'报账审批中', returned:'待补正', supplement:'待出纳补付',
  refund:'待归还余款', verifyRefund:'待出纳确认收款', posting:'待会计入账', closed:'已结清',
  rejected:'已退回申请', cancelled:'已撤销'
} as const
export type TravelState=keyof typeof travelStates
export type TravelAction='approve'|'reject'|'cancel'|'payAdvance'|'claim'|'payBalance'|'returnMoney'|'confirmRefund'|'denyRefund'|'post'|'cancelTrip'
export interface TravelPolicy {version:number; lodgingCents:number; mealCents:number; localCents:number; maxDays:number; advancePercent:number; note:string}
export interface TravelRow {
  id:number;no:string;version:number;state:TravelState;person:string;unit:string;origin:string;destination:string;
  start:string;end:string;reason:string;projectCode:string;projectName:string;budgetYear:number;
  amountCents:number;advanceCents:number;paidCents:number;heldCents:number;claimCents:number;offsetCents:number;
  supplementCents:number;refundCents:number;returnedCents:number;warning:boolean;mine:boolean;todo:boolean;task:string;
  claimId:number|null;claimNo:string;archiveNo:string;createdAt:string
}
export interface TravelBoard {today:string;canApply:boolean;canConfigure:boolean;policy:TravelPolicy;rows:TravelRow[]}
export interface TravelApply {requestId:string;policyVersion:number;budgetYear:number;budgetVersion:number;projectCode:string;
  origin:string;destination:string;start:string;end:string;reason:string;amountCents:number;advanceCents:number}
export interface TravelLeg {date:string;from:string;to:string;mode:string;amountCents:number}
export interface TravelExpense {legs:TravelLeg[];lodgingCents:number;mealCents:number;localCents:number}
export interface TravelMoney {kind:'advance'|'supplement'|'refund';amountCents:number;date:string;reference:string;
  file:{id:number;name:string;size:number}|null;actor:string;confirmed:boolean}
export interface TravelEntry {no:string;date:string;debit:string;credit:string;amountCents:number;summary:string}
export interface TravelDetail extends TravelRow {canExport:boolean;policy:TravelPolicy;actions:TravelAction[];cashiers:{id:number;name:string}[];
  head:string;finance:string;leader:string;cashier:string;expense:TravelExpense|null;money:TravelMoney[];entries:TravelEntry[];
  history:{actor:string;action:string;note:string;createdAt:string}[]}
// GET travels = Board, POST travels/policy = policy (send all fields, version 0 before first publish).
// GET travels/{id}, POST travels (TravelApply), POST travels/{id}/actions => TravelDetail.
// All actions send {action,version,note}. approve at state 'finance' adds cashierId. claim adds
// {legs,lodgingCents,mealCents,localCents,ruleVersion,attachmentIds,materialCodes} (regular uploads, travel policy).
// PayAdvance/payBalance/returnMoney add {amountCents,date,reference,uploadId} (regular attachments).
// post adds {date,expenseAccount,bankAccount,advanceAccount}. cancelTrip after advance requires refund of full advance.
// Dates YYYY-MM-DD. Same-day trip allowed. Apply start>=today, claim end<=today. Up to 20 continuous legs
// from origin through destination back to origin, first and last dates equal approved start and end.
// Trip total = sum of fares + lodging (nights) + meals (days) + local (days), <= approved amount.
export function travelTotal(e:TravelExpense){
  return e.legs.reduce((sum,l)=>sum+l.amountCents,0)+e.lodgingCents+e.mealCents+e.localCents
}
export function travelDays(start:string,end:string){return Math.round((Date.parse(end)-Date.parse(start))/86400000)+1}
