<script setup lang="ts">
import { lazyPanel } from './lazy-panel'
import type { QuickResult } from './desk'
import { canOpenSearch, modalVisible } from './interaction'
import { computed, defineAsyncComponent, nextTick, onMounted, onBeforeUnmount, provide, ref, shallowRef, watch } from 'vue'
import { archiveSignal, rememberExports } from './archive-exports'
import { ElButton, ElDrawer, ElMessage, ElMessageBox } from 'element-plus'
import {
  BadgeHelp, Luggage, Cpu, Landmark, Banknote, ChevronRight, FilePenLine, Files, FolderOpen, MessagesSquare, Soup, Sparkles, ShoppingBasket,
  ListChecks, Menu, PanelLeftClose, PanelLeftOpen, RefreshCw, ShieldCheck, Trash2, X, Headset,
  ClipboardList, CheckCheck, Archive, ReceiptText, Users, Network, LogOut, KeyRound, UserRoundCog, Wallet,
  LayoutDashboard, CalendarDays, CalendarPlus, CalendarClock, ListTodo, Bell, Search, Wrench, Megaphone, ScanLine, ScanText, Workflow, Clock3,
} from '@lucide/vue'
import { categories, formatAmount, getStatus, readDrafts, saveDrafts, type Draft, type Expense } from './reimbursement'
const ExpenseForm = lazyPanel(() => import('./ExpenseForm.vue'))
const ReceiptPreview = lazyPanel(() => import('./ReceiptPreview.vue'))
const RiskCenter = lazyPanel(() => import('./RiskCenter.vue'))
const Claims = lazyPanel(() => import('./Claims.vue'))
const ArchiveExportTasks = defineAsyncComponent(() => import('./ArchiveExportTasks.vue'))
import Notifications from './Notifications.vue'
const PoliciesView = lazyPanel(() => import('./PoliciesView.vue'))
import type { BillingTab } from './school-billing'
import './admin-nav.css'
const AdminOverview = defineAsyncComponent(() => import('./AdminOverview.vue'))
const SchoolBilling = defineAsyncComponent(() => import('./SchoolBilling.vue'))
const billing = ref<InstanceType<typeof SchoolBilling>>()
const SchoolService = defineAsyncComponent(() => import('./SchoolService.vue'))
const support = ref<InstanceType<typeof SchoolService>>()
const billingTab = ref<BillingTab>('overview')
const CreditOrders=defineAsyncComponent(()=>import('./CreditOrders.vue'))
const creditApprovals=ref<InstanceType<typeof CreditOrders>>()
import PolicyReminders from './PolicyReminders.vue'
const BudgetsView = lazyPanel(() => import('./BudgetsView.vue'))
const DirectoryView = lazyPanel(() => import('./DirectoryView.vue'))
const RolesView = lazyPanel(() => import('./RolesView.vue'))
import { mayPay, mayReview, notificationScope, permissions, roles, type Claim, type Role, type Scope, type User } from './office'
import { errorText, request } from './api'
import { createReadGuard } from './scoped-read'
import { queues, type DeskClaim, type DeskRow, type Workbench } from './desk'
import { withMissing } from '../../shared/desk-query'
import type { Priority } from '../../shared/desk-priority'
import DeskFinder from './DeskFinder.vue'
import { preset, enabled, validModules, type Modules } from '../../shared/school-modules'
const SchoolSettings = lazyPanel(() => import('./SchoolSettings.vue'))
import { useDeskServices } from './use-desk-services'
const DeskServiceEditor = lazyPanel(() => import('./DeskServiceEditor.vue'))
import { foodAccess } from './food'
import type { MealGap, RecordTarget } from './wechat'
import type { StartDraft } from './claim-drafts'
import DeskCalendar from './DeskCalendar.vue'
import WorkbenchView from './WorkbenchView.vue'
const RepairsView = lazyPanel(() => import('./RepairsView.vue'))
const LeavesView = lazyPanel(() => import('./LeavesView.vue'))
const AnnouncementsView = lazyPanel(() => import('./AnnouncementsView.vue'))

const VenuesView = defineAsyncComponent(() => import('./VenuesView.vue'))
const LeaveAttendance = defineAsyncComponent(() => import('./LeaveAttendance.vue'))
const PaymentsView = defineAsyncComponent(() => import('./PaymentsView.vue'))
const PaymentPolicyView = defineAsyncComponent(() => import('./PaymentPolicyView.vue'))
const paymentPolicy = ref<InstanceType<typeof PaymentPolicyView>>()
const payments = ref<InstanceType<typeof PaymentsView>>()
const AgentCenter = defineAsyncComponent(() => import('./AgentCenter.vue'))
const agents = ref<InstanceType<typeof AgentCenter>>()
const PurchasesView = defineAsyncComponent(() => import('./PurchasesView.vue'))
const purchases = ref<InstanceType<typeof PurchasesView>>()
const focusPurchase = ref<number>()
const TravelsView = defineAsyncComponent(() => import('./TravelsView.vue'))
const travels = ref<InstanceType<typeof TravelsView>>()
const focusTravel = ref<number>()
const focusPayment = ref<number>()
const FoodView = defineAsyncComponent(() => import('./FoodView.vue'))
const MealsView = defineAsyncComponent(() => import('./MealsView.vue'))
const meals = ref<InstanceType<typeof MealsView>>()
const focusMeal = ref<number>()
const focusGap = ref<MealGap>()
const mealKey = ref(0)
const food = ref<InstanceType<typeof FoodView>>()
const focusFood = ref<number>()
const MeetingsView = defineAsyncComponent(() => import('./MeetingsView.vue'))
const MeetingTasksView = defineAsyncComponent(() => import('./MeetingTasksView.vue'))
const WechatDrawer = defineAsyncComponent(() => import('./WechatDrawer.vue'))
const ClaimDrafts = defineAsyncComponent(() => import('./ClaimDrafts.vue'))
const SchoolOnboarding = defineAsyncComponent(() => import('./SchoolOnboarding.vue'))
const SchoolMaintenance = defineAsyncComponent(() => import('./SchoolMaintenance.vue'))
const ModelCenter = defineAsyncComponent(() => import('./ModelCenter.vue'))
const models = ref<InstanceType<typeof ModelCenter>>()
const setupUnit = ref(0)
const routeUnit = ref<number>()
const maintenance = ref<InstanceType<typeof SchoolMaintenance>>()
const ApprovalCenter = defineAsyncComponent(() => import('./ApprovalCenter.vue'))
const approvals = ref<InstanceType<typeof ApprovalCenter>>()
const importStaff = ref(false)
const cloud = ref<InstanceType<typeof ClaimDrafts>>()
const startDraft = ref<StartDraft>()
const wechat = ref<'settings' | 'messages'>()

const props = defineProps<{ user: User }>()
const archivePulse = shallowRef(mayReview(props.user) && rememberExports() ? {open:false} : undefined)
provide(archiveSignal, open => {
  if (mayReview(props.user)) {
    rememberExports(true)
    archivePulse.value = {open}
  }
})
const emit = defineEmits<{ logout: []; password: []; unbound: [] }>()
const access = permissions(props.user)
const hasFood = foodAccess(props.user)
const center = access.root || mayReview(props.user)

