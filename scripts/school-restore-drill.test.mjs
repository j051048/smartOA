import {test} from 'node:test'
import assert from 'node:assert/strict'
import {sameCounts} from './school-restore-drill.mjs'

test('单附件演练兼容旧镜像只在恢复时报告原件摘要，新镜像双向核对摘要',()=>{
  const legacy={uploads:1,bytes:217,attachments:1,archives:1}
  const current={...legacy,original:'a'.repeat(64)}
  assert.ok(sameCounts('schooltest',legacy,current))
  assert.ok(sameCounts('schooltest',current,{...current}))
  assert.ok(!sameCounts('schooltest',current,legacy))
  assert.ok(!sameCounts('schooltest',current,{...current,original:'b'.repeat(64)}))
  assert.ok(!sameCounts('schooltest',legacy,{...current,original:'invalid'}))
  assert.ok(!sameCounts('schooltest',legacy,{...current,bytes:218}))
  assert.ok(!sameCounts('schooltest',legacy,{...current,extra:1}))
  assert.ok(!sameCounts('schooltest',{...legacy,uploads:2},{...current,uploads:2}))
  assert.ok(!sameCounts('other',legacy,current))
  assert.ok(sameCounts('other',legacy,{...legacy}))
})
