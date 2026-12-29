import test from 'node:test';
import assert from 'node:assert/strict';
import { read, readFileSync, walk, relativePath } from './helpers.mjs';

const vueFiles = [
  ...walk('apps/web/src', { extensions: ['.vue'] }),
  ...walk('apps/miniapp/src', { extensions: ['.vue'] }),
];
const htmlFiles = ['apps/web/index.html', 'apps/miniapp/index.html'];

test('所有页面入口声明中文语言、UTF-8 和响应式 viewport', () => {
  for (const file of htmlFiles) {
    const html = read(file);
    assert.match(html, /<html[^>]*\blang="zh-CN"/i, file);
    assert.match(html, /charset=["']?utf-8/i, file);
    assert.match(html, /name="viewport"[^>]+width=device-width/i, file);
  }
});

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
