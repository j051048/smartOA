export interface OfficeFile {id:number; name:string; size:number}
export interface MinuteTaskInput {title:string; assigneeId:number; due:string}
export interface MinutesPublish {requestId:string; body:string; attachmentIds?:number[]; tasks:MinuteTaskInput[]}
export interface MeetingMinutes {body:string; files:OfficeFile[]; publishedAt:string}
export const taskStates = {pending:'待落实',returned:'待补充',submitted:'待验收',accepted:'已验收'} as const
export const taskActions = {feedback:'提交反馈',remind:'催办',reassign:'改派',accept:'验收通过',return:'退回补充'} as const
export type TaskAction = keyof typeof taskActions
export interface MeetingTask extends MinuteTaskInput {
  id:number; meetingId:number; meetingNo:string; meetingTitle:string; publisher:string
  assignee:string; unitName:string; version:number; state:keyof typeof taskStates
  overdue:boolean; remindCount:number; lastRemindAt:string|null; available:boolean
  todo:boolean; mine:boolean; actions:TaskAction[]; createdAt:string; updatedAt:string
}
export interface TaskEvent {
  version:number; action:TaskAction|'assign'|'auto'; actor:string; assignee:string; due:string
  note:string; files:OfficeFile[]; createdAt:string
}
export interface MeetingTaskDetail extends MeetingTask {events:TaskEvent[]}
export interface TaskDecision {
  requestId:string; version:number; action:TaskAction; note?:string; attachmentIds?:number[]
  assigneeId?:number; due?:string
}
export interface MeetingExtra {files:OfficeFile[]; minutes:MeetingMinutes|null; tasks:MeetingTask[]}
export const taskTitle=(row:MeetingTask)=>row.title
export function taskStatus(row:MeetingTask) {
  return (row.overdue ? '已逾期 · ' : '')+taskStates[row.state]
}
