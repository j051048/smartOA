import type { Scope } from './office'
import type { WxMessage } from './wechat'

export type Filter = Scope | 'rejected' | 'progress' | 'todo' | 'search'
let nextFilter: Filter | undefined

export function openClaims(filter: Filter) {
  nextFilter = filter
  uni.switchTab({ url: '/pages/tasks/index' })
}

export function consumeFilter() {
  const filter = nextFilter
  nextFilter = undefined
  return filter
}

let calendarDay = ''
export function openCalendar(date: string) {
  calendarDay = date
  uni.switchTab({ url: '/pages/calendar/index' })
}
export function selectedDay() {
  const date = calendarDay
  calendarDay = ''
  return date
}
export function openSchedule(date: string, id?: number) {
  uni.navigateTo({ url: '/pages/schedule/index?date=' + date + (id ? '&id=' + id : '') })
}

export function openRepair(id: number) {
  uni.navigateTo({ url: '/pages/repair/index?id=' + id })
}

export function openFood(id: number) {
  uni.navigateTo({ url: '/pages/food-item/index?id=' + id })
}
export function openPurchase(id: number) {
  uni.navigateTo({ url: '/pages/purchase/index?id=' + id })
}
export function openTravel(id: number) {
  uni.navigateTo({ url: '/pages/travel/index?id=' + id })
}

export function openMeal(id: number) {
  uni.navigateTo({ url: '/pages/meal/index?id=' + id })
}

export function openLeave(id: number) {
  uni.navigateTo({ url: '/pages/leave/index?id=' + id })
}

export function openBooking(id: number) {
  uni.navigateTo({ url: '/pages/booking/index?id=' + id })
}

export function viewAnnouncement(id: number) {
  uni.navigateTo({ url: '/pages/announcement/index?id=' + id })
}

export function viewMeeting(id: number) {
  uni.navigateTo({ url: '/pages/meeting/index?id=' + id })
}

export function viewMeetingTask(id: number) {
  uni.navigateTo({ url: '/pages/meeting-task/index?id=' + id })
}

let submitted: {id:number; at:number} | undefined
export function takeSubmission(id:number) {
  const receipt=submitted
  submitted=undefined
  return receipt?.id===id && Date.now()-receipt.at<30000
}
export function openDetail(id: number, replace = false, event?: 'submitted') {
  submitted=event==='submitted' ? {id,at:Date.now()} : undefined
  const url = '/pages/detail/index?id=' + id
  if (replace) uni.redirectTo({ url })
  else uni.navigateTo({ url })
}

export function openMessageTarget(message: WxMessage) {
  // 付款批次仅在网页端办理。不得凭出纳待办打开教师的原报账单。
  if (message.paymentBatchId != null) return false
  if (message.openable !== true || !Number.isSafeInteger(message.objectId) || message.objectId <= 0) return false
  // 开餐需求与实际陪餐班次使用不同编号，不能把缺岗通知当成个人填报任务。
  if (message.mealGap != null) {
    const { hallId, date } = message.mealGap
    if (message.module !== 'meal' || !Number.isSafeInteger(hallId) || hallId <= 0 ||
        typeof date !== 'string' || !/^20\d{2}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(date)) return false
    uni.navigateTo({ url: '/pages/meals/index?hall=' + hallId + '&month=' + date.slice(0, 7) + '&gap=' + message.objectId })
    return true
  }
  const routes = {
    claim: openDetail, leave: openLeave, repair: openRepair, booking: openBooking, travel: openTravel,
    announcement: viewAnnouncement, meeting: viewMeeting, followup: viewMeetingTask, food: openFood, meal: openMeal, purchase: openPurchase,
  }
  if (!Object.prototype.hasOwnProperty.call(routes, message.module)) return false
  routes[message.module](message.objectId)
  return true
}

export function confirmAction(title: string, content: string, confirmText: string, warning = false) {
  return new Promise<boolean>(resolve => {
    uni.showModal({
      title, content, confirmText,
      confirmColor: warning ? '#ad412a' : '#006d60',
      success: result => resolve(result.confirm),
      fail: () => resolve(false),
    })
  })
}