const sections = {
  console: { name:'管理首页',group:'管理控制台',icon:LayoutDashboard,description:'' },
  billing: { name:'AI 用量与账单',group:'管理控制台',icon:Wallet,description:'' },
  creditApprovals: {name:'积分追加审批',group:'经费管理',icon:Wallet,description:'核对学校 AI 积分充值申请的账期、积分、合同金额和申请原因。'},
  home: { name: '工作台', group: '日常办公', icon: LayoutDashboard, description: '' },
  todo: { name: '待办中心', group: '日常办公', icon: ListTodo, description: '集中办理需要你处理的事项，点击对应记录查看详情。' },
  progress: { name: '申请进行中', group: '日常办公', icon: Clock3,
    description: '只显示本人尚在办理的申请和食安事项。退回待补正的单据请到待办中心查看。' },
  food: { name: '校园食安', group: '日常办公', icon: Soup, description: '' },
  travels: { name: '差旅与借款', group: '经费管理', icon: Luggage, description: '出发前申请经费和预借款。返程后在原单核对行程、提交报销，按差额补付或归还。' },
  purchases: { name: '采购与对账', group: '经费管理', icon: ShoppingBasket, description: '' },
  agents: { name: '智能体中心', group: access.root ? '组织管理' : '日常办公', icon: Sparkles, description: '' },
  meals: { name: access.root ? '食安岗位与排班' : '陪餐管理', group: access.root ? '组织管理' : '日常办公', icon: CalendarClock, description: '' },
  calendar: { name: '我的日程', group: '日常办公', icon: CalendarDays, description: '按月或按周查看个人安排。加入待办的日程会同步显示在工作台。' },
  meetings: { name: access.admin ? '会议管理' : '会议签到', group: '日常办公', icon: ScanLine,
    description: access.admin ? '创建会议、出示签到码并导出出勤名单。会议开始后，可发布纪要并分派待办。' : '查看会议材料、纪要和出勤记录。请在签到时段使用微信小程序扫描现场二维码。' },
  meetingTasks: { name: access.admin ? '会议督办' : '会议待办', group: '日常办公', icon: ListChecks,
    description: access.admin ? '跟进本人分派的纪要事项，催办或改派未完成事项，验收落实反馈。' : '按期反馈本人负责的事项，查看验收结果或补充材料。' },
  announcements: { name: '行政通知', group: '日常办公', icon: Megaphone,
    description: access.admin ? '按部门或人员发布通知，跟进本人发布的通知并导出回执明细。' : '打开通知后请点击「确认收到」。逾期仍可回执，已回执的通知可在这里查阅。' },
  pending: { name: '待我审批', group: '审批工作台', icon: ClipboardList, description: '查看分派给你的报账，按风险和部门筛选，核对后办理。' },
  processed: { name: '我的已办', group: '审批工作台', icon: CheckCheck, description: '回看已处理的报账单及各版本的审批记录。' },
  mine: { name: '我的申请', group: '日常办公', icon: ReceiptText, description: '查看本人提交的报账、差旅、采购、报修、请假、预约和食安事项。采购报账退回后请从原采购单补件。' },
  leaves: { name: access.teacher ? '请假申请' : '请假审批', group: '日常办公', icon: CalendarClock,
    description: access.teacher ? '请假前核对额度和证明要求。批准后同步到个人日程，返岗后可在原单销假。' : '核对请假时段、计假工时和证明材料，按审批顺序办理。' },
  attendance: { name: access.admin ? '考勤管理' : '考勤统计', group: access.admin ? '组织管理' : '日常办公', icon: ListChecks,
    description: access.admin ? '按年度设置假期额度、证明要求、分级审批和调休安排。' : '查看请假工时、年度余额和销假进度。' },
  repairs: { name: access.admin ? '报修派单' : access.technician ? '维修工单' : '校园报修', group: '日常办公', icon: Wrench,
    description: access.admin ? '管理校内维修和签约维保人员，跟踪派单、施工与验收进度。'
      : access.technician ? '接单后请先到场检查。收费维修须待使用部门批准后施工。'
      : access.teacher ? '提交故障说明和现场照片，跟踪维修进度，完工后验收。' : '核对本部门的维修报价、现场照片与费用依据。' },
  archive: { name: '归档台账', group: '经费管理', icon: Archive, description: '查看终审通过的报账单、归档编号与完整审批记录。' },
  payments: { name: '付款与入账', group: '经费管理', icon: Banknote, description: '出纳在付款批次中按实际银行结果登记并上传回单，其他财务核对后入账。系统不发起银行转账。' },
  paymentPolicy: { name: '付款设置', group: '经费管理', icon: Banknote, description: '设置报账归档后的出纳分配和付款审批流程，已归档单据和已有付款批次保持原流程。' },
  budgets: { name: '预算管理', group: '经费管理', icon: Wallet, description: '按年度分配部门和项目经费。采购申请先预占额度，转报账不重复占用，终审通过后扣减。' },
  onboarding: { name:'新校开通',group:'组织管理',icon:ListChecks,description:'选择试办部门，检查首笔报账所需的人员、制度和预算。更新配置后回到这里复检。' },
  maintenance: { name:'运行与交付',group:'管理控制台',icon:ShieldCheck,description:'检查部署版本、备份恢复和服务状态，管理预约到期与临时数据清理。' },
  service: { name:'客户服务',group:'管理控制台',icon:Headset,description:'' },
  models: { name:'AI 模型管理',group:'组织管理',icon:Cpu,description:'' },
  modules: { name:'学校模块',group:'组织管理',icon:LayoutDashboard,description:'选择核心版、扩展版，或按学校实际需要调整服务。' },
  users: { name: '用户与权限', group: '组织管理', icon: Users, description: '管理职工账号、所属部门及业务角色。' },
  roles: { name: '角色权限', group: '组织管理', icon: UserRoundCog, description: '查看各角色的办理范围、人员分配与部门审批配置。' },
  approvals: { name: '审批配置中心', group: '组织管理', icon: Workflow, description: '导入教职工，配置审批人、报账分档与会签规则，管理临时代理和在途交接。' },
  policies: { name: '材料规则', group: '经费管理', icon: ListChecks, description: '核定五类报账的金额分档、事前申请单、会议纪要和材料份数。新提交及退回重提使用最新版本，历史单据保留原规则。' },
  units: { name: '部门目录', group: '组织管理', icon: Network, description: access.root ? '管理部门层级及编号，维护审批归属。' : '查看校内组织架构与部门编号。' },
  expense: { name: '报账预检', group: '经费管理', icon: FilePenLine, description: '填写报账类型与金额，核对材料要求和默认审批路径。' },
  drafts: { name: access.teacher ? '我要报账' : '本地草稿', group: '经费管理', icon: Files,
    description: access.teacher ? '拍票或手动填写，草稿自动同步到手机和电脑。提交后才占用经费。' : '本地草稿只保存在当前浏览器。' },
  risk: { name: center ? 'AI 风控中心' : '风险复核', group: center ? '经费管理' : '业务预览', icon: ShieldCheck,
    description: access.root ? '查看全校匿名统计，调整合同检查规则和财务预警阈值。'
      : center ? '查阅合同与财务风险，核对原单并记录纠错反馈。' : '按当前口径用示例金额试算签收单预警。' },
  venues: { name: access.admin ? '场馆管理' : '场馆预约', group: '日常办公', icon: Landmark,
    description: access.admin ? '审批场馆申请，查看空闲时段并维护可预约场馆。批准后锁定时段。' : '查询空闲时段，申请使用场馆。提交后请等待行政审批。' },
}
type Page = keyof typeof sections
const pages: Page[] = ['home', 'todo']
if (hasFood) pages.push('food')
if (access.root) pages.unshift('console','billing')
if (access.teacher) pages.push('mine')
if (access.business || hasFood) pages.push('progress')
if (access.leaves) pages.push('leaves')
if (access.admin || access.leaves) pages.push('attendance')
if (access.repairs) pages.push('repairs')
if (hasFood) pages.push('meals')
if (!access.technician) pages.push('agents')
if (access.admin || access.business) pages.push('announcements','meetings','meetingTasks','venues')
pages.push('calendar')
if (access.reviewer) pages.push('pending', 'processed')
if (hasFood) pages.push('purchases','travels')
if (access.business) pages.push('archive')
if (mayPay(props.user)) pages.push('payments')
const mayApproveCredit=access.reviewer && props.user.roles.includes('school_leader')
if(mayApproveCredit)pages.push('creditApprovals')
if (mayReview(props.user)) pages.push('budgets')
if (access.root) pages.push('onboarding','users','modules','models','maintenance','service')
if (access.admin) pages.push('units')
if (access.root) pages.push('roles', 'approvals', 'meals', 'policies', 'paymentPolicy')
if (!access.technician) pages.push('expense')
if (access.business) pages.push('drafts')
if (access.business || access.root) pages.push('risk')
const modules=ref<Modules>(preset(0,false))
const settings=ref<InstanceType<typeof SchoolSettings>>()
const simple=access.teacher && !access.reviewer
function available(key:string){
  if (key==='payments' || key==='travels' || key==='paymentPolicy') return modules.value.budgets
  return enabled(modules.value,access.root && key==='meals' ? 'food' : key)
}
const visiblePages=computed(()=>pages.filter(k=>available(k) && !(access.teacher && k==='expense') &&
  (k!=='meals' || access.root) && !(simple && ['risk','agents','purchases','travels','archive','progress'].includes(k))))
