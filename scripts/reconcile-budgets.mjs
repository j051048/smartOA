// Read-only business checks; run during a quiet period. Never print staff/claim details.
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {resolve} from 'node:path'
import pilot from './pilot-client.cjs'

function match(balance,entries) {
  const sum=key=>entries.reduce((total,item)=>total+item[key],0)
  const {heldCents,spentCents,availableCents,limitCents}=balance
  assert.equal(heldCents,sum('heldCents'),'ledger holds')
  assert.equal(spentCents,sum('spentCents'),'ledger spending')
  assert.equal(availableCents,limitCents-heldCents-spentCents,'available budget')
  assert.ok([heldCents,spentCents,availableCents,limitCents].every(x=>Number.isSafeInteger(x)&&x>=0))
}

export async function reconcileBudgets(call) {
  const read=path=>call('finance',path)
  const {years}=await read('budgets')
  const spent=new Map(),seen=new Set()
  let projects=0
  for(const year of years) {
    const plan=await read('budgets?year='+year)
    const projectMap=new Map(),phases=new Map(),reservations=new Map()
    for(const unit of plan.units)for(const p of unit.projects){
      assert.ok(!projectMap.has(p.code),'duplicate project code')
      projectMap.set(p.code,{unitId:unit.unitId,heldCents:0,spentCents:0})
      projects++
    }
    let total,processed=0
    for(let page=1;page===1||processed<total;page++) {
      const data=await read('budgets/ledger?year='+year+'&size=50&page='+page)
      total??=data.total
      assert.equal(data.total,total,'ledger changed during check, repeat while idle')
      assert.equal(data.rows.length,Math.min(50,total-processed),'ledger page size')
      for(const row of data.rows) {
        processed++
        assert.ok(!seen.has(row.id),'ledger ID repeated')
        seen.add(row.id)
        const p=projectMap.get(row.projectCode)
        assert.equal(row.year,year)
        assert.equal(p?.unitId,row.unitId,'wrong department/project')
        const n=row.amountCents
        assert.ok(Number.isSafeInteger(n)&&n>0)
        assert.ok(Number.isSafeInteger(row.availableAfterCents)&&row.availableAfterCents>=0)
        assert.ok(['hold','release','spend'].includes(row.kind))
        p.heldCents+=row.kind==='hold'?n:-n
        // Applications transfer funds to claim revisions and can regain them on a return.
        if(/^(CG|CL)-/.test(row.claimNo)) {
          assert.notEqual(row.kind,'spend','application reservation cannot debit directly')
          const fund=reservations.get(row.claimNo)??{projectCode:row.projectCode,held:0}
          assert.equal(fund.projectCode,row.projectCode,'application project changed')
          fund.held+=row.kind==='hold'?n:-n
          reservations.set(row.claimNo,fund)
          continue
        }
        const key=row.claimNo+'/'+row.revision
        const v=phases.get(key)??{projectCode:row.projectCode,amount:n,hold:false,settled:false}
        assert.equal(v.projectCode,row.projectCode)
        assert.equal(v.amount,n)
        const phase=row.kind==='hold'?'hold':'settled'
        assert.ok(!v[phase],'duplicate budget phase for same revision')
        v[phase]=true
        phases.set(key,v)
        if(row.kind==='spend') {
          p.spentCents+=n
          assert.ok(!spent.has(row.claimNo),'multiple debits for the same claim')
          spent.set(row.claimNo,[row.revision,year,row.projectCode,n])
        }
      }
    }
    for(const v of phases.values())assert.ok(v.hold,'missing reservation')
    for(const fund of reservations.values())assert.ok(fund.held>=0,'application released more than held')
    for(const u of plan.units) {
      for(const p of u.projects)match(p.balance,[projectMap.get(p.code)])
      match(u.balance,u.projects.map(p=>p.balance))
    }
    match(plan.balance,plan.units.map(u=>u.balance))
    const last=await read('budgets?year='+year)
    assert.equal(last.version,plan.version,'budget changed during check')
    assert.deepEqual(last.balance,plan.balance,'balance changed during check')
  }
  let archived=0
  for(const row of await read('claims?scope=archive')) {
    if(!row.budget)continue // historical claims before a plan was required
    assert.ok(row.archiveNo && row.state==='archived' && row.budget.state==='spent')
    assert.deepEqual(spent.get(row.claimNo),[row.revision,row.budget.year,row.budget.projectCode,row.amountCents],
      'archive debit missing or incorrect')
    spent.delete(row.claimNo)
    archived++
  }
  assert.equal(spent.size,0,'debit without archive')
  console.log('PASS journal, project, unit, year and archive reconciliation',
    {years:years.length,projects,entries:seen.size,archived})
}

if(resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  process.chdir(fileURLToPath(new URL('..',import.meta.url)))
  try {
    assert.equal((await pilot.request(null,'status')).mode,'local')
    await reconcileBudgets(pilot.request)
  } catch(e) {
    console.error('FAIL budget reconciliation',e.message,e.stack?.split('\n').find(l=>l.includes('reconcile-budgets.mjs')))
    process.exitCode=1
  } finally { await pilot.signOut() }
}
