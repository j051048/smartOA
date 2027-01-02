// Run only from delivery-tools.py with verified, extracted modules. All keys,
// databases and image placeholders are disposable fixtures. No network or Docker.
import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { deliveryFixture } from './school-delivery-fixture.mjs'
import { checkBaseline } from './release-baseline.mjs'

const [schoolDir, ...offices] = process.argv.slice(2)
assert.ok(schoolDir && [1, 2].includes(offices.length))
const moduleAt = (dir, name) => import(pathToFileURL(join(dir, 'scripts', name + '.mjs')).href)
const school = 'kitcheck', now = new Date('2027-01-15T02:00:00.000Z'), month = '2027-01'
const { collectHealth } = await moduleAt(schoolDir, 'school-remote')
const { release, newerOrEqual } = await moduleAt(schoolDir, 'school-release')
const { parseDispatch } = await moduleAt(schoolDir, 'delivery-format')
await moduleAt(schoolDir, 'school-acceptance')
const baseline = checkBaseline()
const f = await deliveryFixture(school)

async function checkVersions(dir, target) {
  const { compareVersions } = await moduleAt(dir, 'version-check')
  const { checkTarget } = await moduleAt(dir, 'delivery-format')
  for (const version of new Set(['1.0.0-rc.4', '1.0.0-rc.4.1', '1.0.0-rc.4.2', target.release])) {
    const proof = { service: 'campus-office', version, revision: target.revision }
    assert.equal(compareVersions(proof, proof).version, version)
    assert.equal(checkTarget({ ...target, release: version }, school).release, version)
    const health = await collectHealth({ site: 'https://kit.invalid' }, {
      fetchImpl: async () => Response.json({ ...proof, status: 'ok', mode: 'school' }),
    })
    assert.equal(health.api, 'ok')
    assert.equal(health.release, version)
  }
  for (const version of ['1.0.0-rc.4.', '1.0.0-rc.4.1.2', '1.0.0-rc.4.1x']) {
    const invalid = { service: 'campus-office', version, revision: target.revision }
    assert.throws(() => compareVersions(invalid, invalid))
    assert.throws(() => checkTarget({ ...target, release: version }, school))
  }
}

async function checkCompany(dir, verified, health) {
  const { createCompany } = await moduleAt(dir, 'company-core')
  const { demoStaff, approvedExample } = await moduleAt(dir, 'company-sample')
  const { digest, encode } = await moduleAt(dir, 'delivery-format')
  const { privateKey: key, publicKey } = generateKeyPairSync('ed25519')
  const app = createCompany({ path: ':memory:', key, clock: () => now })
  try {
    demoStaff(app)
    const ops = (action, data) => app.perform('ops', action, { schoolCode: school, ...data })
    ops('school', { name: '工具包离线验收学校' })
    ops('contract', { fromMonth: month, toMonth: '2027-03', contract: 'CHECK-01', amount: 100,
      inputPrice: 1, outputPrice: 1, amountCents: 10000, plan: '测试', priceVersion: 'v1',
      guide: 1, invoice: 1, receipt: 1, contractPrice: 2 })
    approvedExample(app, 'plan', { schoolCode: school, month })
    const row = ops('dispatch', { mode: 'files_only', action: 'install', target: verified })
    const d = parseDispatch(app.dispatch(row.id, 'ops'), { school, now, publicKey, sha256: row.sha256 })
    assert.equal(d.target.release, verified.release)
    const receipt = encode({
      format: 'campus-acceptance-v1', month, serial: d.serial, schoolCode: school,
      acceptedAt: now.toISOString(), licenseImported: true, onboardingReady: true, versionVerified: false,
      deployment: { format: 'campus-deployment-v1', dispatchId: d.id, sha256: row.sha256,
        mode: d.mode, action: d.action, target: d.target, backup: '', deployedAt: now.toISOString() },
    })
    app.perform('support', 'acceptDispatch', { schoolCode: school, id: row.id,
      receipt: receipt.toString(), sha256: digest(receipt) })
    const { secret } = app.remoteAction('ops', { schoolCode: school, action: 'issue', note: '离线检查', version: 0 })
    const result = app.remoteSync(secret, { schoolCode: school, sequence: 1, health,
      observedAt: now.toISOString(), allowUpgrade: false })
    assert.ok(result.ok)
  } finally { app.close() }
}

try {
  const verify = ['verify', ...f.flags, '--bundle', f.bundle]
  const verified = await release(verify)
  const { result, ...target } = verified
  assert.equal(result, 'verified')
  assert.equal(target.release, baseline.release)
  await assert.rejects(release(verify.map(x => x === school ? 'other_kit' : x)))
  for (const dir of [schoolDir, ...offices]) await checkVersions(dir, target)
  assert.equal(newerOrEqual('1.0.0-rc.4', '1.0.0-rc.4.1'), false)
  const apply = (mode, bundle) => release([mode, ...f.flags, '--root', f.root, '--files-only',
    ...f.execute, ...(bundle ? ['--bundle', bundle] : [])], { run: f.run })
  await apply('install', f.bundle)
  const health = await collectHealth({ school, root: f.root })
  assert.equal(health.release, target.release)
  for (const dir of offices) await checkCompany(dir, verified, health)
  const newer = await f.pack(2)
  await apply('upgrade', newer)
  assert.notEqual(f.state().current, target.id)
  await apply('rollback')
  assert.equal(f.state().current, target.id)
  console.log('PASS ZIP modules: versions, signature, cross-school rejection, files-only upgrade, rollback, receipt, heartbeat', target.release)
} finally { rmSync(f.dir, { recursive: true, force: true }) }
