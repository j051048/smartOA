// Local and CI entry point for the canonical nine-domain QA suite.
// Usage: node --experimental-strip-types qa/run-all.mjs --list
//        node --experimental-strip-types qa/run-all.mjs --domain <domain-id>
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DOMAINS, domainById } from './domains.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function fail(message, code = 2) {
  console.error(message);
  process.exitCode = code;
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--list')) {
    for (const domain of DOMAINS) {
      console.log(`${domain.id}\t${domain.title}\t${domain.files.join(',')}`);
    }
    return;
  }

  const index = args.indexOf('--domain');
  const id = index >= 0 ? args[index + 1] : undefined;
  if (!id) {
    fail(`Missing --domain. Available domains: ${DOMAINS.map(domain => domain.id).join(', ')}`);
    return;
  }
  const domain = domainById(id);
  if (!domain) {
    fail(`Unknown QA domain: ${id}. Available domains: ${DOMAINS.map(domain => domain.id).join(', ')}`);
    return;
  }
  for (const file of domain.files) {
    if (!existsSync(join(ROOT, file))) {
      fail(`QA domain ${id} references missing test file: ${file}`, 1);
      return;
    }
  }
  // The meta-tests invoke this runner from inside `node --test`. Do not leak
  // the parent runner's context, otherwise Node 24+ treats the child as a
  // recursive in-process run and skips executing its test files.
  const env = { ...process.env, QA_DOMAIN: id };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_TEST_CONTEXT_CHILD;
  const result = spawnSync(
    process.execPath,
    ['--experimental-strip-types', '--test', ...domain.files],
    { cwd: ROOT, stdio: 'inherit', env },
  );
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}

main();
