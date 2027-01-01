// Loaded only inside the UUID-checked synthetic MySQL fixture.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'

const toMiB=(n,unit)=>Number(n)*({K:1/1024,M:1,G:1024})[unit]
export function gcSummary(log) {
  const retained=[],pauses=[]
  let full=0
  for(const line of log.split('\n')) {
    const hit=line.match(/Pause (.+?) .*?->([0-9.]+)([KMG])\([0-9.]+[KMG]\) ([0-9.]+)ms/)
    if(!hit)continue
    if(hit[1]==='Full')full++
    retained.push(toMiB(hit[2],hit[3]))
    pauses.push(+hit[4])
  }
  return {collections:pauses.length,full,afterMiB:retained.at(-1)??null,
    maxAfterMiB:retained.length?Math.max(...retained):null,maxPauseMs:pauses.length?Math.max(...pauses):null}
}
export function loadWindows(metrics) {
  if(!metrics.length)throw new Error('No sustained observations')
  const values=metrics.map(m=>m.p95ms).sort((a,b)=>a-b)
  return {batches:metrics.length,requests:metrics.reduce((sum,m)=>sum+m.samples,0),
    medianBatchP95ms:values[Math.floor(values.length/2)],worstBatchP95ms:values.at(-1),
    maxMs:Math.max(...metrics.map(m=>m.maxMs))}
}
export async function sustained({minutes,measure,read,report,health,log}) {
  const start=performance.now()
  const samples=[]
  const tick=()=>{
    const status=health()
    const item={second:Math.round((performance.now()-start)/1000),...status,...gcSummary(readFileSync(log,'utf8'))}
    console.log('Health sample',JSON.stringify(item))
    samples.push(item)
  }
  tick()
  const batches=[]
  let next=30000
  while(performance.now()-start<minutes*60000){
    const name='sustained'+batches.length
    await measure(name,100,50,read,false)
    batches.push(report.metrics[name])
    if(performance.now()-start>=next){tick();next+=30000}
    const left=minutes*60000-(performance.now()-start)
    if(left>0)await sleep(Math.min(left,1500))
  }
  tick()
  const first=samples[0],last=samples.at(-1)
  const summary=report.sustained={...loadWindows(batches),seconds:last.second,first:loadWindows(batches.slice(0,10)),
    last:loadWindows(batches.slice(-10)),deadlocks:last.Innodb_deadlocks-first.Innodb_deadlocks,
    aborted:last.Aborted_clients-first.Aborted_clients,samples}
  assert.equal(summary.deadlocks,0,'Deadlocks in dedicated load window')
  assert.equal(summary.aborted,0,'Aborted database clients in dedicated load window')
  assert.ok(last.Threads_connected<=first.Threads_connected+1,'Unexpected connection growth')
  assert.ok(last.collections>0,'GC log missing')
  console.log('PASS sustained mixed read batches, healthy MySQL connections',summary.requests)
}
