import test from 'node:test';
import assert from 'node:assert/strict';
import { ROOT, join, statSync, read, json, readFileSync, walk, relativePath } from './helpers.mjs';
const vueFiles = [
  ...walk('apps/web/src', { extensions: ['.vue'] }),
  ...walk('apps/miniapp/src', { extensions: ['.vue'] }),
];
const htmlFiles = ['apps/web/index.html', 'apps/miniapp/index.html'];


test('前端包清单与锁文件同步：npm ci 可复现，测试脚本使用 Node 原生测试器', () => {
  for (const app of ['apps/web', 'apps/miniapp']) {
    const manifest = json(`${app}/package.json`);
    const lock = json(`${app}/package-lock.json`);
    assert.equal(manifest.type, 'module');
    assert.equal(lock.lockfileVersion, 3);
    assert.equal(lock.name, manifest.name);
    const rootPackage = lock.packages[''];
    assert.equal(rootPackage.name, manifest.name);
    for (const section of ['dependencies', 'devDependencies']) {
      assert.deepEqual(rootPackage[section] || {}, manifest[section] || {}, `${app} ${section} differs from lockfile`);
    }
    assert.match(manifest.scripts.test, /node --experimental-strip-types --test tests\/\*\.test\.mjs/);
    for (const script of ['test', 'typecheck']) assert.ok(manifest.scripts[script], `${app} missing script ${script}`);
  }
  const miniapp = json('apps/miniapp/package.json');
  assert.ok(miniapp.scripts['build:mp-weixin']);
  assert.ok(miniapp.scripts['build:h5']);
});

test('CI 兼容矩阵：Web 覆盖 Node 22 与 24 的测试和生产构建，Java 25 / Python 3.13 固定版本', () => {
  const workflow = read('.github/workflows/ci.yml');
  assert.match(workflow, /node:\s*\[\s*"22"\s*,\s*"24"\s*\]/);
  assert.match(workflow, /java-version:\s*"25"/);
  assert.match(workflow, /distribution:\s*temurin/);
  assert.match(workflow, /python-version:\s*"3\.13"/);
  assert.match(workflow, /cache:\s*maven/);
  assert.match(workflow, /cache:\s*npm/);
  assert.match(workflow, /npm ci/);
  assert.match(workflow, /npm test/);
  assert.match(workflow, /npm run build/);
  assert.match(workflow, /npm run build:mp-weixin/);
  assert.match(workflow, /npm run build:h5/);
  assert.match(workflow, /mvn -B -ntp test/);
  assert.match(workflow, /pytest/);
});

test('页面入口兼容：移动端 viewport、UTF-8 与中文 lang 声明', () => {
  for (const file of ['apps/web/index.html', 'apps/miniapp/index.html']) {
    const html = read(file);
    assert.match(html, /<html[^>]*\blang="zh-CN"/i, `${file} lang`);
    assert.match(html, /<meta[^>]+charset=["']?utf-8["']?/i, `${file} charset`);
    assert.match(html, /<meta[^>]+name="viewport"[^>]+content="[^"]*width=device-width[^"]*initial-scale=1/i, `${file} viewport`);
    assert.match(html, /<title>[^<]+<\/title>/i, `${file} title`);
  }
});

test('文本源码均为严格 UTF-8 且不含 NUL 字节，跨平台检出不会产生二进制污染', () => {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const roots = ['apps/web/src', 'apps/web/index.html', 'apps/miniapp/src', 'apps/miniapp/index.html', 'apps/shared', 'services', 'scripts', 'contracts', 'qa', '.github'];
  const extensions = ['.ts', '.mjs', '.js', '.vue', '.css', '.html', '.json', '.py', '.md', '.yml', '.yaml', '.sql', '.txt', '.ps1', '.cmd', '.sh', '.toml'];
  let count = 0;
  const files = [];
  for (const root of roots) {
    const absolute = join(ROOT, root);
    assert.ok(statSync(absolute), `${root} missing`);
    if (statSync(absolute).isDirectory()) files.push(...walk(root, { extensions }));
    else files.push(absolute);
  }
  for (const file of files) {
    {
      const bytes = readFileSync(file);
      let text;
      try {
        text = decoder.decode(bytes);
      } catch (error) {
        assert.fail(`invalid UTF-8 in ${relativePath(file)}: ${error.message}`);
      }
      assert.ok(!text.includes('\u0000'), `NUL byte in ${relativePath(file)}`);
      count++;
    }
  }
  assert.ok(count > 250, `expected to inspect full source tree, inspected ${count}`);
});

// ---- Accessibility / specialized cases merged into the canonical domain ----
test('所有静态图片均提供 alt 属性（包括空 alt 装饰图）', () => {
  let images = 0;
  for (const file of [...vueFiles, ...htmlFiles]) {
    const source = file.endsWith('.html') ? read(file) : readFileSync(file, 'utf8');
    for (const match of source.matchAll(/<img\b[^>]*>/gi)) {
      images++;
      assert.match(match[0], /\balt\s*=/i, `${relativePath(file)}: <img> without alt: ${match[0].slice(0, 100)}`);
    }
  }
  assert.ok(images >= 10, `image scan baseline too small: ${images}`);
});

test('不出现正数 tabindex，保持自然的键盘 Tab 顺序', () => {
  for (const file of [...vueFiles, ...htmlFiles]) {
    const source = file.endsWith('.html') ? read(file) : readFileSync(file, 'utf8');
    for (const match of source.matchAll(/(?::)?tabindex\s*=\s*["']([+-]?\d+)["']/gi)) {
      assert.ok(Number(match[1]) <= 0, `${relativePath(file)}: positive tabindex=${match[1]}`);
    }
  }
});

test('按钮均具备可访问名称：可见文本、插值内容、slot 或显式 aria-label/title', () => {
  let buttons = 0;
  const violations = [];
  for (const file of vueFiles) {
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/gi)) {
      buttons++;
      const attrs = match[1];
      const inner = match[2];
      const visibleText = inner
        .replace(/<[^>]*>/g, '')
        .replace(/\{\{[\s\S]*?\}\}/g, 'text')
        .replace(/&nbsp;/gi, ' ')
        .trim();
      const hasNameAttribute = /(?:^|\s)(?::|v-bind:)?(?:aria-label|aria-labelledby|title)\s*=\s*(?:"[^"]+"|'[^']+')/i.test(attrs);
      const hasSlot = /<slot\b/i.test(inner);
      if (!visibleText && !hasNameAttribute && !hasSlot) {
        violations.push(`${relativePath(file)}: <button${attrs.replace(/\s+/g, ' ')}>…</button>`);
      }
    }
  }
  assert.ok(buttons >= 300, `button scan baseline too small: ${buttons}`);
  assert.deepEqual(violations, [], `icon-only buttons without accessible name:\n${violations.join('\n')}`);
});

