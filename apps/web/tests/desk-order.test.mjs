import test from 'node:test'
import assert from 'node:assert/strict'
import { todoOrderSync } from '../../shared/desk-sync.ts'
import { priorityQueues } from '../src/desk.ts'
import { priorityTasks } from '../../miniapp/src/workbench.ts'

test('同一账号的 Web 与小程序同步排序，修改常用服务互不影响，旧版保存失败后刷新',async()=>{
  let actor=42
  const db=new Map([['42/all',{keys:['scan','claim'],revision:9}]])
  const create=mini=>{
    const state={value:'smart'}
    const sync=todoOrderSync(async(path,body)=>{
      assert.equal(path,(mini?'/':'')+'workbench/preferences'+(body?'':'?view=todo_order'))
      const key=actor+'/todo_order'
      const current=db.get(key)??{revision:0,keys:[]}
      if(!body)return current
      assert.equal(body.view,'todo_order')
      assert.equal(body.keys.length,1)
      if(current.revision!==body.revision)throw {status:409}
      const saved={revision:body.revision+1,keys:body.keys}
      db.set(key,saved)
      return saved
    },mini,()=>actor,state)
    return {...sync,state}
  }
  const web=create(false),mini=create(true)
  await Promise.all([web.refresh(),mini.refresh()])
  assert.equal(await web.change(),'')
  assert.match(await mini.change(),/其他设备/)
  assert.equal(mini.state.value,'time')
  assert.equal(db.get('42/todo_order').revision,1)
  assert.equal(await mini.change(),'')
  await web.refresh()
  assert.equal(web.state.value,'smart')
  assert.equal(await web.change(),'')
  actor=55
  assert.ok(await web.change())
  await web.refresh()
  assert.equal(web.state.value,'smart')
  assert.deepEqual(db.get('42/all'),{keys:['scan','claim'],revision:9})
  assert.equal(db.has('55/todo_order'),false)
})

test('旧服务器、无效偏好、过期账号和读取延迟均不覆盖当前账号或盲写',async()=>{
  let actor=1,resolve
  const old=new Promise(done=>{resolve=done})
  const state={value:'smart'}
  const mock=todoOrderSync(async(path,body)=>{
    assert.equal(body,undefined)
    if(actor===1)return old
    if(actor===2)throw {status:403}
    return {revision:5,keys:['unsafe']}
  },false,()=>actor,state)
  const delayed=mock.refresh()
  actor=2
  await mock.refresh()
  resolve({revision:22,keys:['time']})
  await delayed
  assert.equal(state.value,'smart')
  assert.match(await mock.change(),/刷新/)
  actor=3
  await mock.refresh()
  assert.match(await mock.change(),/刷新/)
})

test('双端时间排序仅改变排列，保留智能优先标记、当日与补正提醒',()=>{
  const data={today:'2026-12-17',tasks:[{id:2,date:'2026-12-17',start:'08:00',end:'09:00',title:'值班',place:'',note:'',state:'open',inTodo:true}],
    pending:[],mine:[{id:1,title:'补件',state:'rejected',canResubmit:true,createdAt:'2026-12-17T01:00:00Z',
      claimNo:'B1',unitName:'测试',amountCents:10000,category:'service',submitterName:'老师'}]}
  for(const entries of [mode=>priorityQueues(data,mode).todo,mode=>priorityTasks(data,mode)]){
    assert.deepEqual(entries().map(r=>r.priority),['待补正','今日'])
    assert.deepEqual(entries('time').map(r=>r.priority),['今日','待补正'])
  }
})
