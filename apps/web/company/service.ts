import type {customerLabels, Ticket} from './company'
import type {SiteState} from './remote'

export const serviceActions={issue:'签发客服密钥',rotate:'轮换客服密钥',disable:'停用客服密钥',reply:'公开回复',resolve:'提交解决方案'}
export type ServiceAction=keyof typeof serviceActions
export type Conversation=Pick<Ticket,'id'|'priority'|'title'|'createdAt'|'updatedAt'>&{
  state:keyof typeof customerLabels;version:number;rating:number;comment:string
  messages:Array<{side:'school'|'company';text:string;createdAt:string}>
}
export type ServiceReport={
  schoolCode:string;version:number;keyActive:boolean;keyHint:string;enrolled:boolean;now:string
  page:number;size:number;total:number;tickets:Conversation[]
}
type MonthlyStats={
  contractCents:number;receivedCents:number;due:number;renewed:number;calls:number;cost:string;revenue:string
  profit:string;unpriced:number;opened:number;closed:number;rated:number;score:number
  pendingCents:number;unissuedCents:number;success:number;failed:number;running:number;refunded:string
  averageMs:number|null;samples:number;failures:Record<string,number>
  days:Array<{date:string;success:number;failed:number;running:number}>
}
export type BusinessRow=MonthlyStats&{
  schoolCode:string;name:string;enabled:boolean;connected:boolean;renewal:string;site?:SiteState
  points:null|{month:string;quota:string;available:string;observedAt:string;low:boolean;stale:boolean}
}
export type BusinessReport=MonthlyStats&{
  month:string;now:string;schools:number;enabled:number;connected:number;expiring:number;low:number
  wecom:{sent:number;pending:number;failed:number;lastSentAt:string};rows:BusinessRow[]
}
