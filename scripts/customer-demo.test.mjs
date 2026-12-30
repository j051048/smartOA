import test from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, cpSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkContents, kit } from './customer-demo.mjs'

test('客户演示目录只含已登记的合成文件，剧本与源文档一致', () => {
  checkContents()
  const names = readdirSync(kit)
  assert.equal(names.filter(name=>name.endsWith('.pdf')).length,7)
  assert.equal(names.filter(name=>name.endsWith('.xlsx')).length,1)
})

test('拒绝额外文件与修改过的凭据', t => {
  const folder = mkdtempSync(join(tmpdir(),'customer-demo-'))
  t.after(()=>rmSync(folder,{recursive:true,force:true}))
  cpSync(kit,folder,{recursive:true})
  checkContents(folder)
  appendFileSync(join(folder,readdirSync(folder).find(name=>name.endsWith('.pdf'))),'tampered')
  assert.throws(()=>checkContents(folder),/演示文件摘要不符/)
  writeFileSync(join(folder,'unexpected.txt'),'')
  assert.throws(()=>checkContents(folder),/演示目录仅允许发布清单内的文件/)
})
