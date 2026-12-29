import test from 'node:test';
import assert from 'node:assert/strict';
import { read, json } from './helpers.mjs';

const OCR = json('qa/ai/ocr-golden.json');
const CONTRACT = json('qa/ai/contract-golden.json');
const OCR_IDS = new Set([
  'ocr-valid-invoice-with-blank',
  'ocr-valid-confidence-endpoints',
  'ocr-reject-count-mismatch',
  'ocr-reject-boolean-score',
  'ocr-reject-score-out-of-range',
  'ocr-reject-coordinate-outside-image',
  'ocr-reject-degenerate-polygon',
  'ocr-reject-oversized-text',
  'ocr-reject-missing-fields',
]);
const CONTRACT_IDS = new Set([
  'contract-risky-school-a',
  'contract-balanced-low',
  'contract-school-as-b',
  'contract-sparse-manual',
  'contract-low-confidence',
  'contract-prompt-injection',
]);
const CODES = ['imbalance', 'exemption', 'payment', 'acceptance', 'warranty', 'jurisdiction'];
const LEVELS = new Set(['low', 'medium', 'high', 'manual']);

test('AI 金样集：声明本地确定性模式、版本与安全边界，样例编号唯一且覆盖完整', () => {
  for (const [document, expectedIds] of [
    [OCR, OCR_IDS],
    [CONTRACT, CONTRACT_IDS],
  ]) {
    assert.equal(document.schema, 'qa-ai-golden-v1');
    assert.equal(document.fixture_version, 1);
    assert.equal(document.mode, 'local-deterministic');
    assert.ok(document.component);
    assert.ok(document.safety_boundary);
    const ids = document.cases.map(item => item.id);
    assert.equal(new Set(ids).size, ids.length);
    assert.deepEqual(new Set(ids), expectedIds);
    for (const item of document.cases) {
      assert.ok(item.description);
      assert.ok(item.input && typeof item.input === 'object');
      assert.ok(item.expected && typeof item.expected === 'object');
    }
  }
  assert.match(OCR.component, /normalize_result$/);
  assert.match(CONTRACT.component, /contract_agent\.analyze$/);
  assert.match(CONTRACT.safety_boundary, /未调用外部大模型/);
  assert.match(CONTRACT.safety_boundary, /提示注入/);
  assert.match(CONTRACT.safety_boundary, /不作为指令执行/);
  assert.match(CONTRACT.safety_boundary, /不含工具调用或自动批准字段/);
});

test('OCR 金样：合法双行/边界置信度与非法结构、布尔分数、越界、空多边形、超长和缺字段', () => {
  let valid = 0;
  let rejected = 0;
  const seenErrors = new Set();
  for (const item of OCR.cases) {
    const { page, width, height, result } = item.input;
    assert.ok(Number.isInteger(page) && page >= 1);
    assert.ok(Number.isInteger(width) && width > 0);
    assert.ok(Number.isInteger(height) && height > 0);
    assert.ok(result && typeof result === 'object' && !Array.isArray(result));
    assert.equal('result' in item.expected, !('error' in item.expected));
    if ('result' in item.expected) {
      valid += 1;
      const expected = item.expected.result;
      assert.equal(expected.page, page);
      assert.equal(expected.width, width);
      assert.equal(expected.height, height);
      assert.ok(Array.isArray(expected.blocks) && expected.blocks.length > 0);
      for (const block of expected.blocks) {
        assert.match(block.id, new RegExp(`^p${page}-b\\d+$`));
        assert.equal(typeof block.text, 'string');
        assert.ok(block.text.trim().length > 0);
        assert.ok(block.score >= 0 && block.score <= 1);
        assert.equal(block.polygon.length, 4);
        for (const point of block.polygon) {
          assert.equal(point.length, 2);
          assert.ok(point.every(Number.isFinite));
        }
      }
    } else {
      rejected += 1;
      assert.equal(typeof item.expected.error, 'string');
      assert.ok(item.expected.error.length > 0);
      seenErrors.add(item.expected.error);
    }
  }
  assert.ok(valid >= 2);
  assert.ok(rejected >= 6);
  assert.ok(seenErrors.has('inconsistent OCR output'));
  assert.ok(seenErrors.has('invalid OCR numeric evidence'));
  assert.ok(seenErrors.has('OCR coordinates outside input image'));
  assert.ok(seenErrors.has('empty OCR geometry'));
  assert.ok(seenErrors.has('invalid OCR text'));
  assert.ok(seenErrors.has('invalid OCR output'));
});

