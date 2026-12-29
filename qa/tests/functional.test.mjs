import test from 'node:test';
import assert from 'node:assert/strict';
import { importApp } from './helpers.mjs';

const announcements = await importApp('apps/web/src/announcements.ts');
const budgets = await importApp('apps/web/src/budgets.ts');
const approval = await importApp('apps/web/src/approval-center.ts');
const claims = await importApp('apps/web/src/claim-drafts.ts');
const desk = await importApp('apps/shared/desk-progress.ts');

test('通知：部门与人员合并去重，校验通过后可按回执状态筛选与催办', () => {
  const users = [
    { id: 1, username: 'a', name: '张三', unitId: 10, unitName: '校办', roles: [], enabled: true },
    { id: 2, username: 'b', name: '李四', unitId: 20, unitName: '教务', roles: [], enabled: true },
    { id: 3, username: 'c', name: '王五', unitId: 10, unitName: '校办', roles: [], enabled: true },
  ];
  assert.deepEqual(announcements.targets(users, { unitIds: [10], userIds: [2, 1] }).map(user => user.id), [1, 2, 3]);
  assert.deepEqual(announcements.targets(users, { unitIds: [], userIds: [] }), []);

  const draft = { title: '  期末安排  ', body: '请按时参加。', due: '2026-12-31', unitIds: [10], userIds: [] };
  assert.equal(announcements.validate(draft, '2026-12-29', 2), '');
  assert.match(announcements.validate({ ...draft, title: '  ' }, '2026-12-29', 2), /标题/);
  assert.match(announcements.validate({ ...draft, body: '' }, '2026-12-29', 2), /正文/);
  assert.match(announcements.validate({ ...draft, due: '2026-12-28' }, '2026-12-29', 2), /截止日期/);
  assert.match(announcements.validate({ ...draft, due: '2100-01-01' }, '2026-12-29', 2), /截止日期/);
  assert.match(announcements.validate(draft, '2026-12-29', 0), /收件人/);

  const sent = { total: 3, ackCount: 1 };
  assert.equal(announcements.pending(sent), true);
  assert.equal(announcements.pending({ total: 3, ackCount: 3 }), false);
  assert.equal(announcements.pending({ ackAt: null }), true);
  assert.equal(announcements.pending({ ackAt: '2026-12-29 09:00' }), false);

  const row = { readAt: '2026-12-29 08:00', ackAt: null, available: true };
  assert.equal(announcements.matches(row, 'all'), true);
  assert.equal(announcements.matches(row, 'read'), true);
  assert.equal(announcements.matches(row, 'unread'), false);
  assert.equal(announcements.matches(row, 'pending'), true);
  assert.equal(announcements.matches(row, 'acknowledged'), false);
  assert.equal(announcements.canRemind(row), true);
  assert.equal(announcements.canRemind({ ...row, available: false }), false);
  assert.equal(announcements.canRemind({ ...row, ackAt: '2026-12-29 10:00' }), false);
});

test('预算：合法年度方案生成版本快照，额度、重复编码与已用额度逐项拦截', () => {
  const balance = cents => ({ limitCents: cents, heldCents: 0, spentCents: 0, availableCents: cents, status: 'normal' });
  const overview = {
    year: 2026, currentYear: 2026, version: 0, warningPercent: 80, required: true,
    balance: balance(1_000_000), units: [], history: [], years: [2026, 2027],
    directory: [{ unitId: 1, unitName: '校办' }, { unitId: 2, unitName: '教务处' }],
  };
  const draft = {
    limit: '10000.00', warningPercent: '85', reason: '年度预算编制',
    units: [
      { unitId: 1, limit: '6000.00', projects: [{ code: 'oa-01', name: '日常办公', limit: '5000.00' }] },
      { unitId: 2, limit: '3000.00', projects: [{ code: 'JX-02', name: '教学运行', limit: '3000.00' }] },
    ],
  };
  const result = budgets.validatePlan(overview, draft);
  assert.equal(result.error, '');
  assert.deepEqual(result.plan.units.map(unit => unit.limitCents), [600_000, 300_000]);
  assert.deepEqual(result.plan.units.map(unit => unit.projects[0].code), ['OA-01', 'JX-02']);
  assert.equal(result.plan.warningPercent, 85);
  assert.equal(result.plan.baseVersion, 0);
  assert.equal(result.plan.limitCents, 1_000_000);

  const rejects = (mutate, pattern) => {
    const next = structuredClone({ overview, draft });
    mutate(next.overview, next.draft);
    assert.match(budgets.validatePlan(next.overview, next.draft).error, pattern);
  };
  rejects((o, d) => { d.limit = '0'; }, /年度预算/);
  rejects((o, d) => { d.limit = '10000.001'; }, /年度预算/);
  rejects((o, d) => { d.warningPercent = '0'; }, /预警线/);
  rejects((o, d) => { d.warningPercent = '101'; }, /预警线/);
  rejects((o, d) => { d.units = []; }, /部门/);
  rejects((o, d) => { d.units[1].projects[0].code = 'OA-01'; }, /重复/);
  rejects((o, d) => { d.units[0].projects[0].limit = '6000.01'; }, /超过部门额度/);
  rejects((o, d) => { d.units[0].limit = '8000.00'; }, /超过年度预算/);
  rejects((o, d) => { d.reason = '   '; }, /发布说明/);
  rejects((o, d) => { o.year = 2032; }, /当年及未来五年/);
  rejects((o, d) => { o.balance.spentCents = 100; o.balance.heldCents = 50; o.balance.availableCents = 100_000; d.limit = '1.00'; }, /已扣减和占用/);
  assert.equal(budgets.unassigned('100.00', [{ limit: '30.50' }, { limit: '20.00' }]), 4950);
  assert.equal(budgets.unassigned('bad', []), null);
});

