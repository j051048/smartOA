import { mayReview, permissions, type User } from './office.ts'

// 展示顺序只决定首页的八个位置。全部应用和搜索使用同一份已授权目录。
export function shortcutOrder(user: User) {
  const { root, admin, technician, teacher, reviewer } = permissions(user)
  if (technician) return ['repairs', 'todo', 'messages', 'calendar', 'create']
  if (root) return ['users','approvals','policies','risk','announcements','meetings','venues','repairs']
  if (admin) return ['announcements','meetings','venues','repairs','food','units','todo','calendar','create']
  if (teacher) return ['claim','scan','leaves','repairs','venues',reviewer ? 'pending' : 'announcements','meetings','food','drafts']
  if (mayReview(user)) return ['pending','processed','budgets','risk','archive','announcements','meetings','venues']
  if (reviewer) return ['pending','processed','leaves','repairs','food','archive','announcements','meetings','venues','calendar','create']
  return ['todo','calendar','create','messages']
}

export function shortcutsFor<T extends {key: string}>(user: User, apps: T[]) {
  const granted = new Map(apps.map(app => [app.key, app]))
  return shortcutOrder(user).flatMap(key => {
    const entry = granted.get(key)
    return entry ? [entry] : []
  }).slice(0, 8)
}

const aliases: Record<string,string> = {
  claim: '经费报销 发起报账 新建报账 一句话填单 智能填单',
  scan: '发票识别 扫票 扫描填单 OCR',
  food: '食安 食品安全 餐厅 食堂自查 问题反馈 整改派单 验收 复核 超时催办 统计公示 众小合',
  drafts: '草稿箱', progress: '申请进度 在途', notices: '收件箱', announcements: '通知回执',
  calendar: '日历', repairs: '维修', venues: '场地', leaves: '销假',
}
export function appGroups<T extends {key: string; label: string; group: string}>(apps: T[], query: string) {
  const term = query.trim().toLowerCase()
  const groups = new Map<string, T[]>()
  for (const app of apps) {
    if (term && ![app.label,app.group,aliases[app.key]].join(' ').toLowerCase().includes(term)) continue
    if (!groups.has(app.group)) groups.set(app.group, [])
    groups.get(app.group)!.push(app)
  }
  return Array.from(groups, ([title, entries]) => ({ title, entries }))
}
