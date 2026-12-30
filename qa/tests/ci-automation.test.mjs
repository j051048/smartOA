import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { ROOT, read, json, vendorDigest, sha256, walk, relativePath } from './helpers.mjs';
import { DOMAINS } from '../domains.mjs';

const workflow = read('.github/workflows/ci.yml');
const domainIds = DOMAINS.map(domain => domain.id);

test('持续测试触发与最小权限：push/pull_request/workflow_dispatch、只读令牌、并发取消', () => {
  assert.match(workflow, /on:\s*\r?\n\s+push:\s*\r?\n\s+branches:\s*\[main\]\s*\r?\n\s+pull_request:\s*\r?\n\s+workflow_dispatch:/);
  assert.match(workflow, /^permissions:\s*\n\s+contents:\s*read\s*$/m);
  assert.match(workflow, /concurrency:\s*\r?\n\s+group:\s*ci-\$\{\{\s*github\.workflow\s*\}\}-\$\{\{\s*github\.ref\s*\}\}/);
  assert.match(workflow, /cancel-in-progress:\s*true/);
  assert.match(workflow, /env:\s*\r?\n\s+CI:\s*"true"/);
  assert.ok(!/pull_request_target/.test(workflow), 'pull_request_target is forbidden');
  assert.ok(!/write-all|permissions:\s*write/.test(workflow), 'workflow must stay read-only');
  assert.ok(!/\bsecrets\./.test(workflow), 'CI must not require repository secrets');
  assert.ok(!/scripts\/smoke\.ps1/.test(workflow), 'CI must not start a real backend or external service');
});

test('测试自动化：持续集成覆盖全部测试入口，QA matrix 与标准九域逐项一致', () => {
  const matrixMatch = workflow.match(/domain:\s*\r?\n((?:\s+- [a-z-]+\s*\r?\n)+)/);
  assert.ok(matrixMatch, 'QA matrix not found');
  const matrix = [...matrixMatch[1].matchAll(/- ([a-z-]+)/g)].map(match => match[1]);
  assert.deepEqual(matrix, domainIds, 'CI matrix must match the canonical nine domains in order');
  assert.ok(workflow.includes('qa/run-all.mjs --domain ${{ matrix.domain }}'));

  for (const { id, files } of DOMAINS) {
    assert.ok(domainIds.includes(id), `unknown domain ${id}`);
    for (const file of files) assert.ok(existsSync(resolve(ROOT, file)), `${id} file missing: ${file}`);
  }
  for (const command of [
    'mvn -B -ntp test',
    'npm ci',
    'npm test',
    'npm run build',
    'npm run typecheck',
    'npm run build:mp-weixin',
    'npm run build:h5',
    'pytest -q services/risk/tests services/paddle_ocr/tests qa/python',
    'scripts/check-sources.py',
    'node --test scripts/*.test.mjs',
    'node scripts/release-baseline.mjs --clean',
    'bash scripts/school-migrate-ci.sh',
    'python -B scripts/container-check.py --live --journey',
  ]) {
    assert.ok(workflow.includes(command), `CI missing test entry: ${command}`);
  }
});

test('质量门禁：聚合全部上游任务，无论成功失败都运行并要求全部 success', () => {
  const gateIndex = workflow.indexOf('\n  quality-gate:');
  assert.ok(gateIndex > 0, 'quality-gate job missing');
  const gate = workflow.slice(gateIndex);
  assert.match(gate, /if:\s*always\(\)/);
  assert.match(gate, /needs:\s*\[backend,\s*web,\s*miniapp,\s*services,\s*qa,\s*sources,\s*release,\s*delivery\]/);
  assert.match(gate, /timeout-minutes:\s*\d+/);
  for (const job of ['backend', 'web', 'miniapp', 'services', 'qa', 'sources', 'release', 'delivery']) {
    assert.match(gate, new RegExp(`needs\\.${job}\\.result`), `quality gate ignores ${job}`);
  }
  assert.match(gate, /for result in "\$BACKEND" "\$WEB" "\$MINIAPP" "\$SERVICES" "\$QA" "\$SOURCES" "\$RELEASE" "\$DELIVERY"; do/);
  assert.ok(gate.includes('if [ "$result" != "success" ]') && gate.includes('exit 1'));
});

