import test from 'node:test'
import assert from 'node:assert/strict'
import {gcSummary,loadWindows} from './scale-stability.mjs'

test('only GC pauses count, not concurrent phases or elapsed JVM time',()=>{
  const log=['[34ms] Using G1','[2023ms] GC(0) Pause Young (Normal) (G1 Evacuation Pause) 310M->58M(640M) 5.140ms',
    '[3000ms] GC(1) Concurrent Mark Cycle 500.320ms',
    '[5011ms] GC(2) Pause Full (G1 Compaction Pause) 32M->8192K(640M) 11.561ms'].join('\n')
  assert.deepEqual(gcSummary(log),{collections:2,full:1,afterMiB:8,maxAfterMiB:58,maxPauseMs:11.561})
  assert.equal(gcSummary('').afterMiB,null)
})
test('a slow batch remains visible even if median stays low',()=>{
  const windows=[28,804,30].map((p95ms,i)=>({p95ms,samples:100,maxMs:p95ms+i}))
  assert.deepEqual(loadWindows(windows),{batches:3,requests:300,medianBatchP95ms:30,worstBatchP95ms:804,maxMs:805})
  assert.throws(()=>loadWindows([]))
})