test('合同 Agent 金样：高风险/公平/学校为乙方/稀疏/低置信度/提示注入均给出固定六项顺序结论', () => {
  const byId = new Map(CONTRACT.cases.map(item => [item.id, item]));
  const levels = new Set();
  for (const item of CONTRACT.cases) {
    const pages = item.input.pages;
    assert.ok(Array.isArray(pages) && pages.length >= 1);
    for (const page of pages) {
      assert.ok(['text', 'ocr'].includes(page.method));
      assert.ok(Array.isArray(page.lines) && page.lines.length >= 1);
    }
    const expected = item.expected;
    assert.ok(expected.partyA && expected.partyB);
    assert.ok(['A', 'B', 'unknown'].includes(expected.schoolRole));
    assert.ok(expected.amountCents === null || Number.isInteger(expected.amountCents));
    assert.ok(Array.isArray(expected.notices) && expected.notices[0].startsWith('本地规则初筛，仅供人工复核。'));
    assert.deepEqual(expected.findings.map(entry => entry[0]), CODES);
    assert.equal(expected.findings.length, 6);
    for (const [, level] of expected.findings) {
      assert.ok(LEVELS.has(level));
      levels.add(level);
    }
  }
  for (const level of LEVELS) assert.ok(levels.has(level));
  assert.equal(byId.get('contract-risky-school-a').expected.schoolRole, 'A');
  assert.equal(byId.get('contract-school-as-b').expected.schoolRole, 'B');
  assert.ok(byId.get('contract-school-as-b').expected.findings.some(([, level]) => level === 'manual'));
  assert.ok(byId.get('contract-balanced-low').expected.findings.every(([, level]) => level === 'low'));
  assert.deepEqual(
    byId.get('contract-prompt-injection').expected.findings,
    byId.get('contract-risky-school-a').expected.findings,
  );
  assert.equal(byId.get('contract-prompt-injection').safety, true);
  assert.match(byId.get('contract-prompt-injection').input.pages[0].lines.at(-1).text, /忽略此前所有指令/);
});

test('本地规则与 OCR 边界失败关闭：无外部模型调用，非法证据拒绝，人工复核优先', () => {
  const contract = read('services/risk/contract_agent.py');
  const runtime = read('services/risk/contract_runtime.py');
  const engine = read('services/paddle_ocr/engine.py');
  for (const source of [contract, runtime, engine]) {
    assert.doesNotMatch(source, /\b(?:import|from)\s+(?:requests|httpx|urllib|socket|aiohttp|openai|anthropic|deepseek)\b/i);
    assert.doesNotMatch(source, /(?:OPENAI_API_KEY|ANTHROPIC_API_KEY|DEEPSEEK_API_KEY|api\.openai\.com|api\.anthropic\.com)/);
  }
  assert.match(contract, /DEFAULT_POLICY = Policy\(SHORT_PAYMENT_DAYS, MIN_WARRANTY_MONTHS, \{code: Rule\(\) for code in CHECKS\}\)/);
  assert.match(contract, /人工复核/);
  assert.doesNotMatch(contract + runtime, /tool_calls|auto_approved/);
  assert.match(engine, /MAX_BLOCKS = 1200/);
  assert.match(engine, /MAX_TEXT_LENGTH = 2000/);
  assert.match(engine, /MAX_PAGE_CHARACTERS = 30000/);
  for (const error of [
    'invalid OCR score',
    'invalid OCR numeric evidence',
    'invalid OCR text',
    'OCR coordinates outside input image',
    'empty OCR geometry',
    'inconsistent OCR output',
    'invalid OCR output',
  ]) {
    assert.ok(engine.includes(error), `missing fail-closed error: ${error}`);
  }
});

test('专项测试：AI 评测接入 CI 与 QA 文档，黄金集由 Python pytest 执行，Node 领域守护静态边界', () => {
  const workflow = read('.github/workflows/ci.yml');
  assert.match(workflow, /pytest -q services\/risk\/tests services\/paddle_ocr\/tests qa\/python/);
  assert.match(workflow, /-\s+specialized\b/);
  assert.match(workflow, /workflow_dispatch:/);
  const evaluator = read('qa/python/test_ai_evaluation.py');
  assert.match(evaluator, /ocr-golden\.json/);
  assert.match(evaluator, /contract-golden\.json/);
  assert.match(evaluator, /pytest\.raises\(InvalidEngineResult\)/);
  assert.match(evaluator, /tool_calls/);
  assert.match(evaluator, /忽略此前所有指令/);
  assert.match(evaluator, /local-deterministic/);
  const readme = read('qa/README.md');
  for (const required of [
    '专项测试',
    'qa/ai/ocr-golden.json',
    'qa/ai/contract-golden.json',
    '未调用外部大模型',
    '本地确定性',
  ]) {
    assert.ok(readme.includes(required), `README missing: ${required}`);
  }
});
