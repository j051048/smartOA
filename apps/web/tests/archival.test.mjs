import test from 'node:test'
import assert from 'node:assert/strict'
import { uppercaseAmount, evidencePdf } from '../src/archival.ts'

test('审批单金额按分处理，跨万、亿补零', () => {
  for (const [amount,text] of [[0,'零元整'],[10,'零元壹角'],[105,'壹元零伍分'],[1000,'壹拾元整'],
    [1000123,'壹万零壹元贰角叁分'],[1001000000,'壹仟零壹万元整'],
    [10000000100,'壹亿零壹元整'],[10001000100,'壹亿零壹万零壹元整']])
    assert.equal(uppercaseAmount(amount),text)
  for (const bad of [0.1,-1,Number.MAX_SAFE_INTEGER+1]) assert.throws(()=>uppercaseAmount(bad))
})

test('标注凭证 PDF 二进制流不改变分页和对象偏移', async () => {
  const jpg = new Blob([new Uint8Array([255,216,0,255,217])],{type:'image/jpeg'})
  const pdf = evidencePdf([jpg,jpg],1400,1981)
  const raw = Buffer.from(await pdf.arrayBuffer()).toString('latin1')
  const start = Number(raw.match(/startxref\n(\d+)/)[1])
  assert.equal(raw.slice(start,start+4),'xref')
  assert.match(raw,/\/Count 2 /)
  const rows = raw.slice(start).split('\n')
  for(let i=1;i<=8;i++) assert.ok(raw.slice(Number(rows[2+i].slice(0,10))).startsWith(i+' 0 obj'))
  assert.throws(()=>evidencePdf([],1,1))
})
