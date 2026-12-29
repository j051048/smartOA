import { strict as assert } from 'node:assert'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { compiledClient, sampleBudget, teacherAccount } from './compiled-client.mjs'

const [contractPath, voucherPath, previousId, extraContract] = process.argv.slice(2)
let step = '检查参数及合成 PDF'
let client
let savedStatus

async function verify() {
  if (previousId) assert.ok(/^[1-9]\d*$/.test(previousId) && Number.isSafeInteger(Number(previousId)))
  const paths = [voucherPath, contractPath, ...(extraContract ? [extraContract] : [])]
  const samples = new Map()
  for (const path of paths) {
    assert.ok(path && /\.pdf$/i.test(path))
    const content = readFileSync(path)
    assert.ok(content.length <= 5 * 1024 * 1024 && content.subarray(0, 5).toString() === '%PDF-')
    samples.set(path, content)
  }
  step = '读取微信编译产物与本机教师账号'
  let expected
  client = compiledClient(path => samples.get(path), bytes => assert.ok(bytes.equals(expected)))
  const { api, office } = client
  const [username, password] = teacherAccount()
  step = '教师登录'
  const user = await api.login(username, password)
  try {
    step = '确认退回版本'
    const previous = previousId ? await api.getClaim(Number(previousId)) : undefined
    if (previous) {
      assert.equal(previous.submitterId, user.id)
      assert.equal(previous.state, 'rejected')
      assert.ok(previous.canResubmit)
    }
    step = '核对采购凭证与合同规则'
    const amountCents = 200000
    const policy = await api.precheck('procurement', amountCents)
    const materialCodes = paths.map((_, i) => i ? 'contract' : 'voucher')
    assert.ok(materialCodes.every(code => policy.requirements.some(item => item.code === code)))
    assert.equal(office.materialIssue(materialCodes.map(code => ({ code })), policy.requirements), '')
    step = '核对可用项目经费'
    const budget = await sampleBudget(api, amountCents)
    step = '上传报账凭证及合同'
    const attachmentIds = []
    for (const path of paths) attachmentIds.push((await api.uploadAttachment(path)).id)
    step = '提交采购报账'
    const input = {
      title: previous?.title || '采购合同 · 联调 ' + randomUUID().slice(0, 6),
      description: '校内教学物资采购，凭证和合同均为联调样例。', category: 'procurement', amountCents,
      ...budget, requestId: office.requestId(), ruleVersion: policy.ruleVersion, materialCodes,
      attachmentIds, ...(previous ? { previousId: previous.id } : {}),
    }
    const submitted = await api.submitClaim(input)
    step = '核对单据版本和材料类别'
    const { id, claimNo, revision, title, state, stage, attachments, ruleVersion } = await api.getClaim(submitted.id)
    assert.equal(revision, (previous?.revision ?? 0) + 1)
    assert.equal(stage, 1)
    assert.equal(state, 'in_review')
    assert.equal(ruleVersion, policy.ruleVersion)
    assert.equal(attachments.length, paths.length)
    step = '核对附件原件'
    for (const [i, path] of paths.entries()) {
      const file = attachments.find(item => item.id === attachmentIds[i])
      assert.equal(file?.code, materialCodes[i])
      expected = samples.get(path)
      await api.downloadAttachment(file.id)
    }
    return { id, claimNo, revision, title, state, stage, ruleVersion, materialCodes, attachments }
  } finally {
    savedStatus = client.status
    await api.logout()
  }
}

try {
  console.log(JSON.stringify(await verify()))
} catch {
  console.error(JSON.stringify({ step, status: savedStatus ?? client?.status ?? 0,
    usage: 'node apps/miniapp/scripts/contract-accept.mjs <contract.pdf> <voucher.pdf> [previousId] [extra.pdf]' }))
  process.exitCode = 1
}
