// Canonical nine QA domains, aligned with the enterprise QA capability model.
// Keep this order in the runner, CI matrix, README and QA meta-tests.
export const DOMAINS = Object.freeze([
  {
    id: 'functional',
    title: '功能测试',
    files: ['qa/tests/functional.test.mjs', 'qa/tests/boundary.test.mjs'],
    coverage: '核心业务功能、冒烟、边界与回归',
  },
  {
    id: 'api-integration',
    title: '接口与集成测试',
    files: ['qa/tests/api-integration.test.mjs'],
    coverage: 'OpenAPI 契约、服务白名单、OCR → 风控跨服务数据交互',
  },
  {
    id: 'performance-reliability',
    title: '性能与稳定性测试',
    files: ['qa/tests/performance-reliability.test.mjs'],
    coverage: '吞吐基准、超限拒绝、异常恢复、重入保护、并发隔离',
  },
  {
    id: 'security',
    title: '安全测试',
    files: ['qa/tests/security.test.mjs'],
    coverage: '本机监听、默认拒绝、最小权限、凭据扫描、数据库 TLS',
  },
  {
    id: 'test-automation',
    title: '自动化测试',
    files: ['qa/tests/test-automation.test.mjs'],
    coverage: '统一测试编排器、领域自检、流水线自动化入口',
  },
  {
    id: 'compatibility-specialized',
    title: '兼容性与专项测试',
    files: ['qa/tests/compatibility-specialized.test.mjs'],
    coverage: 'Node/Java/Python 版本兼容、锁文件、编码、移动端与无障碍专项',
  },
  {
    id: 'data-database',
    title: '数据与数据库测试',
    files: ['qa/tests/data-database.test.mjs'],
    coverage: '迁移连续性、表结构完整性、主键/外键/引擎约束、数据规则',
  },
  {
    id: 'continuous-testing',
    title: 'DevOps 与持续测试',
    files: ['qa/tests/continuous-testing.test.mjs'],
    coverage: 'CI 触发、只读权限、质量门禁、依赖快照与测试左移',
  },
  {
    id: 'ai-testing',
    title: 'AI 与智能化测试',
    files: ['qa/tests/ai-testing.test.mjs'],
    coverage: 'OCR 与本地合同规则 Agent 黄金集、防提示注入、AI 边界声明',
  },
]);

export function domainById(id) {
  return DOMAINS.find(domain => domain.id === id);
}