// Derive every shortcut from the same authorized pages used by search and navigation.
type Folder = {label:string;icon:typeof Users;keys:Page[];daily?:boolean}
const menuItems: (Page|Folder)[] = [
  'console',
  {label:'学校与人员',icon:Users,keys:['onboarding','modules','units','users','roles','attendance','meals']},
  {label:'审批与制度',icon:Workflow,keys:['approvals','policies','paymentPolicy','risk']},
  'billing',
  {label:'AI 服务与模型',icon:Cpu,keys:['models','agents']},
  'maintenance',
  'service',
]
const currentSchool=ref('')
const compactNames:Partial<Record<Page,string>>={ users:'职工账号',approvals:'审批流程',models:'模型管理',agents:'智能体',meals:'食安排班',risk:'风险管理',attendance:'考勤管理',meetingTasks:'纪要督办',announcements:'行政通知' }
const directory=computed(()=>{
  const remaining=new Set(visiblePages.value)
  const menus:(Folder|{page:Page})[]=[]
  for(const item of menuItems){
    if(typeof item==='string'){
      if(remaining.delete(item))menus.push({page:item})
    }else{
      const keys=item.keys.filter(k=>remaining.delete(k))
      if(keys.length)menus.push({...item,keys})
    }
  }
  if(remaining.size)menus.push({label:'日常办公',icon:CalendarDays,keys:[...remaining],daily:true})
  return menus
})
const folded=ref(new Set<string>())
function toggleGroup(label:string){
  if(collapsed.value && !mobileNav.value){ collapsed.value=false; folded.value.delete(label); return }
  if(folded.value.has(label)) folded.value.delete(label)
  else folded.value.add(label)
}
function pageGroup(key:Page){
  if(access.root){
    const folder=menuItems.find((item):item is Folder=>typeof item!=='string' && item.keys.includes(key))
    if(folder)return folder.label
  }
  return sections[key].group
}
const groups=computed(()=>[...new Set(visiblePages.value.map(k=>sections[k].group))])
function syncModules(value:Modules) {
  if(validModules(value) && value.version>=modules.value.version) modules.value=value
}
async function readModules(){
  try {
    syncModules(await request<Modules>('auth/modules'))
  } catch { /* 可继续打开核心服务。可选业务同时由服务端校验。 */ }
}

const page = ref<Page>(pages[0])
const initialPriority=ref<Priority|'待审批'>('')
async function showAllTodo(priority:Priority|'待审批') {
  initialPriority.value=priority
  try { await navigate('todo'); await nextTick() }
  finally { initialPriority.value='' }
}
const deskView = ref<InstanceType<typeof WorkbenchView>>()
const calendar = ref<InstanceType<typeof DeskCalendar>>()
type CalendarTarget = { date?: string; focusId?: number; create?: boolean }
const calendarTarget = ref<CalendarTarget>({})
const calendarKey = ref(0)
const repairs = ref<InstanceType<typeof RepairsView>>()
const focusRepair = ref<number>()
const leaves = ref<InstanceType<typeof LeavesView>>()
const focusLeave = ref<number>()
const announcements = ref<InstanceType<typeof AnnouncementsView>>()
const focusAnnouncement = ref<number>()
const meetings = ref<InstanceType<typeof MeetingsView>>()
const focusMeeting = ref<number>()
const meetingTasks = ref<InstanceType<typeof MeetingTasksView>>()
const focusTask = ref<number>()
const venues = ref<InstanceType<typeof VenuesView>>()
const focusBooking = ref<number>()
const application = ref<'claims' | 'repairs' | 'leaves' | 'venues' | 'food' | 'purchases' | 'travels'>('claims')
const desk = shallowRef<Workbench>()
const loading = ref(false)
const failure = ref('')
const count = computed(() => desk.value && withMissing(queues(desk.value).todo.length,desk.value.claimTotals))
const mealCount = computed(() => desk.value?.meals?.filter(s=>s.mine && s.todo && s.state==='scheduled' && s.date===desk.value?.today).length)
const selectedPage = computed(() => page.value==='meals' && !access.root ? 'food' : page.value)
const tones: Partial<Record<Page,string>> = {
  agents: 'violet', models: 'aqua', purchases: 'orange', travels: 'blue', meetingTasks: 'violet',
  leaves: 'blue', repairs: 'orange', meetings: 'violet', announcements: 'red', venues: 'aqua', mine: 'blue',
  pending: 'blue', users: 'blue', budgets: 'orange', units: 'orange', drafts: 'orange', roles: 'violet',
  approvals: 'aqua', processed: 'violet', policies: 'red', archive: 'aqua', risk: 'violet', todo: 'violet', calendar: 'aqua',
}
const apps = [
  ...(access.teacher ? [
    { key: 'claim', label: '我要报账', icon: ReceiptText, tone: 'green', group: '经费管理' },
    { key: 'scan', label: '发票扫描', icon: ScanText, tone: 'aqua', group: '经费管理' },
  ] : []),
  ...pages.map(key => ({ key, label: sections[key].name, icon: sections[key].icon, tone: tones[key] ?? 'green', group: pageGroup(key) })),
  { key: 'create', label: '添加日程', icon: CalendarPlus, tone: 'green', group: '日常办公' },
  ...(access.business ? [{ key: 'notices', label: '站内通知', icon: Bell, tone: 'red', group: '日常办公' }] : []),
  { key: 'messages', label: '微信与消息', icon: MessagesSquare, tone: 'aqua', group: '日常办公' },
]
const availableApps=computed(()=>apps.filter(app=>available(app.key) && !(access.teacher && app.key==='expense') && (app.key!=='meals' || access.root))
  .map(app=>access.teacher && app.key==='drafts' ? {...app,label:'报账草稿'} : app))
