import test from 'node:test';
import assert from 'node:assert/strict';
import { read, walk, relativePath, readFileSync } from './helpers.mjs';

test('后端配置：仅本机监听、不泄露异常细节、数据库密码来自环境且强制 TLS', () => {
  const base = read('apps/api/src/main/resources/application.yml');
  const local = read('apps/api/src/main/resources/application-local.yml');
  assert.match(base, /^\s+address:\s*127\.0\.0\.1\s*$/m);
  assert.match(base, /^\s+include-message:\s*never\s*$/m);
  assert.match(base, /^\s+include-stacktrace:\s*never\s*$/m);
  assert.match(local, /url:\s*jdbc:mysql:\/\/127\.0\.0\.1:13306\/campus_office\?[^\n]*sslMode=REQUIRED/);
  const ymlFiles = walk('apps/api/src/main/resources', { extensions: ['.yml', '.yaml'] });
  assert.ok(ymlFiles.length >= 2);
  for (const file of ymlFiles) {
    for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
      if (/^\s*password\s*:/.test(line)) {
        assert.match(line, /^\s*password\s*:\s*\$\{[A-Z][A-Z0-9_]*\}\s*$/, `${relativePath(file)}: password must be env placeholder`);
      }
    }
  }
});

test('Spring Security：无状态、拒绝未匹配路径、白名单最小化', () => {
  const source = read('apps/api/src/main/java/cn/campus/office/platform/OfficeSecurity.java');
  assert.match(source, /sessionCreationPolicy\(SessionCreationPolicy\.STATELESS\)/);
  assert.match(source, /requestCache\(c->c\.disable\(\)\)/);
  assert.match(source, /\.anyRequest\(\)\.denyAll\(\)/);
  assert.match(source, /@Profile\("local"\)/);
  const permits = [...source.matchAll(/\.permitAll\(\)/g)];
  assert.equal(permits.length, 2, 'only the GET and POST whitelists may call permitAll');
  const publicPaths = [...source.matchAll(/requestMatchers\(\s*HttpMethod\.GET\s*,([\s\S]*?)\)\s*\.permitAll\(\)|requestMatchers\(\s*HttpMethod\.POST\s*,([\s\S]*?)\)\s*\.permitAll\(\)/g)]
    .flatMap(match => [...(match[1] || match[2]).matchAll(/"([^"]+)"/g)].map(item => item[1]));
  assert.deepEqual(publicPaths.sort(), [
    '/api/v1/auth/login', '/api/v1/auth/repair-official/callback', '/api/v1/auth/wechat/config', '/api/v1/auth/wechat/login', '/api/v1/status',
  ]);
  for (const admin of ['/api/v1/admin/approval-center', '/api/v1/admin/staff-import/**']) {
    assert.ok(source.includes(admin), `missing explicit admin rule ${admin}`);
  }
  assert.match(source, /has\("super_admin"\)/);
  assert.match(source, /!ticket\.user\(\)\.repairWorker\(\)/);
});

test('工作流：只读令牌、不监听 pull_request_target、第三方 action 必须带版本且不使用密钥', () => {
  const workflow = read('.github/workflows/ci.yml');
  assert.match(workflow, /^permissions:\s*\n\s+contents:\s*read\s*$/m);
  assert.ok(!/pull_request_target\s*:/.test(workflow));
  assert.ok(!/write-all/.test(workflow));
  assert.ok(!/\$\{\{\s*secrets\./.test(workflow), 'CI must not depend on repository secrets');
  const uses = [...workflow.matchAll(/uses:\s*([^\s#]+)/g)].map(match => match[1]);
  assert.ok(uses.length >= 8);
  for (const action of uses) {
    assert.match(action, /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+@v\d+(?:\.\d+){0,2}$/, `action must pin a version tag: ${action}`);
    assert.ok(!/@(main|master)$/.test(action));
  }
  assert.match(workflow, /workflow_dispatch\s*:/);
  assert.match(workflow, /pull_request\s*:/);
  assert.match(workflow, /push\s*:/);
});

test('仓库卫生：忽略敏感文件，源码中不存在高置信度真实凭据', () => {
  const ignore = read('.gitignore');
  for (const pattern of ['.env', '.env.*', '!.env.example', '*.key', '*.pem', '*.p12', '*.jks', '.local/']) {
    assert.ok(ignore.split(/\r?\n/).map(line => line.trim()).includes(pattern), `missing ignore rule ${pattern}`);
  }
  const patterns = [
    ['private key block', /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/],
    ['AWS access key', /AKIA[0-9A-Z]{16}/],
    ['GitHub classic token', /gh[pousr]_[A-Za-z0-9]{36,}/],
    ['GitHub fine-grained token', /github_pat_[A-Za-z0-9_]{50,}/],
    ['OpenAI-style secret', /sk-[A-Za-z0-9]{40,}/],
    ['Slack token', /xox[baprs]-[0-9A-Za-z-]{20,}/],
  ];
  const roots = ['apps', 'services', 'infra', 'scripts', 'contracts', '.github', 'qa'];
  const extensions = ['.java', '.ts', '.js', '.mjs', '.py', '.yml', '.yaml', '.json', '.md', '.sql', '.ps1', '.vue', '.css', '.html', '.properties', '.toml', '.cmd', '.sh', '.example'];
  let scanned = 0;
  for (const root of roots) {
    for (const file of walk(root, { extensions })) {
      const relative = relativePath(file);
      if (/(^|\/)(tests?|__tests__)\//.test(relative) || /\.test\.(mjs|js|ts|py)$/.test(relative)) continue;
      const text = readFileSync(file, 'utf8');
      scanned++;
      for (const [label, pattern] of patterns) {
        assert.ok(!pattern.test(text), `${label} pattern found in ${relative}`);
      }
    }
  }
  assert.ok(scanned > 200, 'secret scan should inspect the application sources');
});
