import type { MeetingTask, MinuteTaskInput, MinutesPublish, TaskAction, TaskDecision } from '../../shared/meeting-tasks'
import { taskStates, taskStatus } from '../../shared/meeting-tasks.ts'
import { validDate } from './schedule.ts'
import type { Audience } from './announcements'

export function taskKeywords(item: MeetingTask) {
  return [item.title,item.meetingTitle,item.meetingNo,item.assignee,item.unitName,item.publisher,item.due,
    taskStatus(item), item.remindCount ? '已催办' : '', !item.available ? '已离岗' : ''].join(' ')
}

export function taskMatches(item: MeetingTask, text: string) {
  const subject = taskKeywords(item).toLowerCase()
  return text.trim().toLowerCase().split(/\s+/).every(word => subject.includes(word))
}

type Owner = Pick<MinuteTaskInput, 'assigneeId'|'due'>
function ownerIssue(task: Owner, audience?: Audience) {
  if (!audience?.users.some(user => user.id === task.assigneeId)) return '请选择有效的责任人。'
  if (!validDate(task.due) || task.due < audience.today) return '请选择今天或之后的截止日期。'
  return ''
}

export function minutesIssue(draft: MinutesPublish, append: boolean, audience?: Audience) {
  if (!append && (!draft.body.trim() || draft.body.trim().length > 5000)) return '请填写 1 至 5000 字的会议纪要。'
  if (append && !draft.tasks.length) return '请至少添加一项待办。'
  if (draft.tasks.length > 30) return '一次最多分派 30 项待办。'
  for (const [i,item] of draft.tasks.entries()) {
    const issue = !item.title.trim() || item.title.trim().length > 200 ? '请填写 1 至 200 字的事项。' : ownerIssue(item,audience)
    if (issue) return '第 ' + (i+1) + ' 项，' + issue
  }
  return ''
}

export const actionHints: Record<TaskAction,string> = {
  feedback:'说明落实情况，可附现场照片或书面材料。提交后由会议发布人验收。',
  accept:'请核对本次反馈和附件。验收后事项办结。',
  return:'请逐项说明待补充的内容，责任人将收到新的待办。',
  remind:'向当前责任人发送催办提醒，原截止日期不变。',
  reassign:'请选择新的责任人和截止日期。改派后原责任人不再办理本事项。',
}
export function decisionIssue(row: MeetingTask, input: TaskDecision, audience?: Audience) {
  if (!row.actions.includes(input.action) || input.version !== row.version || row.state === 'accepted')
    return '当前事项为“' + taskStates[row.state] + '”，请刷新后重试。'
  const note = input.note?.trim()
  if (note && note.length > 1000) return '说明不能超过 1000 字。'
  if (['feedback','return','reassign'].includes(input.action) && !note) return '请填写落实情况或办理说明。'
  if (input.action === 'reassign') {
    if (input.assigneeId === row.assigneeId) return '请选择其他责任人。'
    return ownerIssue({assigneeId: input.assigneeId ?? 0, due: input.due ?? ''},audience)
  }
  return ''
}