const { shortcuts, editing: editingServices, saveSynced: saveServices, refresh: refreshServices } = useDeskServices(() => props.user, availableApps)
function refreshVisibleServices(){ if(!document.hidden && !editingServices.value)void refreshServices() }
onMounted(()=>document.addEventListener('visibilitychange',refreshVisibleServices))
onBeforeUnmount(()=>document.removeEventListener('visibilitychange',refreshVisibleServices))
const searchOpen = ref(false)
const appsOnly = ref(false)
const finder = ref<InstanceType<typeof DeskFinder>>()
const quickClaim = shallowRef<DeskClaim>()
const quickResult = shallowRef<QuickResult>()
function reviewed(outcome?:QuickResult) {
  quickResult.value=outcome
  void notifications.value?.count()
  void readDesk()
}
watch(page,()=>{quickResult.value=undefined})
const shortcutHint = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ K' : 'Ctrl K'
const reads = createReadGuard()
const opens = createReadGuard()
// Only share reads within this mounted, authenticated workspace. A mutation, explicit refresh
// or a change of visibility always starts a new read and invalidates its predecessor.
let lastRead = 0, currentPath = '', lastModuleCheck = 0
function deskPath(target:Page) {
  return target==='todo' || target==='progress' ? 'workbench' : 'workbench?view=home'
}
function ensureDesk(target:Page) {
  const path=deskPath(target)
  if (currentPath===path && (loading.value || desk.value && Date.now()-lastRead<5000)) return
  void loadDesk(path)
}
function readDesk() { return loadDesk(deskPath(page.value)) }
async function loadDesk(path:string) {
  currentPath=path
  if (path==='workbench' && desk.value?.claimTotals) desk.value=undefined
  void reminders.value?.refresh()
  if (Date.now()-lastModuleCheck>15_000) {
    lastModuleCheck=Date.now()
    void readModules()
  }
  const ticket = reads.begin()
  loading.value = true
  try {
    const data = await request<Workbench>(path, undefined, undefined, ticket.signal)
    if (reads.accepts(ticket)) { desk.value = data; failure.value = ''; lastRead=Date.now() }
  } catch (err) {
    if (reads.accepts(ticket)) { desk.value = undefined; failure.value = errorText(err) }
  } finally {
    if (reads.accepts(ticket)) loading.value = false
  }
}
function service(key: string) {
  if (key === 'search') return search(false)
  if (key === 'apps') return search(true)
  searchOpen.value = false
  if (key === 'notices') void notifications.value?.refresh()
  else if (key === 'messages') wechat.value = 'settings'
  else if (access.teacher && (key === 'claim' || key === 'scan')) {
    void beginDraft({ category: 'procurement', amountCents: 0, scan: true })
  }
  else if (key === 'create') openCalendar(undefined, undefined, true)
  else if (pages.includes(key as Page)) void navigate(key as Page)
}
function openCalendar(date?: string, focusId?: number, create = false) {
  void navigate('calendar', undefined, '', undefined, { date, focusId, create })
}
function openTask(row: DeskRow) {
  if (quickClaim.value || editingServices.value) return
  if (row.kind === 'approval' && row.item.canDecide && access.reviewer && !row.item.canResubmit) {
    opens.cancel()
    quickResult.value = undefined
    quickClaim.value = row.item
    return
  }
  return openDeskRow(row)
}
function openDeskRow(row: DeskRow) {
  searchOpen.value = false
  if (row.kind === 'task') return openCalendar(row.item.date, row.item.id)
  return openRecord(row)
}
async function openRecord(row: RecordTarget, expectedArchive?:string) {
  if (row.kind === 'payment') {
    if (!mayPay(props.user) || !modules.value.budgets) {
      ElMessage.warning('当前无法办理付款，请刷新后检查权限。')
      return
    }
    return navigate('payments', undefined, '', undefined, undefined, row.id)
  }
  if (row.kind === 'travel') return navigate('travels', undefined, '', undefined, undefined, row.id)
  if (row.kind === 'purchase') return navigate('purchases', undefined, '', undefined, undefined, row.id)
  if (row.kind === 'meal') return navigate('meals', undefined, '', undefined, undefined, row.id)
  if (row.kind === 'meal-gap') return navigate('meals', undefined, '', undefined, undefined, undefined, undefined, 'overview', row.gap)
  if (row.kind === 'food') return navigate('food', undefined, '', undefined, undefined, row.id)
  if (row.kind === 'leave') return openLeave(row.id)
  if (row.kind === 'announcement') return openAnnouncement(row.id)
  if (row.kind === 'booking') return openBooking(row.id)
  if (row.kind === 'meeting') return navigate('meetings', undefined, '', undefined, undefined, row.id)
  if (row.kind === 'followup') return navigate('meetingTasks', undefined, '', undefined, undefined, row.id)
  if (row.kind === 'repair') return navigate('repairs', undefined, '', undefined, undefined, row.id)
  const ticket = opens.begin()
  try {
    const claim = await request<Claim>('claims/' + row.id, undefined, undefined, ticket.signal)
    if (!opens.accepts(ticket)) return
    if(expectedArchive && (claim.state!=='archived' || claim.archiveNo!==expectedArchive)) {
      ElMessage.warning('归档编号与记录不符，请核对审批单。')
      return
    }
    const scope = row.kind === 'approval' ? notificationScope(props.user, claim) : 'mine'
    if (!scope || claim.id !== row.id || !pages.includes(scope)) throw new Error('单据已变更，请刷新后重试。')
    await navigate(scope, undefined, '', claim)
  } catch (err) {
    if (opens.accepts(ticket)) { ElMessage.warning(errorText(err)); void readDesk() }
  }
}
function search(onlyApps = false) {
  if (searchOpen.value || editingServices.value || quickClaim.value || mobileNav.value || modalVisible()) return false
  appsOnly.value = onlyApps
  searchOpen.value = true
  if (!onlyApps) ensureDesk(page.value)
  return true
}
function shortcut(event: KeyboardEvent) {
  if (canOpenSearch(event) && search()) event.preventDefault()
}
const noticeClaim = ref<Claim>()
const notifications = ref<InstanceType<typeof Notifications>>()
const reminders = ref<InstanceType<typeof PolicyReminders>>()
const policies = ref<InstanceType<typeof PoliciesView>>()
const budgets = ref<InstanceType<typeof BudgetsView>>()
const risk = ref<InstanceType<typeof RiskCenter>>()
const claims = ref<InstanceType<typeof Claims>>()
const userFilter = ref<Role | ''>('')
const section = computed(() => ({...sections[page.value],group:pageGroup(page.value)}))
const collapsed = ref(false)
const mobileNav = ref(false)
const navToggle = ref<HTMLButtonElement>()
const navClose = ref<HTMLButtonElement>()
const narrow = window.matchMedia('(max-width: 940px)')
function dismissNav() {
  if (mobileNav.value) mobileNav.value = false
}
watch(mobileNav, open => {
  if (open) navClose.value?.focus({ preventScroll: true })
  else if (narrow.matches && !modalVisible()) navToggle.value?.focus({ preventScroll: true })
}, { flush: 'post' })
const help = ref(false)
const drafts = ref<Draft[]>([])
const draft = ref<Draft | null>(null)
const connection = ref<'loading' | 'offline' | 'online'>('loading')
const rulesReady = ref(false)
const schoolService = ref(false)
const demoService = ref(false)
const statusText = computed(() => ({
  loading: '正在连接', offline: '服务离线', online: demoService.value ? '演示环境' : schoolService.value ? '校园服务在线' : '本地服务在线',
}[connection.value]))

async function refresh() {
  connection.value = 'loading'
  try {
    const status = await getStatus()
    rulesReady.value = status.rulesReady
    demoService.value = status.environment === 'demo'
    schoolService.value = status.mode === 'school'
    connection.value = 'online'
  } catch {
    connection.value = 'offline'
    rulesReady.value = false
  }
}

function readLocal() {
  try {
    drafts.value = readDrafts(props.user.id)
    return true
  } catch {
    ElMessage.error('无法读取草稿，请检查当前浏览器的网站存储设置。')
    return false
  }
}

function updateLocal(list: Draft[]) {
  try {
    saveDrafts(props.user.id, list)
    drafts.value = list
    return true
  } catch {
    ElMessage.error('无法保存更改，请检查浏览器可用空间和存储权限。')
    return false
  }
}

function save(value: Expense) {
  if (!readLocal()) return
  const item = { ...value, id: draft.value?.id ?? crypto.randomUUID(), updatedAt: Date.now() }
  if (!updateLocal([item, ...drafts.value.filter(d => d.id !== item.id)])) return
  draft.value = item
  ElMessage.success('已保存到本地草稿')
}

async function remove(item: Draft) {
  const choice = await ElMessageBox.confirm('删除这条本地草稿后无法恢复。', '删除草稿', {
    confirmButtonText: '删除', cancelButtonText: '取消', type: 'warning',
  }).catch(() => false)
  if (!choice || !readLocal()) return
  if (!updateLocal(drafts.value.filter(d => d.id !== item.id))) return
  if (draft.value?.id === item.id) draft.value = null
  ElMessage.success('已删除草稿')
}

function openBooking(id: number) { return navigate('venues', undefined, '', undefined, undefined, id) }
function openLeave(id: number) { return navigate('leaves', undefined, '', undefined, undefined, id) }
function openAnnouncement(id?: number) { return navigate('announcements', undefined, '', undefined, undefined, id) }

function beginDraft(start: StartDraft) {
  return navigate('drafts', undefined, '', undefined, undefined, undefined, start)
}
function submitted(claim: Claim) {
  void readDesk()
  openNotice('mine', claim)
}

function openSetup(target: Page | 'import'):void {
  if (target === 'billing') return void openAdmin('billing',undefined,'license')
  if (target === 'paymentPolicy' && !modules.value.budgets) return void navigate('modules')
  if (target === 'import') importStaff.value = true
  void navigate(target === 'import' ? 'approvals' : target)
}

