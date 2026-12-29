import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { ROOT, read, json, vendorDigest, sha256, walk, relativePath } from './helpers.mjs';

test('依赖源码树与 vendor/sources.json 的 count、digest、LICENSE 一致', () => {
  const manifest = json('vendor/sources.json');
  assert.equal(manifest.length, 3);
  for (const repo of manifest) {
    const tree = vendorDigest(join('vendor', repo.name));
    assert.equal(tree.count, repo.count, `${repo.name} file count drifted`);
    assert.equal(tree.digest, repo.digest, `${repo.name} digest drifted; update manifest after an intentional upstream snapshot change`);
    assert.ok(existsSync(join(ROOT, 'vendor', repo.name, 'LICENSE')), `${repo.name} LICENSE missing`);
  }
  const records = json('vendor/wxjava/sources.json');
  assert.ok(records.length >= 1);
  for (const record of records) {
    const path = join(ROOT, 'vendor/wxjava', record.name);
    assert.ok(path.startsWith(join(ROOT, 'vendor/wxjava') + '\\') || path.startsWith(join(ROOT, 'vendor/wxjava') + '/'));
    assert.equal(sha256(readFileSync(path)), record.sha256, `WxJava snapshot changed: ${record.name}`);
  }
});

test('数据库迁移 001..N 连续且与 application-local.yml schema-locations 逐项一致', () => {
  const sqlDir = join(ROOT, 'infra/mysql/init');
  const files = readdirSync(sqlDir).filter(name => name.endsWith('.sql')).sort();
  assert.ok(files.length >= 28, 'migration baseline');
  const numbers = files.map(name => Number(/^(\d{3})_[a-z0-9_]+\.sql$/.exec(name)?.[1] ?? NaN));
  files.forEach((name, index) => {
    assert.match(name, /^\d{3}_[a-z0-9_]+\.sql$/, `bad migration filename ${name}`);
    assert.equal(numbers[index], index + 1, `migration numbering gap at ${name}`);
  });
  const yml = read('apps/api/src/main/resources/application-local.yml');
  const configured = [...yml.matchAll(/classpath:db\/([^,\s"']+\.sql)/g)].map(match => match[1]).sort();
  assert.ok(configured.length >= 28, 'schema-locations must configure every migration');
  assert.deepEqual(configured, files);
});

test('README 的本地 Markdown 链接可解析；忽略构建产物目录与外部链接', () => {
  const text = read('README.md');
  const targets = new Set();
  for (const match of text.matchAll(/!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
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
  assert.ok(text.includes('apps/api') && text.includes('apps/web') && text.includes('apps/miniapp'));
});

test('CI 工作流覆盖九大 QA 领域与全部后端、前端、服务测试入口', () => {
  const workflow = read('.github/workflows/ci.yml');
  const domains = ['functional', 'boundary', 'contract', 'security', 'performance', 'compatibility', 'resilience', 'accessibility', 'integration'];
  for (const domain of domains) {
    assert.ok(existsSync(join(ROOT, 'qa/tests', `${domain}.test.mjs`)), `missing qa domain ${domain}`);
    assert.match(workflow, new RegExp(`^\\s*- ${domain}\\s*$`, 'm'), `CI matrix missing domain ${domain}`);
  }
  const qaFiles = walk('qa/tests', { extensions: ['.mjs'] })
    .map(relativePath)
    .filter(file => file.endsWith('.test.mjs'));
  assert.equal(qaFiles.length, domains.length, 'every QA domain must have exactly one Node test file');
  assert.ok(!workflow.includes('scripts/smoke.ps1'), 'CI must not start the real backend or require external services');
  assert.match(workflow, /qa\/python/);
  assert.match(workflow, /services\/risk\/tests/);
  assert.match(workflow, /services\/paddle_ocr\/tests/);
  for (const app of ['apps/web', 'apps/miniapp']) {
    const tests = walk(join(app, 'tests'), { extensions: ['.mjs'] }).filter(file => file.endsWith('.test.mjs'));
    assert.ok(tests.length >= 15, `${app} unit test baseline`);
    for (const file of tests) assert.match(file, /\.test\.mjs$/);
  }
  assert.ok(walk('apps/api/src/test', { extensions: ['.java'] }).length >= 30, 'backend test baseline');
});

test('QA 文档齐全，测试文件命名规范', () => {
  const doc = read('qa/README.md');
  for (const domain of ['功能', '边界', '契约', '安全', '性能', '兼容', '韧性', '无障碍', '集成回归']) {
    assert.ok(doc.includes(domain), `QA README missing domain ${domain}`);
  }
  assert.ok(doc.includes('ci.yml'));
  for (const file of walk('qa/tests', { extensions: ['.mjs'] })) {
    assert.match(file, /\.(test\.mjs|mjs)$/);
    assert.ok(statSync(file).size > 0);
  }
});
