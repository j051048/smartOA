import type { FoodAction, FoodDetail, FoodHall, FoodInput } from './food'

export const foodRoles: Record<string, string> = {
  inspect: '食品安全员', fix: '食堂负责人', review: '食安总监', lead: '校级督办',
}

export function foodFields() {
  return { workerId: 0, hours: 24, note: '', reply: '' }
}

export function actionIssue(item: FoodDetail, hall: FoodHall | undefined, action: FoodAction,
    fields: ReturnType<typeof foodFields>, photoCount: number) {
  if (!item.actions.includes(action)) return '权限或状态已变化，请刷新后重试。'
  if (action === 'remind') return ''
  if (!fields.note.trim() || fields.note.trim().length > 500) return '请填写办理说明，最多 500 字。'
  if (action === 'assign') {
    if (hall?.id !== item.hallId || !hall.workers.some(w => w.id === fields.workerId)) return '请选择本食堂的整改负责人。'
    if (!Number.isInteger(fields.hours) || fields.hours < 1 || fields.hours > 168) return '整改时限应为 1 至 168 小时的整数。'
  }
  if (action === 'fix' && (photoCount < 1 || photoCount > 4)) return '请上传 1 至 4 张整改佐证照片。'
  if (action === 'pass' && (!fields.reply.trim() || fields.reply.trim().length > 200)) return '请填写给提交人的回复，最多 200 字。'
  return ''
}

export function foodInput(item: FoodDetail, action: FoodAction, fields: ReturnType<typeof foodFields>, attachmentIds: number[]): FoodInput {
  const payload: FoodInput = { version: item.version, action }
  if (action === 'remind') return payload
  payload.note = fields.note.trim()
  if (action === 'assign') return { ...payload, hours: fields.hours, workerId: fields.workerId }
  if (action === 'fix') return { ...payload, attachmentIds }
  if (action === 'pass') return { ...payload, reply: fields.reply.trim() }
  return payload
}