function openAdmin(key:string,unit?:number,tab?:BillingTab){
  if(!access.root)return
  if(key==='import')return openSetup('import')
  if(key==='billing')return navigate('billing',undefined,'',undefined,undefined,undefined,undefined,tab)
  if(key==='approvals')return navigate('approvals',undefined,'',undefined,undefined,unit)
  service(key)
}
async function navigate(target: Page, item?: Draft, filter: Role | '' = '', claim?: Claim, date?: CalendarTarget, focusId?: number, start?: StartDraft, tab: BillingTab = 'overview', gap?:MealGap) {
  if (quickClaim.value || !pages.includes(target)) return
  opens.cancel()
  if (cloud.value && target !== page.value && !await cloud.value.canLeave()) return
  if (deskView.value && target !== page.value && !await deskView.value.canLeave()) return
  if (calendar.value && (target !== page.value || date) && !await calendar.value.canLeave()) return
  if (claims.value && (target !== page.value || claim) && !await claims.value.canLeave()) return
  if (repairs.value && (target !== page.value || focusId || claim) && !await repairs.value.canLeave()) return
  if (food.value && (target !== page.value || focusId || claim) && !await food.value.canLeave()) return
  if (travels.value && (target !== page.value || focusId || claim) && !await travels.value.canLeave()) return
  if (purchases.value && (target !== page.value || focusId || claim) && !await purchases.value.canLeave()) return
  if (meals.value && !await meals.value.canLeave()) return
  if (leaves.value && (target !== page.value || focusId || claim) && !await leaves.value.canLeave()) return
  if (announcements.value && (target !== page.value || focusId || claim) && !await announcements.value.canLeave()) return
  if (venues.value && (target !== page.value || focusId || claim) && !await venues.value.canLeave()) return
  if (meetings.value && (target !== page.value || focusId || claim) && !await meetings.value.canLeave()) return
  if (meetingTasks.value && target !== page.value && !await meetingTasks.value.canLeave()) return
  if (page.value === 'policies' && target !== page.value && policies.value && !await policies.value.canLeave()) return
  if (page.value === 'budgets' && target !== page.value && budgets.value && !await budgets.value.canLeave()) return
  if (payments.value && (target !== page.value || focusId) && !payments.value.canLeave()) return
  if (page.value === 'risk' && target !== page.value && risk.value && !await risk.value.canLeave()) return
  if (approvals.value && target !== page.value && !await approvals.value.canLeave()) return
  if (paymentPolicy.value && target !== page.value && !await paymentPolicy.value.canLeave()) return
  if (agents.value && target !== page.value && !await agents.value.canLeave()) return
  if (billing.value && target !== page.value && !await billing.value.canLeave()) return
  if (support.value && target !== page.value && !await support.value.canLeave()) return
  if (creditApprovals.value && target !== page.value && !await creditApprovals.value.canLeave()) return
  if (models.value && target !== page.value && !await models.value.canLeave()) return
  if (settings.value && target !== page.value && !await settings.value.canLeave()) return
  if (maintenance.value?.busy && target !== page.value) return
  if(target==='billing') billingTab.value=tab
  if(access.root) folded.value.delete(pageGroup(target))
  routeUnit.value = target !== 'approvals' ? undefined : page.value === 'onboarding' ? setupUnit.value : focusId
  if (target !== 'approvals') importStaff.value = false
  userFilter.value = filter
  if (target === 'repairs') focusRepair.value = focusId
  if (target === 'food' || target === 'meals') {
    focusFood.value = target === 'food' ? focusId : undefined
    focusMeal.value = target === 'meals' ? focusId : undefined
    focusGap.value = gap
    mealKey.value++
  }
  if (target === 'travels') focusTravel.value = focusId
  if (target === 'payments') focusPayment.value = focusId
  if (target === 'purchases') focusPurchase.value = focusId
  if (target === 'leaves') focusLeave.value = focusId
  if (target === 'announcements') focusAnnouncement.value = focusId
  if (target === 'venues') focusBooking.value = focusId
  if (target === 'meetings') focusMeeting.value = focusId
  if (target === 'meetingTasks') focusTask.value = focusId
  if (target === 'mine' && (target !== page.value || claim)) application.value = 'claims'
  if (target === 'calendar' && (page.value !== target || date)) {
    calendarTarget.value = date ?? {}
    calendarKey.value++
  }
  if (target === 'console' || target === 'home' || target === 'todo' || target === 'progress') {
    if (page.value==='drafts') void loadDesk(deskPath(target))
    else ensureDesk(target)
  }
  if (target === 'drafts') {
    readLocal()
    startDraft.value = start
    if (start && page.value === 'drafts') cloud.value?.create(start)
    else cloud.value?.sync()
  }
  if (target === 'expense' && (target !== page.value || item)) draft.value = item ?? null
  // Only hand off the selected revision after every unsaved-change guard has agreed.
  noticeClaim.value = claim
  page.value = target
  mobileNav.value = false
  window.scrollTo({ top: 0 })
}

function openNotice(scope: Scope, claim: Claim) {
  void navigate(scope, undefined, '', claim)
}

async function switchApplications(next: typeof application.value) {
  if (travels.value && !await travels.value.canLeave()) return
  if (purchases.value && !await purchases.value.canLeave()) return
  if (food.value && !await food.value.canLeave()) return
  if (next === application.value || (venues.value && !await venues.value.canLeave()) || (repairs.value && !await repairs.value.canLeave())
      || (claims.value && !await claims.value.canLeave()) || (leaves.value && !await leaves.value.canLeave())) return
  application.value = next
}

watch(page, () => { document.title = section.value.name + ' · 校园智慧办公' }, { immediate: true })
function syncDesk() {
  if (document.hidden) return
  void readDesk()
  deskView.value?.refreshCalendar()
  void calendar.value?.refresh()
  leaves.value?.sync()
  announcements.value?.sync()
  meetings.value?.sync()
  meetingTasks.value?.sync()
  venues.value?.sync()
  food.value?.sync()
  meals.value?.sync()
  agents.value?.sync()
  travels.value?.sync()
  purchases.value?.sync()
  cloud.value?.sync()
}
let polling: number
onMounted(() => {
  if (access.business) readLocal()
  refresh()
  void readDesk()
  const archive = /^#archive\/(\d+)\/(DA-[A-Z0-9-]+)$/.exec(location.hash)
  if(archive && access.business) {
    history.replaceState(history.state,'',location.pathname+location.search)
    void openRecord({kind:'approval',id:Number(archive[1])},archive[2])
  }
  window.addEventListener('keydown', shortcut)
  narrow.addEventListener('change', dismissNav)
  document.addEventListener('visibilitychange', syncDesk)
  polling = window.setInterval(syncDesk, 60_000)
})
onBeforeUnmount(() => {
  reads.cancel()
  opens.cancel()
  window.removeEventListener('keydown', shortcut)
  narrow.removeEventListener('change', dismissNav)
  document.removeEventListener('visibilitychange', syncDesk)
  window.clearInterval(polling)
})
</script>

