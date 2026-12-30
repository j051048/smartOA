// Run through material-preview-check.mjs --sentences in the isolated preview pilot.
import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

export async function verifySentences({api,raw,key}){
  const parser={}
  runInNewContext(readFileSync('apps/miniapp/dist/build/mp-weixin/sentence-fill.js','utf8'),{exports:parser})
  function accept(mode,message,options={}){
    const result=parser.smartFields({mode,current:{},...options},message)
    assert.ok(result.rows.length>0)
    return {...parser.selectedFields(result.rows.map(r=>({...r,selected:true})))}
  }
  const action=(user,route,item,action,fields={})=>raw(user,route+'/'+item.id+'/actions',
    {version:item.version,action,note:'隔离填单验证',...fields})
  const providerId=(await raw('vendor','auth/me')).id
  const repair=accept('repair','教学楼 A302，投影仪开机后无画面，已检查信号线')
  const ticket=await api.createRepair({...repair,requestId:key(),attachmentIds:[(await api.uploadAttachment('site.png')).id]})
  assert.equal(ticket.place,'教学楼 A302')
  await action('admin','repairs',ticket,'assign',{providerId})
  console.log('PASS compiled repair form, synthetic photo and administrator dispatch')
  let leave
  // This fixture persists between rehearsals. Skip the mornings already used by prior approvals
  // before calling the actual overlap check, including when more than 30 runs share the same month.
  const used=new Set((await api.listLeaves()).map(item=>item.start))
  for(let day=1;day<=used.size+30;day++){
    const date=new Date(Date.now()+8*3600000+day*86400000).toISOString().slice(0,10)
    const data=accept('leave',date+'上午九点到十一点请病假，去医院复查')
    assert.equal(data.kind,'病假')
    const {start,end}=data
    if(used.has(start))continue
    if((await api.checkLeave({start,end})).conflicts.length===0){leave=data;break}
  }
  assert.ok(leave,'No free fixture morning for the leave scenario')
  const request=await api.createLeave({...leave,requestId:key(),acknowledge:true})
  assert.equal((await action('head','leaves',request,'approve')).state,'approved')
  assert.ok((await api.checkLeave({start:leave.start,end:leave.end})).conflicts.length)
  console.log('PASS parsed leave, approval and overlap check')
  const venue=await raw('admin','venues',{name:'测试'+key().slice(0,7)+'报告厅',location:'试点楼一层',capacity:60,
    note:'',enabled:true,hours:[{days:[1,2,3,4,5,6,7],start:'08:00',end:'20:00'}],requestId:key()})
  const {venues}=await api.listVenues()
  const booking=accept('booking','明天 14:00-15:30，'+venue.name+'，教研分享，45人',{venues})
  assert.equal(booking.venueId,venue.id)
  const book=await api.createBooking({...booking,requestId:key()})
  assert.equal((await action('admin','bookings',book,'approve')).state,'approved')
  const {venueId,start,end,people}=booking
  assert.equal((await api.checkAvailability({venueId,start,end,people})).available,false)
  const userIds=[(await raw('teacher','auth/me')).id]
  const agenda=day=>accept('meeting',day+'下午两点到三点半，在'+venue.name+'召开教学例会',{venues,meetingMode:'text'})
  const publish=(day,expected)=>raw('admin','meetings',{...agenda(day),requestId:key(),unitIds:[],userIds,
    recipientIds:userIds,note:'隔离测试',place:venue.name},expected)
  await publish('明天',409)
  const meeting=await publish('后天',200)
  assert.ok(meeting.bookingId)
  assert.ok((await api.listMeetings()).some(m=>m.id===meeting.id))
  console.log('PASS venue approval, meeting conflict, alternate day publication and invitation')
}
