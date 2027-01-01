// Called by material-preview-check.mjs --desk-query against its loopback-only synthetic pilot.
import assert from 'node:assert/strict'

export async function verifyDeskQueries(raw,accounts) {
  const bytes=obj=>Buffer.byteLength(JSON.stringify(obj))
  let fullBytes=0,homeBytes=0,claims=0
  const volume={}
  for(const role of accounts){
    const full=await raw(role,'workbench')
    const small=await raw(role,'workbench?view=home')
    for(const [domain,rows] of Object.entries(small))if(Array.isArray(rows))
      volume[domain]=(volume[domain]??0)+bytes(rows)
    const {pending,mine}=full
    const totals=small.claimTotals
    const corrections=mine.filter(c=>c.canResubmit).length
    const inReview=mine.filter(c=>c.state==='in_review').length
    assert.equal(totals?.pending??0,pending.length)
    assert.equal(totals?.progress??0,inReview)
    assert.equal(totals?.returns??0,corrections)
    assert.equal(totals?.amountCents??0,pending.reduce((s,c)=>s+c.amountCents,0))
    assert.equal(totals?.units??0,new Set(pending.filter(c=>c.stage>=3).map(c=>c.unitName)).size)
    assert.equal((totals?.missingTodo??0)+small.pending.length+small.mine.filter(c=>c.canResubmit).length,
      pending.length+corrections)
    assert.equal((totals?.missingProgress??0)+small.mine.filter(c=>c.state==='in_review').length,inReview)
    for(const stage of [1,2,3,4]){
      const rows=pending.filter(c=>c.stage===stage).sort((a,b)=>a.createdAt.localeCompare(b.createdAt))
      assert.equal(totals?.stages[stage-1]??0,rows.length)
      for(const first of rows.slice(0,4))assert.ok(small.pending.some(r=>r.id===first.id))
    }
    assert.ok(small.pending.length<=17&&small.mine.length<=8)
    for(const kind of ['pending','mine']){
      for(const row of small[kind])assert.deepEqual(row,full[kind].find(r=>r.id===row.id))
    }
    for(const kind of ['repairs','leaves','bookings','food','travels','purchases']){
      assert.deepEqual(small[kind].filter(r=>r.todo).map(r=>r.id),full[kind].filter(r=>r.todo).map(r=>r.id))
      const latest=full[kind].filter(r=>r.mine).sort((a,b)=>b.createdAt.localeCompare(a.createdAt)).slice(0,4)
      for(const record of latest)assert.ok(small[kind].some(r=>r.id===record.id))
    }
    const {groups}=await raw(role,'workbench?view=search')
    if(role==='vendor')assert.deepEqual(Object.keys(groups).sort(),['repair','task'])
    if(role==='root'||role==='admin'||role==='vendor'){
      assert.ok(!('claim' in groups || 'pending' in groups || 'mine' in groups))
    }else{
      assert.deepEqual(groups.pending,pending)
      assert.deepEqual(groups.mine,mine)
      for(const row of groups.claim)assert.ok(!['description','records','attachments','budget'].some(key=>key in row))
      if(mine.length){
        const result=(await raw(role,'workbench?view=search&types=claim&q='+encodeURIComponent(mine[0].claimNo))).groups
        assert.ok(result.mine.some(r=>r.id===mine[0].id))
        assert.ok(result.mine.every(r=>r.claimNo.includes(mine[0].claimNo)))
        assert.ok(!('repair' in result || 'travel' in result))
        const chinese=(await raw(role,'workbench?view=search&types=claim&q='+encodeURIComponent(mine[0].submitterName))).groups
        assert.ok(chinese.mine.some(r=>r.id===mine[0].id))
      }
    }
    fullBytes+=bytes(full)
    homeBytes+=bytes(small)
    claims+=pending.length+mine.length
  }
  const none=await raw('teacher','workbench?view=search&q='+encodeURIComponent('不存在的校园合成记录xyz492831'))
  assert.ok(Object.values(none.groups).every(rows=>!rows.length))
  await raw('teacher','workbench?view=search&types=claim,admin',null,400)
  await raw('teacher','workbench?view=hidden',null,400)
  await raw(null,'workbench?view=search',null,401)
  console.log('PASS desk snapshot, queue totals, scoped search, role isolation',JSON.stringify({
    roles:accounts.length,claims,fullBytes,homeBytes,volume}))
}