test('测试左移与供应链：依赖快照、锁文件、action 固定版本与文档链接可验证', () => {
  const manifest = json('vendor/sources.json');
  assert.equal(manifest.length, 3);
  for (const repo of manifest) {
    const tree = vendorDigest(`vendor/${repo.name}`);
    assert.equal(tree.count, repo.count, `${repo.name} file count drifted`);
    assert.equal(tree.digest, repo.digest, `${repo.name} digest drifted; update manifest after an intentional snapshot change`);
    assert.ok(existsSync(resolve(ROOT, 'vendor', repo.name, 'LICENSE')), `${repo.name} LICENSE missing`);
  }
  const records = json('vendor/wxjava/sources.json');
  assert.ok(records.length >= 1);
  for (const record of records) {
    const path = resolve(ROOT, 'vendor/wxjava', record.name);
    assert.ok(path.startsWith(resolve(ROOT, 'vendor/wxjava') + '\\') || path.startsWith(resolve(ROOT, 'vendor/wxjava') + '/'));
    assert.equal(sha256(readFileSync(path)), record.sha256, `WxJava snapshot changed: ${record.name}`);
  }

  const actions = [...workflow.matchAll(/uses:\s+([\w.-]+\/[\w.-]+)@([^\s#]+)/g)];
  assert.ok(actions.length >= 12, `expected pinned actions for every job, found ${actions.length}`);
  for (const [, name, version] of actions) {
    assert.match(version, /^v\d+$/, `${name} must use a major-version tag such as @v4`);
  }
  assert.match(workflow, /cache:\s*maven/);
  assert.match(workflow, /cache:\s*npm/);
  assert.match(workflow, /cache:\s*pip/);
  assert.match(workflow, /cache-dependency-path:\s*apps\/web\/package-lock\.json/);
  assert.match(workflow, /cache-dependency-path:\s*apps\/miniapp\/package-lock\.json/);

  const readme = read('README.md');
  const targets = new Set();
  for (const match of readme.matchAll(/!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
    const target = match[1].replace(/^<|>$/g, '');
    if (/^(https?:|mailto:|tel:|#)/i.test(target)) continue;
    targets.add(decodeURIComponent(target.split('#')[0].split('?')[0]));
  }
  assert.ok(targets.size >= 80, `README link baseline too small: ${targets.size}`);
  const missing = [];
  for (const target of targets) {
    if (/(^|\/)(dist|\.local)\//.test(target)) continue;
    if (!existsSync(resolve(ROOT, target))) missing.push(target);
  }
  assert.deepEqual(missing, [], `README links missing in checkout:\n${missing.join('\n')}`);
});

test('QA 治理文档：标准九域、运行入口、CI 门禁与能力边界均有记录', () => {
  const doc = read('qa/README.md');
  for (const { title, id } of DOMAINS) {
    assert.ok(doc.includes(title), `QA README missing domain title ${title}`);
    assert.ok(doc.includes(id), `QA README missing domain id ${id}`);
  }
  for (const required of [
    'ci.yml',
    'qa/run-all.mjs',
    'qa/ai',
    'qa/python',
    'quality-gate',
    '边界与限制',
    '未调用外部大模型',
    '真实压测',
    '渗透测试',
    '真实 MySQL',
    '真实浏览器 E2E',
  ]) {
    assert.ok(doc.includes(required), `QA README missing governance detail: ${required}`);
  }
  for (const file of walk('qa/tests', { extensions: ['.mjs'] })) {
    assert.match(relativePath(file), /^qa\/tests\/[a-z0-9-]+\.(test\.mjs|mjs)$/);
    assert.ok(statSync(file).size > 0, `${file} empty`);
  }
  const testFiles = walk('qa/tests', { extensions: ['.mjs'] }).filter(file => file.endsWith('.test.mjs'));
  assert.equal(testFiles.length, DOMAINS.reduce((total, domain) => total + domain.files.length, 0));
});
