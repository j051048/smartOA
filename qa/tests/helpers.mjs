import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const SKIP_DIRS = new Set(['node_modules', 'dist', 'target', '.local', '.git', '__pycache__', '.pytest_cache', '.test-artifacts']);

export function read(relativePath) {
  return readFileSync(join(ROOT, relativePath), 'utf8');
}

export function json(relativePath) {
  return JSON.parse(read(relativePath));
}

export async function importApp(relativePath) {
  return import(pathToFileURL(join(ROOT, relativePath)).href);
}

export function walk(relativeDir, options = {}) {
  const { extensions = null, skip = SKIP_DIRS } = options;
  const output = [];
  const visit = directory => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!skip.has(entry.name)) visit(join(directory, entry.name));
      } else if (entry.isFile()) {
        const extension = extname(entry.name).toLowerCase();
        if (!extensions || extensions.includes(extension)) output.push(join(directory, entry.name));
      }
    }
  };
  visit(join(ROOT, relativeDir));
  return output.sort();
}

export function relativePath(file) {
  return relative(ROOT, file).split(sep).join('/');
}

export function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

export function vendorDigest(relativeDir) {
  const base = join(ROOT, relativeDir);
  const files = [];
  const visit = directory => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const full = join(directory, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.isFile()) files.push(full);
    }
  };
  visit(base);
  const names = files.map(file => relative(base, file).split(sep).join('/')).sort();
  const digest = createHash('sha256');
  for (const name of names) digest.update(name, 'utf8').update(Buffer.from([0])).update(createHash('sha256').update(readFileSync(join(base, name))).digest());
  return { count: names.length, digest: digest.digest('hex') };
}

export function seeded(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

export { existsSync, join, readFileSync, statSync };
