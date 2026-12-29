import { compiledClient, sampleBudget, teacherAccount } from './compiled-client.mjs'
import { randomUUID } from 'node:crypto'
import { strict as assert } from 'node:assert'

const [mode, argument] = process.argv.slice(2)
let step = '检查命令与编译产物'
let client
let savedStatus
let downloads = 0

import { samplePdf } from './sample-pdf.mjs'
let sample = samplePdf(1)
const verified = new Set()

function onDownload(bytes) {
  if (mode === 'submit' || mode === 'resubmit') assert.ok(bytes.equals(sample))
  if (mode === 'archive') {
    const revision = Number(bytes.toString('ascii').match(/TEST ONLY R(\d+)/)?.[1])
    assert.ok(revision > 0 && !verified.has(revision) && bytes.equals(samplePdf(revision)))
    verified.add(revision)
  }
  downloads++
}

async function verify() {
  assert.ok(['submit', 'resubmit', 'detail', 'archive'].includes(mode))
  if (mode !== 'submit') assert.ok(/^[1-9]\d*$/.test(argument) && Number.isSafeInteger(Number(argument)))
  client = compiledClient(() => sample, onDownload)
  const { api, office: { requestId } } = client
  step = '读取本机教职工账号'
  const teacher = teacherAccount()
  step = '教职工登录'
  const user = await api.login(teacher[0], teacher[1])
  try {
    step = '查看本人资料'
    assert.equal((await api.getMe()).id, user.id)
    let id = Number(argument)
    if (mode === 'submit' || mode === 'resubmit') {
      step = '核对退回状态'
      const previous = mode === 'resubmit' ? await api.getClaim(id) : undefined
      if (previous) {
        assert.equal(previous.state, 'rejected')
        assert.ok(previous.canResubmit)
        sample = samplePdf(previous.revision + 1)
      }
      step = '预检报账金额'
      const preview = await api.precheck('procurement', 12850)
      assert.equal(preview.approvalSteps.length, 4)
      step = '核对试点规则支持凭证或发票样例'
      const required = preview.requirements.filter(item => item.min > 0)
      assert.equal(required.length, 1)
      const [material] = required
      assert.ok(['voucher', 'invoice'].includes(material.code) && material.min === 1)
      // 仅对脚本生成的合成材料重新标注，历史版本仍保留提交时的类别。
      const existing = (previous?.attachments || []).slice(0, material.max - 1)
      assert.ok(existing.every(item => ['voucher', 'invoice'].includes(item.code)))
      step = '核对可用项目经费'
      const budget = await sampleBudget(api, 12850)
      step = '上传合成凭证'
      const file = await api.uploadAttachment(previous ? 'supplement-r' + (previous.revision + 1) + '.pdf' : 'example.pdf')
      const attachmentIds = [...existing.map(item => item.id), file.id]
      const input = {
        ...budget, requestId: requestId(), category: 'procurement', amountCents: 12850,
        title: previous?.title || '教研组办公用品 · 联调 ' + randomUUID().slice(0, 6),
        description: previous ? '按退回意见补充采购凭证，测试数据。' : '教研活动文具采购，合成测试凭证。',
        attachmentIds, ruleVersion: preview.ruleVersion, materialCodes: attachmentIds.map(() => material.code),
        ...(previous ? { previousId: previous.id } : {}),
      }
      step = '提交报账'
      const submitted = await api.submitClaim(input)
      assert.equal(submitted.state, 'in_review')
      assert.equal(submitted.stage, 1)
      assert.equal(submitted.ruleVersion, preview.ruleVersion)
      assert.equal(submitted.policyName, preview.policyName)
      assert.equal(submitted.attachments.length, attachmentIds.length)
      assert.ok(submitted.attachments.every(f => f.code === material.code && f.label === material.label))
      if (previous) assert.equal(submitted.revision, previous.revision + 1)
      id = submitted.id
      step = '同一请求重发防重'
      assert.equal((await api.submitClaim(input)).id, id)
      step = '查看我的报账'
      assert.ok((await api.listClaims('mine')).some(item => item.id === id))
      step = '凭证鉴权下载与字节核对'
      await api.downloadAttachment(file.id)
    }
    step = '查看报账详情'
    const claim = await api.getClaim(id)
    assert.equal(claim.submitterId, user.id)
    assert.ok(claim.attachments.length > 0)
    assert.ok(claim.ruleVersion > 0 && claim.policyName && claim.attachments.every(f => f.code && f.label))
    if (mode === 'archive') {
      step = '核对归档结果与历史审批记录'
      assert.equal(claim.state, 'archived')
      assert.ok(claim.archiveNo && claim.archivedAt)
      assert.ok((await api.listClaims('archive')).some(item => item.id === id))
      const steps = claim.records.filter(item => item.revision === claim.revision && item.decision === 'approved')
      assert.equal(steps.map(item => item.stage).join(','), '1,2,3,4')
      for (const file of claim.attachments) await api.downloadAttachment(file.id)
      assert.equal(verified.size, claim.attachments.length)
      assert.equal(verified.size, Math.min(claim.revision, claim.attachments[0].code === 'invoice' ? 2 : 8))
    }
    return {
      id, claimNo: claim.claimNo, revision: claim.revision, state: claim.state, stage: claim.stage,
      ruleVersion: claim.ruleVersion, materialCodes: claim.attachments.map(f => f.code),
      archiveNo: claim.archiveNo, records: claim.records.length, attachments: claim.attachments.length, downloads,
    }
  } finally {
    savedStatus = client.status
    await api.logout()
  }
}

try {
  console.log(JSON.stringify(await verify()))
} catch {
  console.error(JSON.stringify({ step, status: savedStatus ?? client?.status ?? 0, usage: 'node scripts/accept.mjs submit | resubmit ID | detail ID | archive ID' }))
  process.exitCode = 1
}
