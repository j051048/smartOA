import test from 'node:test'
import assert from 'node:assert/strict'
import { greeting, recentDraft, materialIssue } from '../../shared/teacher-entry.ts'

test('工作台按学校时区提示云草稿，只提供跳转所需信息', () => {
  const categories = { procurement:'采购' }
  const draft = { id:23, category:'procurement', title:'  ', updatedAt:'2027-03-15T16:20:00Z', returned:false }
  assert.deepEqual(recentDraft(draft,categories,'2027-03-16'), {
    id:23, label:'继续填写', title:'采购报账', stamp:'云草稿 · 今天 00:20',
  })
  assert.deepEqual(recentDraft({ ...draft, title:' 设备 ', returned:true },categories,'2027-03-17'), {
    id:23, label:'继续补件', title:'设备', stamp:'云草稿 · 2027/03/16 00:20',
  })
  assert.equal(greeting(Date.parse('2027-03-15T02:00:00Z')), '上午好')
  assert.equal(greeting(Date.parse('2027-03-15T09:00:00Z')), '下午好')
  for (const item of [null,undefined,{...draft,id:0},{...draft,id:1.1},{...draft,category:'constructor'},
    {...draft,updatedAt:'bad'},{...draft,title:undefined}]) assert.equal(recentDraft(item,categories),undefined)
})

test('先核对未分类和超量的材料，达到上限不再要求上传', () => {
  const rules = [{ code:'invoice',label:'发票',min:1,max:2 }, { code:'receipt',label:'签收单',min:0,max:8 }]
  const files = Array.from({length:8}, (_,i) => ({ id:i+1,code:'receipt' }))
  assert.equal(materialIssue(rules,[...files.slice(0,7),{ id:8 }]).kind,'classify')
  assert.equal(materialIssue(rules,files).kind,'reduce')
  assert.match(materialIssue(rules,files).hint,/8 份上限/)
  assert.equal(materialIssue(rules,files.slice(0,7)).code,'invoice')
  assert.equal(materialIssue(rules,[...files.slice(0,7),{ id:8,code:'invoice' }]),undefined)
})
