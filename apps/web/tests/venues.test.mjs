import test from 'node:test'
import assert from 'node:assert/strict'
import { validateVenue, validSlot, fromFree, canLink, validateLink, toSlot, hoursLabel } from '../src/venues.ts'
import { queues, deskSearch, preview } from '../src/desk.ts'

const am={days:[1,2,3,4,5],start:'08:00',end:'12:00'}
const pm={days:[1,2],start:'12:00',end:'24:00'}
const venue={id:11,name:'场馆',location:'综合楼',enabled:true,capacity:30,hours:[am,pm]}
const now='2027-12-22T08:00'
const slot={venueId:11,start:'2027-12-30T11:00',end:'2027-12-30T12:00',people:30}
const booking={...slot,id:5,venueName:'场馆',location:'综合楼',unitName:'行政处',applicant:'陈老师',purpose:'专题讲座',
  no:'CG-123',state:'approved',mine:true,meetingId:null,direct:false,updatedAt:'2027-12-01T11:30:00Z',createdAt:'2027-12-01T11:30:00Z'}

test('weekly hours allow adjacent intervals, repeated starts on different days and midnight as end only',()=>{
  assert.equal(validateVenue(venue),'')
  assert.equal(hoursLabel(am),'周一至周五 08:00–12:00')
  assert.equal(validateVenue({...venue,hours:[am,{...am,days:[6]}]}),'')
  for(const item of [{days:[]},{start:'11:59'},{end:'24:01'},{start:'24:00'},{start:'12:60'}])
    assert.ok(validateVenue({...venue,hours:[am,{...pm,...item}]}))
  for(const capacity of [0,0.5,10001])assert.ok(validateVenue({...venue,capacity}))
})
test('availability midnight carries into next day, leap day and year',()=>{
  for(const [from,to] of [['2028-02-28','2028-02-29'],['2027-12-31','2028-01-01']])
    assert.deepEqual(fromFree(from,pm),{start:from+'T12:00',end:to+'T00:00'})
})
test('booking validates server minute, capacity, enabled status, days and seven-day limit',()=>{
  assert.equal(validSlot(slot,venue,now),'')
  assert.deepEqual(toSlot(booking),slot)
  assert.equal(validSlot({...slot,end:'2028-01-06T11:00'},venue,now),'')
  for(const edit of [{people:31},{people:0},{people:1.1},{venueId:1},{start:'2027-12-22T07:59'},
    {end:'2028-01-06T11:01'},{end:slot.start},{end:'2027-12-33T15:00'}])
    assert.ok(validSlot({...slot,...edit},venue,now))
  assert.ok(validSlot(slot,{...venue,enabled:false},now))
})
test('link requires available approved booking with matching duration and attendee count',()=>{
  assert.equal(validateLink(booking,now,slot,30),'')
  for(const edit of [{meetingId:6},{direct:true},{state:'returned'},{state:'cancelled'}])
    assert.equal(canLink({...booking,...edit},now),false)
  assert.ok(validateLink(booking,slot.end,slot,1))
  assert.ok(validateLink(booking,now,slot,31))
  assert.ok(validateLink(booking,now,{...slot,end:'2027-12-30T12:01'},1))
})
test('workbench distinguishes administrative approvals, own returned bookings and completed history',()=>{
  const data={tasks:[],mine:[],pending:[],bookings:[{...booking,state:'returned',todo:true},{...booking,id:6,todo:true,mine:false,state:'pending'},{...booking,id:7,state:'completed'}]}
  const lists=queues(data)
  assert.deepEqual(lists.todo.map(r=>r.key),['booking-5','booking-6'])
  assert.deepEqual(lists.mine.map(r=>r.id),[5,7])
  assert.equal(deskSearch(data,'专题讲座').length,3)
  assert.equal(deskSearch(data,'已退回').length,1)
  assert.ok(preview([...Array(6).fill({kind:'application'}),...lists.mine]).some(r=>r.key==='booking-5'))
})
