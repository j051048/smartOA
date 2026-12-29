# 场馆预约与会议联动

沿用 /api/v1、Bearer。管理员 administrator、super_admin 维护、审批、查询全部预约。通知模块的校内业务账号均可申请及查看本人记录。维修员与外协无权限。起止时间和 now 为北京时间 YYYY-MM-DDTHH:mm，精确到分钟，左闭右开，可跨日。createdAt、updatedAt 为 UTC ISO。id 和 version 为正整数，requestId 同通知。

```ts
type VenueHours = {days:number[],start:string,end:string}
type VenueInput = {name:string,location:string,capacity:number,note:string,enabled:boolean,hours:VenueHours[]}
type Venue = VenueInput & {id:number,version:number}
type VenueCatalog = {now:string,venues:Venue[]}
type SlotInput = {venueId:number,start:string,end:string,people:number}
type SlotCheck = {available:boolean,reason:string,now:string,conflicts:{start:string,end:string}[],pending:number}
type Availability = {date:string,now:string,open:{start:string,end:string}[],busy:{start:string,end:string}[],free:{start:string,end:string}[]}
type BookingInput = SlotInput & {purpose:string}
type BookingAction = 'approve'|'return'|'resubmit'|'cancel'
type BookingState = 'pending'|'returned'|'approved'|'cancelled'|'expired'|'completed'
type BookingRow = SlotInput & {id:number,no:string,version:number,venueName:string,location:string,applicant:string,unitName:string,purpose:string,state:BookingState,mine:boolean,todo:boolean,actions:BookingAction[],meetingId:number|null,meetingNo:string|null,meetingTitle:string|null,direct:boolean,createdAt:string,updatedAt:string}
type BookingEvent = {version:number,action:'create'|BookingAction|'link'|'complete'|'expire',actor:string,note:string,createdAt:string}
type Booking = BookingRow & {events:BookingEvent[],now:string}
```

- GET /venues 返回 VenueCatalog，业务用户仅见启用项。POST /venues 传 VenueInput + requestId，POST /venues/{id} 传 VenueInput + version，返回 Venue。name 1–60、location 1–100、capacity 1–10000、note 0–500，所有字段必传。hours 为每周重复的 1–28 段，days 为周一至周日 1–7，时间 HH:mm，结束可用 24:00。同日时段可相邻不可重叠，跨午夜分段填写。已有未结束批准占用时不允许停用、改名、改地点或调整到无法容纳，待审批不锁场。
- GET /venues/{id}/availability?date=YYYY-MM-DD 返回 Availability，当天 open、busy、free 时段均为 HH:mm，结束可用 24:00。free 为扣除已批准占用及已过时间后可申请区间。POST /bookings/check 传 SlotInput 返回 SlotCheck。pending 是同场馆相交的待审批笔数，作提醒，不锁场。起止须有效、开始不早于当前分钟、连续开放且人数不超容量，时间长度至多 7 天。冲突只显示时段，同一人不能重复提交同一场馆重叠的待审批请求。
- GET /bookings 返回 BookingRow[]，GET /bookings/{id} 返回 Booking。POST /bookings 传 BookingInput + requestId。purpose 1–300，people 1–10000。编号 CG- 加 12 位大写十六进制数。POST /bookings/{id}/actions 传 {action,version,note}，note 0–300，return 必填。resubmit 额外平铺 BookingInput，可以换场馆。均返回 Booking。待审可审批通过或退回，申请人可撤销或修改退回单重提。管理员可取消待审、已批准记录。通过和提交均复核，冲突 409。未审批过开始分钟 expired，批准到结束 completed，取消立即释放。已关联会议仅管理员可取消，须在开始前在取消请求额外传 replacementPlace:string（1–120，改用线上或外部地点），同步改会议信息，保留关联历史。
- GET /workbench 增加 bookings:BookingRow[]，管理员只返回 todo=true 待办，业务用户返回本人记录，退回进入待办，全部进入我的申请。入口沿用现有工作台。
- [预约自动更新](maintenance.md)落库时写入 complete 或 expire 事件。系统事件只读，保留原预约、会议关联和审核历史。
- POST /meetings 兼容原请求，新增可选 venueId 或 bookingId（仅正整数，至多传一个），place 字段保留，选场馆时填场馆名，后端以场馆信息生成地点。venueId 直接占用整段会议 start 到 end 并生成 direct=true 的批准记录。bookingId 关联未开始、已批准、未关联的预约，会议起止必须落在预约内，名单人数不超过预约人数。两种方式均须未开始，均与普通审批共用冲突校验。GET /meetings/{id}/attendance 及 POST /meetings 返回 HostedDetail 新增 bookingId:number|null（取消后 null），其他会议响应保持不变。文字地点沿用校外、自定义方式，不占用场馆。
