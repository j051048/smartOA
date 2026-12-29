import test from 'node:test'
import assert from 'node:assert/strict'
import {reconcileBudgets} from './reconcile-budgets.mjs'

function sample() {
  const balance={heldCents:120,spentCents:100,availableCents:580,limitCents:800}
  const plan={balance,years:[2026],version:3,units:[{unitId:2,balance,projects:[{code:'ED',balance}]}]}
  const key={year:2026,unitId:2,projectCode:'ED',revision:1,amountCents:100,availableAfterCents:580}
  const rows=[{...key,id:4,claimNo:'BX-X',kind:'spend'},{...key,id:3,claimNo:'BX-X',kind:'hold'},
    {...key,id:2,claimNo:'CG-Y',kind:'release',availableAfterCents:680},{...key,id:1,claimNo:'CG-Y',kind:'hold',amountCents:220}]
  const archive={claimNo:'BX-X',revision:1,amountCents:100,archiveNo:'DA-X',state:'archived',
    budget:{state:'spent',year:2026,projectCode:'ED'}}
  const read=async (_,p)=>p.includes('/ledger')?{total:rows.length,rows}:p.startsWith('claims')?[archive]:plan
  return {read,rows,archive}
}

test('采购部分转报账，未用预占和审批归档金额分别对平',()=>reconcileBudgets(sample().read))
test('支出与原占用不等或同单重复扣减时拒绝通过',async()=>{
  const {rows,read}=sample()
  rows[0].amountCents=101
  await assert.rejects(reconcileBudgets(read),assert.AssertionError)
  rows[0].amountCents=100
  rows.push({...rows[0],id:5})
  await assert.rejects(reconcileBudgets(read),/duplicate budget phase/)
})
test('档案金额和账本扣减不一致时拒绝通过',async()=>{
  const {archive,read}=sample()
  archive.amountCents=99
  await assert.rejects(reconcileBudgets(read),/archive debit missing or incorrect/)
})
