import {test} from 'node:test'
import assert from 'node:assert/strict'
import {teacherAccount} from '../apps/miniapp/scripts/compiled-client.mjs'

test('mobile release fixture sends only username and password even with role and department columns',()=>{
  const credentials=teacherAccount('\uFEFFstaff\ttest\r\nteacher\tfixture-only\t教师\t实验中心')
  assert.deepEqual(credentials,['teacher','fixture-only'])
  assert.throws(()=>teacherAccount('teacher\t\t教师'))
})