test('审批代理：候选人按角色与部门过滤，重叠/连续转代理被拒绝，边界时间可并存', () => {
  const user = (id, unitId, roles) => ({ id, username: 'u' + id, name: '用户' + id, unitId, unitName: '单位', roles, enabled: true });
  const users = [
    user(1, 10, ['department_head']), user(2, 20, ['department_head']),
    user(3, 20, ['finance']), user(4, 10, ['finance']), user(5, 10, ['teacher']),
  ];
  assert.deepEqual(approval.candidates(users, 10, 1).map(item => item.id), [1]);
  assert.deepEqual(approval.candidates(users, 10, 2).map(item => item.id), [3, 4]);
  assert.deepEqual(approval.candidates([{ ...users[0], enabled: false }], 10, 1), []);

  const form = { unitId: 10, stage: 1, userId: 10, agentId: 20, start: '2026-12-29T09:00', end: '2026-12-29T18:00', reason: '出差' };
  const now = '2026-12-29T08:00';
  assert.equal(approval.proxyIssue(form, now, []), '');
  assert.equal(approval.proxyIssue({ ...form, agentId: 10 }, now, []), '本人不能代理自己。');
  assert.equal(approval.proxyIssue({ ...form, end: now }, now, []), '结束时间须晚于当前时间。');
  assert.equal(approval.proxyIssue({ ...form, start: form.end }, now, []), '结束时间须晚于开始时间。');
  const delegate = (overrides) => ({ ...form, id: 1, status: 'active', ...overrides });
  assert.match(approval.proxyIssue(form, now, [delegate({ start: '2026-12-29T10:00', end: '2026-12-29T12:00' })]), /审批人.*已有代理/);
  assert.match(approval.proxyIssue(form, now, [delegate({ userId: 30, start: '2026-12-29T10:00', end: '2026-12-29T12:00' })]), /代理人.*其他代理/);
  assert.match(approval.proxyIssue(form, now, [delegate({ userId: 30, agentId: 10, start: '2026-12-29T10:00', end: '2026-12-29T12:00' })]), /连续转代理/);
  assert.equal(approval.proxyIssue(form, now, [delegate({ start: '2026-12-29T18:00', end: '2026-12-29T20:00' })]), '');
  assert.equal(approval.proxyIssue(form, now, [delegate({ start: '2026-12-29T06:00', end: '2026-12-29T09:00' })]), '');
  assert.equal(approval.proxyIssue(form, now, [delegate({ status: 'revoked' })]), '');
  assert.equal(approval.proxyIssue(form, now, [delegate({ unitId: 20 })]), '');
});

test('报账草稿：金额与材料上传限制', () => {
  for (const amount of ['', '   ']) assert.equal(claims.checkAmount(amount), '');
  for (const amount of ['0.01', '1', '999999999.99', ' 12.50 ']) assert.equal(claims.checkAmount(amount), '');
  for (const amount of ['0', '0.00', '1000000000', '1.234', '-1', 'abc']) assert.match(claims.checkAmount(amount), /金额/);
  const file = (name, size = 100) => ({ name, size });
  assert.equal(claims.checkUpload([file('a.PNG'), file('b.pdf')], 6), '');
  assert.match(claims.checkUpload([file('a.txt')], 0), /上传/);
  assert.match(claims.checkUpload([file('a.png', 0)], 0), /上传/);
  assert.match(claims.checkUpload([file('a.png', 5 * 1024 * 1024 + 1)], 0), /上传/);
  assert.equal(claims.checkUpload([file('a.png', 5 * 1024 * 1024)], 0), '');
  assert.match(claims.checkUpload([file('a.png'), file('b.png')], 7), /最多 8 份/);
});

test('共享进度映射：各业务卡片的进行中状态与终态互斥', () => {
  const cases = {
    food: ['triage', 'rectify', 'verify'],
    claim: ['in_review'], application: ['in_review'], mine: ['in_review'],
    booking: ['pending', 'approved'], leave: ['pending', 'approved', 'closing'],
    repair: ['new', 'assigned', 'checking', 'pricing', 'returned', 'working', 'paused', 'accepting'],
  };
  for (const [kind, states] of Object.entries(cases)) {
    for (const state of states) assert.equal(desk.isInProgress(kind, { state }), true, `${kind}:${state}`);
    for (const state of ['draft', 'completed', 'cancelled', 'rejected', 'closed', 'archived', '']) {
      assert.equal(desk.isInProgress(kind, { state }), false, `${kind}:${state}`);
    }
  }
  // 采购进度映射可能由后续提交新增：存在时校验其占用预算语义，不存在时不能误报进行中。
  if (desk.isInProgress('purchase', { state: 'pending' })) {
    for (const state of ['pending', 'contract', 'review']) assert.equal(desk.isInProgress('purchase', { state }), true, `purchase:${state}`);
    assert.equal(desk.isInProgress('purchase', { state: 'active', heldCents: 0 }), false);
    assert.equal(desk.isInProgress('purchase', { state: 'active', heldCents: 1 }), true);
    // 历史“active”采购单可能没有 heldCents 字段：只有明确为 0 才视为未占用预算而结束。
    assert.equal(desk.isInProgress('purchase', { state: 'active' }), true);
  } else {
    assert.equal(desk.isInProgress('purchase', { state: 'active', heldCents: 1 }), false);
  }
  assert.equal(desk.isInProgress('unknown', { state: 'pending' }), false);
});