<template>
  <div class="shell" :class="{ collapsed, 'mobile-nav': mobileNav }" @keydown.esc="mobileNav = false">
    <button v-if="mobileNav" class="scrim" aria-label="关闭导航" tabindex="-1" @click="dismissNav"></button>
    <aside class="sidebar" id="business-nav" aria-label="业务导航">
      <div class="brand">
        <img src="/emblem.svg" alt="" width="36" height="36" />
        <strong>校园智慧办公</strong>
        <button ref="navClose" class="icon-link mobile-only" aria-label="关闭导航" @click="dismissNav"><X /></button>
      </div>
      <nav v-if="access.root" class="office-nav admin-menu" aria-label="管理控制台">
        <template v-for="folder in directory" :key="'page' in folder?folder.page:folder.label">
          <button v-if="'page' in folder" :id="'nav-'+folder.page" :title="sections[folder.page].name"
            :class="{ active:page===folder.page }" :aria-current="page===folder.page?'page':undefined" @click="navigate(folder.page)">
            <component :is="sections[folder.page].icon" :size="18" /><span>{{ sections[folder.page].name }}</span>
          </button>
          <div v-else class="admin-folder" :class="{daily:folder.daily}">
            <button :title="folder.label" :class="{selected:folder.keys.includes(page)}" :aria-expanded="!folded.has(folder.label)" @click="toggleGroup(folder.label)">
              <component :is="folder.icon" :size="18" /><span>{{ folder.label }}</span><ChevronRight :size="14" class="arrow"/>
            </button>
            <div v-show="!folded.has(folder.label)" class="admin-links">
              <button v-for="key in folder.keys" :key="key" :id="'nav-'+key" :title="sections[key].name"
                :class="{active:key===page}" :aria-current="key===page?'page':undefined" @click="navigate(key)">
                {{ compactNames[key] || sections[key].name }}
              </button>
            </div>
          </div>
        </template>
      </nav>
      <nav v-else class="office-nav">
        <template v-for="group in groups" :key="group">
          <h2 v-if="group !== '日常办公'">{{ group }}</h2>
          <button v-for="key in visiblePages.filter(i => sections[i].group === group)" :key="key"
            :class="{ active: selectedPage === key }" :aria-current="selectedPage === key ? 'page' : undefined"
            :id="'nav-' + key" :title="sections[key].name" @click="navigate(key)">
            <component :is="sections[key].icon" :size="19" />
            <span>{{ sections[key].name }}</span>
            <small v-if="key === 'todo' && count" class="nav-count">{{ count }}</small>
            <small v-if="key === 'food' && mealCount" class="nav-count" title="今日本人待填陪餐">{{ mealCount }}</small>
            <small v-if="key === 'drafts' && !access.teacher">{{ drafts.length }}</small>
          </button>
        </template>
      </nav>
      <footer class="account">
        <div class="profile"><b>{{ user.name.slice(0, 1) }}</b><span><strong>{{ user.name }}</strong>{{ user.unitName }}</span></div>
        <p>{{ user.roles.map(r => roles[r]).join(' · ') }}</p>
        <div>
          <button id="wechat-account" title="微信与消息" @click="mobileNav = false; wechat = 'settings'"><MessagesSquare :size="16" /><span>微信与消息</span></button>
        </div>
        <div>
          <button id="change-password" title="修改密码" @click="mobileNav = false; emit('password')"><KeyRound :size="16" /><span>修改密码</span></button>
          <button id="logout" title="退出登录" @click="emit('logout')"><LogOut :size="16" /><span>退出</span></button>
        </div>
      </footer>
    </aside>
    <div class="workspace" :inert="mobileNav">
      <header class="topbar">
        <button class="icon-link desktop-only" :aria-label="collapsed ? '展开导航' : '收起导航'" @click="collapsed = !collapsed">
          <PanelLeftOpen v-if="collapsed" /><PanelLeftClose v-else />
        </button>
        <button ref="navToggle" class="icon-link mobile-only" aria-label="打开导航" aria-controls="business-nav" :aria-expanded="mobileNav" @click="mobileNav = true"><Menu /></button>
        <div class="crumbs">
          <template v-if="section.group !== '日常办公'"><span>{{ section.group }}</span><ChevronRight :size="15" /></template>
          <strong>{{ section.name }}</strong>
        </div>
        <span v-if="access.root && currentSchool && page!=='console'" class="admin-school" :title="currentSchool">{{ currentSchool }}</span>
        <button v-if="access.root" id="admin-desk" class="text-link" @click="navigate(page==='home'?'console':'home')">
          <LayoutDashboard :size="15"/>{{ page==='home'?'管理首页':'日常工作台' }}
        </button>
        <button id="desk-search" class="desk-search" aria-label="跨业务搜索" aria-keyshortcuts="/ Control+k Meta+k" title="跨业务搜索（/ 或 Ctrl / ⌘ + K）" aria-haspopup="dialog" :aria-expanded="searchOpen && !appsOnly" @click="search()">
          <Search :size="16" /><span>跨业务搜索</span><kbd>{{ shortcutHint }}</kbd>
        </button>
        <button v-if="!simple || connection === 'offline'" class="status" :class="connection" title="重新检查校园服务" :disabled="connection === 'loading'" @click="refresh(); syncDesk()">
          <i></i>{{ statusText }}<RefreshCw :size="14" :class="{ spin: connection === 'loading' }" />
        </button>
        <ArchiveExportTasks v-if="archivePulse && mayReview(user)" :pulse="archivePulse" />
        <Notifications v-if="access.business" ref="notifications" :user="user" :pending="desk?.announcements"
          @open="openNotice" @inbox="openAnnouncement" @refresh="readDesk" @messages="wechat = 'messages'" />
        <button v-else id="wechat-inbox" class="help" aria-label="业务消息" @click="wechat = 'messages'">
          <Bell :size="18" /><span>业务消息</span>
        </button>
        <button class="help" aria-label="使用说明" @click="help = true"><BadgeHelp :size="18" /><span>使用说明</span></button>
      </header>
      <main>
        <p v-if="demoService" class="offline-notice">演示环境 · 仅供体验，请勿上传真实合同、票据或个人资料。</p>
        <section v-if="page !== 'console' && page !== 'billing' && page !== 'service' && page !== 'home' && page !== 'food' && page !== 'meals' && page !== 'agents' && page !== 'purchases' && page !== 'models'" class="hero">
          <h1>{{ section.name }}</h1>
          <p>{{ section.description }}</p>
        </section>
        <div v-if="page === 'mine'" class="applications">
          <button id="mine-claims" :aria-pressed="application === 'claims'" @click="switchApplications('claims')">报账申请</button>
          <button v-if="hasFood && (modules.budgets || desk?.travels?.length)" id="mine-travels" :aria-pressed="application === 'travels'" @click="switchApplications('travels')">差旅申请</button>
          <button v-if="hasFood && (modules.purchases || desk?.purchases?.length)" id="mine-purchases" :aria-pressed="application === 'purchases'" @click="switchApplications('purchases')">采购申请</button>
          <button id="mine-repairs" :aria-pressed="application === 'repairs'" @click="switchApplications('repairs')">报修申请</button>
          <button id="mine-leaves" :aria-pressed="application === 'leaves'" @click="switchApplications('leaves')">请假申请</button>
          <button id="mine-venues" :aria-pressed="application === 'venues'" @click="switchApplications('venues')">场馆预约</button>
          <button v-if="hasFood && (modules.food || desk?.food?.length)" id="mine-food" :aria-pressed="application === 'food'" @click="switchApplications('food')">食安事项</button>
        </div>
        <PolicyReminders v-if="access.root && (page === 'console' || page === 'home' || page === 'todo')" ref="reminders" @open="navigate('policies')" />
        <AdminOverview v-if="access.root && page==='console'" :count="count" @school="currentSchool=$event" @open="openAdmin" @refresh="readDesk" />
        <SchoolBilling v-else-if="access.root && page==='billing'" ref="billing" :initial-tab="billingTab" @changed="readDesk" />
        <CreditOrders v-else-if="mayApproveCredit && page==='creditApprovals'" ref="creditApprovals" approver/>
        <WorkbenchView v-else-if="page === 'home' || page === 'todo' || page === 'progress'" :key="page" ref="deskView" :mode="page"
          :initial-priority="initialPriority" @all-todo="showAllTodo"
          :data="desk" :user="user" :services="shortcuts" :result="quickResult" :reviewing="!!quickClaim" @dismiss="quickResult=undefined" :loading="loading" :failure="failure" :points="simple ? undefined : desk?.agentWallet?.balance"
          @open="openTask" @edit-services="editingServices = true" @service="service" @day="openCalendar" @leave="openLeave" @refresh="readDesk"
          @resume="id => access.teacher && id === desk?.latestDraft?.id && beginDraft({ id })" />
        <SchoolOnboarding v-else-if="page==='onboarding' && access.root" v-model:unit-id="setupUnit" @open="openSetup" @published="syncModules" />
        <SchoolMaintenance v-else-if="page==='maintenance' && access.root" ref="maintenance" />
        <SchoolService v-else-if="page==='service' && access.root" ref="support" @billing="openAdmin('billing',undefined,'license')" />
        <ModelCenter v-else-if="page==='models' && access.root" ref="models" />
        <SchoolSettings v-else-if="page==='modules' && access.root" ref="settings" @saved="modules=$event" @handover="navigate('meals')" />
        <AgentCenter v-else-if="page === 'agents'" ref="agents" :user="user" @service="service" @changed="readDesk" />
        <TravelsView v-else-if="page === 'travels' || (page === 'mine' && application === 'travels')" :key="page" ref="travels"
          :mine="page === 'mine'" :focus-id="page === 'travels' ? focusTravel : undefined"
          @opened="focusTravel = undefined" @changed="readDesk" @claim="id => openRecord({kind:'approval',id})" />
        <PurchasesView v-else-if="page === 'purchases' || (page === 'mine' && application === 'purchases')" :key="page" ref="purchases"
          :user="user" :mine="page === 'mine'" :focus-id="page === 'purchases' ? focusPurchase : undefined"
          @opened="focusPurchase = undefined" @changed="readDesk" @claim="id => openRecord({kind:'approval',id})" />
        <DeskCalendar v-else-if="page === 'calendar'" :key="calendarKey" ref="calendar" :initial-date="calendarTarget.date"
          :focus-id="calendarTarget.focusId" :create-on-mount="calendarTarget.create" @changed="readDesk" @leave="openLeave" />
        <FoodView v-else-if="page === 'mine' && application === 'food'" ref="food" :modules="modules" mine @changed="readDesk" />
        <MealsView v-else-if="page === 'meals' || page === 'food'" :key="mealKey" ref="meals" :modules="modules"
          :root="access.root" :focus-id="focusMeal" :case-id="focusFood" :gap="focusGap"
          @opened="focusMeal = focusFood = undefined" @changed="readDesk" @food="id => openRecord({ kind:'food', id })" />
        <AnnouncementsView v-else-if="page === 'announcements'" ref="announcements" :admin="access.admin"
          :focus-id="focusAnnouncement" @opened="focusAnnouncement = undefined" @changed="readDesk" />
        <MeetingsView v-else-if="page === 'meetings'" ref="meetings" :admin="access.admin"
          @task="openRecord({ kind:'followup', id:$event })"
          @booking="openBooking" :focus-id="focusMeeting" @opened="focusMeeting = undefined" @changed="readDesk" />
        <MeetingTasksView v-else-if="page === 'meetingTasks'" ref="meetingTasks" :admin="access.admin"
          @meeting="id => id ? openRecord({kind:'meeting',id}) : navigate('meetings')"
          :focus-id="focusTask" @opened="focusTask = undefined" @changed="readDesk" />
        <VenuesView v-else-if="page === 'venues' || (page === 'mine' && application === 'venues')" ref="venues"
          :key="page" :admin="access.admin" :focus-id="page === 'venues' ? focusBooking : undefined"
          @opened="focusBooking = undefined" @changed="readDesk" />
        <LeaveAttendance v-else-if="page === 'attendance'" :user="user" />
        <LeavesView v-else-if="page === 'leaves' || (page === 'mine' && application === 'leaves')" ref="leaves"
          :key="page" :user="user" :mine="page === 'mine'" :focus-id="page === 'leaves' ? focusLeave : undefined"
          @opened="focusLeave = undefined" @changed="readDesk" @day="openCalendar" @attendance="navigate('attendance')" />
        <RepairsView v-else-if="page === 'repairs' || (page === 'mine' && application === 'repairs')" ref="repairs"
          :key="page" :user="user" :mine="page === 'mine'" :focus-id="page === 'repairs' ? focusRepair : undefined"
          @opened="focusRepair = undefined" @changed="readDesk" @claim="openNotice" @draft="beginDraft({ repairId: $event })" />
        <Claims v-else-if="page === 'pending' || page === 'processed' || page === 'mine' || page === 'archive'"
          ref="claims" :key="page" :scope="page" :user="user" :notice-claim="noticeClaim"
          @opened="noticeClaim = undefined" @decided="notifications?.count(); readDesk()" @resume="beginDraft({ previousId: $event })" />
        <PoliciesView v-else-if="page === 'policies'" ref="policies" />
        <PaymentPolicyView v-else-if="page === 'paymentPolicy' && access.root && modules.budgets" ref="paymentPolicy" />
        <BudgetsView v-else-if="page === 'budgets' && mayReview(user)" ref="budgets" />
        <PaymentsView v-else-if="page === 'payments' && mayPay(user)" ref="payments" :user="user"
          :focus-id="focusPayment" @opened="focusPayment = undefined"
          @claim="id => openRecord({kind:'approval',id})" />
        <DirectoryView v-else-if="page === 'users' || page === 'units'" :key="page + userFilter" :page="page" :user="user" :initial-role="userFilter"
          @configure="importStaff = $event; navigate('approvals')" />
        <RolesView v-else-if="page === 'roles'" :user="user" @manage="navigate('users', undefined, $event)" @configure="navigate('approvals')" />
        <ApprovalCenter v-else-if="page === 'approvals' && access.root" ref="approvals" :start-import="importStaff" :start-unit="routeUnit" :school-standard="schoolService" />
        <ExpenseForm v-else-if="page === 'expense'" :draft="draft" :allow-drafts="access.business" :teacher="access.teacher"
          :offline="connection === 'offline'" :rules-ready="rulesReady" @save="save" @reset="draft = null"
          @offline="connection = 'offline'" @online="connection = 'online'" @retry="refresh" @continue="beginDraft" />
        <template v-else-if="page === 'drafts'">
        <ClaimDrafts v-if="access.teacher" ref="cloud" :initial="startDraft" :user="user" @submitted="submitted" />
        <section v-if="!access.teacher || drafts.length" class="panel">
          <div class="panel-title"><h2>{{ access.teacher?'旧版草稿':'本地预检草稿' }} <small>{{ drafts.length }} 条</small></h2>
            <ElButton v-if="!access.teacher" type="primary" @click="navigate('expense')">新建预检</ElButton>
          </div>
          <div v-if="drafts.length === 0" class="empty">
            <FolderOpen :size="46" :stroke-width="1.4" />
            <h3>暂无本地草稿</h3>
            <p>填写报账信息后可保存草稿，方便下次继续预检。</p>
          </div>
          <div v-for="item in drafts" :key="item.id" class="list-row">
            <div><h3>{{ categories[item.category] }}报账　¥ {{ formatAmount(item.amountCents) }}</h3>
              <p>保存于 {{ new Date(item.updatedAt).toLocaleString('zh-CN', { hour12: false }) }}</p></div>
            <div class="row-actions">
              <ElButton @click="navigate('expense', item)">继续编辑</ElButton>
              <ElButton v-if="access.teacher" @click="cloud?.create({ category: item.category, amountCents: item.amountCents })">转入报账单</ElButton>
              <button class="icon-link" title="删除草稿" aria-label="删除草稿" @click="remove(item)"><Trash2 /></button>
            </div>
          </div>
        </section>
        </template>
        <RiskCenter v-else-if="page === 'risk' && center" ref="risk" :user="user" :offline="connection === 'offline'"
          @open="openNotice" @offline="connection = 'offline'" @online="connection = 'online'" @retry="refresh" />
        <ReceiptPreview v-else-if="page === 'risk'" :offline="connection === 'offline'"
          @offline="connection = 'offline'" @online="connection = 'online'" @retry="refresh" />
      </main>
    </div>
    <Claims v-if="quickClaim" scope="pending" :user="user" :quick="quickClaim" @closed="quickClaim = undefined"
      @decided="reviewed" @stale="readDesk" />
    <DeskServiceEditor v-if="editingServices" :apps="availableApps" :selected="shortcuts" :user="user"
      :save="saveServices" @close="editingServices = false" />
    <ElDrawer v-model="searchOpen" :title="appsOnly ? '全部应用' : '跨业务搜索'" :size="appsOnly ? 'min(560px, 100%)' : 'min(700px, 100%)'"
      :modal-class="appsOnly ? '' : 'finder-layer'" destroy-on-close @opened="finder?.focus()">
      <DeskFinder v-if="searchOpen" ref="finder" :apps-only="appsOnly" :apps="availableApps" :favorites="shortcuts"
        :data="desk" :user="user" :modules="modules" :loading="loading" :failure="failure"
        @service="service" @open="openDeskRow" @refresh="readDesk" />
      <template v-if="!appsOnly" #footer>
        <span><kbd>↑ ↓</kbd>选择</span><span><kbd>Enter</kbd>打开</span><span><kbd>Esc</kbd>关闭</span>
      </template>
    </ElDrawer>
    <WechatDrawer v-if="wechat" :initial="wechat" :root="access.root" @closed="wechat = undefined"
      @open="openRecord" @unbound="emit('unbound')" />
    <ElDrawer v-model="help" title="使用说明" size="min(420px, 100%)">
      <div class="manual">
        <h3>待办和日程如何同步？</h3>
        <p>在「我的日程」中添加安排，勾选「加入待办」后可在两端待办中心查看。完成后会从待办移除，日历仍保留记录。个人日程仅本人可见，不占用场馆。</p>
        <p v-if="access.business">待办中心同步显示报账审批、退回补件、待签到会议和待回执通知。铃铛合计报账未读和行政新提醒。</p>
        <h3>怎样接收微信提醒？</h3>
        <p>在微信小程序「我的」中绑定校园账号，再订阅待办或进度提醒。点左侧「微信与消息」可查看授权、关闭推送或解除绑定。未订阅也能查阅业务消息。</p>
        <template v-if="access.admin || access.business">
          <h3>怎样办理场馆预约？</h3>
          <p v-if="access.admin">在「场馆管理」维护地点、容量和每周开放时段。审批通过后即占用，会议可直接占用场馆或关联已批准的预约。取消已关联的预约时，请填写会议替代地点。</p>
          <p v-else>从「场馆预约」选择场馆和日期，查看空闲时段，填写人数与用途后提交。待审批不锁定场馆，收到退回后可修改重提。</p>
          <h3>如何办理会议签到？</h3>
          <p v-if="access.admin">在「会议管理」创建会议，核对参会人和签到时段。签到期间打开会议详情，点击「出示签到码」。可随时导出出勤表。</p>
          <p v-else>请在签到时段进入微信小程序，打开「会议签到」，扫描现场二维码。签到后可以在会议详情查看签到时间。</p>
          <h3>如何办理行政通知？</h3>
          <p v-if="access.admin">在「行政通知」发起通知，核对去重后的收件名单再发布。打开本人发布的通知，可查看阅读和回执时间、催办未回执人员或导出 Excel。</p>
          <p v-else>打开通知后会记录已读，点击「确认收到」才会回执并移出待办。收到催办时铃铛会再次提示，首次阅读时间保持不变。</p>
        </template>
        <template v-if="hasFood">
          <h3>采购怎样转报账？</h3>
          <p>出差前在「差旅与借款」选择经费项目并申请借款。返程后从同一张申请提交报销，按提示核对实际行程和票据。已借款的差旅请勿另建普通报账。归还余款时，转账后上传回单，等待出纳确认。</p>
          <p>在「采购与对账」选择年度项目并提交申请。事前审批和合同审核通过后逐批登记到货，食材由所选食堂的负责人验收。选择已验收批次，按合计金额登记发票。财务核对通过后，在发票下点击「转报账」补齐材料。退回时从原发票补件重提，归档后可查核销结果。</p>
          <h3>在哪里查看陪餐安排？</h3>
          <p>打开「校园食安 → 我的陪餐」查看本人班次，陪餐当天可从待办直接填报。若发现异常，选择「发现问题」并说明情况，提交后可跟进食安工单。食品安全员可发布轮值、补排和换班。校级督办可查看所辖食堂的岗位缺口、催交记录并导出月度台账。</p>
          <h3>如何反馈食堂问题？</h3>
          <p>在「校园食安」选择「问题反馈」，写明食堂、位置和情况。可在「问题跟踪」查看进度和办结回复。食品安全员负责自查和派单，负责人上传整改佐证后交食安总监复核。</p>
        </template>
        <template v-if="access.root">
          <h3>如何配置食安岗位和陪餐？</h3>
          <p>在「食安岗位与排班」按食堂授权，可限期指定代理或正式换人。陪餐单独排班，不改变职工的食安岗位。</p>
        </template>
        <template v-if="access.leaves">
          <h3>请假和销假怎样办理？</h3>
          <p>选择假别和起止时间，核对工时、年度余额及证明要求。全部审批通过后，假期同步到申请人的日程。返岗后从原单销假，负责人确认后释放提前返岗的时段和额度。「考勤统计」可核对年度使用情况。</p>
        </template>
        <template v-if="access.repairs">
          <h3>报修工单怎样办理？</h3>
          <p>教师上传故障照片和说明，行政派单，维修人员接单检查。收费维修须在使用部门负责人批准报价后施工，增项或调价须重新报批。完工后由报修人验收。</p>
          <p v-if="access.teacher">收费维修验收后生成报账草稿，从报修详情补交发票等材料。正式提交报账时才占用预算。</p>
        </template>
        <template v-if="!access.technician">
        <h3>怎样预检材料？</h3>
        <p>选择报账类型，输入不超过两位小数的人民币金额，点击「材料预检」。系统只发送类型和金额给校园服务。</p>
        <h3>如何办理报账？</h3>
        <p>经办教师在「报账草稿」或小程序提交，系统按部门、类别和金额匹配流程。审批人在「待我审批」查阅原件，可加签同岗位人员。每个环节须全员同意，终审完成后自动归档。退回时请填写原因，重提时说明补正内容。</p>
        <p v-if="access.teacher">在「全部应用」打开「经费报账」可用一句话填单。从「发票扫描」上传单张发票，核对自动填写的金额、标题和事由。待云草稿保存成功后再换设备。</p>
        <p v-if="access.teacher">启用预算后，在「报账预检」可以试算项目余额。正式提交时占用额度，退回释放，终审通过转为实际支出。</p>
        </template>
        <template v-if="access.business">
        <h3>如何查看站内通知？</h3>
        <p>点击顶部铃铛查看行政通知、审批提醒及报账进度。「报账全部已读」仅处理报账消息。打开报账消息会重新核对权限，仍需您审批时可以直接办理。</p>
        <h3>签收单可以自动识别吗？</h3>
        <p>财务人员可在报账详情的「智能财务复核」中查看识别结果，逐项对照原件。预警按提交时的单价或行合计口径计算，低于预警阈值也需人工确认。试算只使用示例金额。</p>
        <template v-if="mayReview(user)">
          <h3>如何分配和核对经费？</h3>
          <p>打开「预算管理」，选择年度，填写全校、部门和项目额度以及预警线。确认各部门已分配所需项目后发布。点击「查流水」可按报账单号追溯占用、扣减和释放。</p>
          <h3>如何纠错？</h3>
          <p>在「AI 风控中心」筛选并打开风险记录，选择确认、纠正或排除并提交依据。反馈不代替审批，提交后可撤回并保留历史。</p>
          <h3>如何复核合同？</h3>
          <p>在待审单据的「合同风险复核」中，点击原文摘录对照合同页面，逐项记录结论。完成全部合同复核后再单独审批。材料不清楚时可说明原因并退回。</p>
        </template>
        <template v-if="mayPay(user) && modules.budgets">
          <h3>归档后怎样付款？</h3>
          <p>在「付款与入账」查看「我的出纳待办」。简易模式下符合条件的归档单自动派单，免付款二次审批。其余待付款单由财务按部门组批、指定出纳，交校领导审批。出纳在银行付款后逐笔登记并上传回单，其他财务核对后生成凭证。付款和冲正都保留历史，不会再次扣减报账预算。</p>
        </template>
        <h3>草稿保存在何处？</h3>
        <p v-if="access.teacher">「保存云草稿」会将表单和附件同步到本人账号，其他设备刷新草稿箱后即可续填。同一份草稿请勿两端同时编辑。</p>
        <p>「保存本地草稿」只保存预检类型和金额。请勿在共用设备上留存真实信息。</p>
        </template>
        <template v-if="access.root">
          <h3>如何开通学校积分与办理追加？</h3>
          <p>从「AI 用量与账单 → 授权与充值」导入签发文件。追加需校领导审批、签发方确认收款，再导入对应文件。试算只供参考。学校额度和个人限额分别检查，学校的模型服务由中合众统一提供。</p>
          <h3>如何批量新增教职工并指定审批人？</h3>
          <p>在「审批配置中心」下载 Excel 模板，按部门编码填写人员信息，预检通过后确认导入。先配齐默认审批人，再按部门、类别和金额设置审批层级与会签人。临时代理用于短期代办，在途交接用于更换已提交单据的负责人。</p>
          <h3>如何恢复风控规则？</h3>
          <p>在「AI 风控中心」选择历史版本，核对并载入参数，填写变更原因后发布。新版本适用于新提交与退回重提的单据。</p>
        </template>
        <h3>服务离线怎么办？</h3>
        <p>请检查网络，点击顶部服务状态重新连接，再刷新业务列表。</p>
      </div>
    </ElDrawer>
  </div>
</template>
