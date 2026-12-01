// Enforces the monorepo dependency direction (docs/ARCHITECTURE_MVP.md):
//   server controllers/DTOs -> contracts/openapi.json -> @papermorning/api-client -> @papermorning/web
// The web app never imports server code; the server never depends on the frontend packages; the
// API client depends on nothing of the repository except the contract. No dependencies.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const rules = [
  { dir: 'apps/web', forbidden: [/@papermorning\/server/, /apps\/server/, /(^|\/)server\/src\//] },
  { dir: 'packages/api-client', forbidden: [/@papermorning\/(server|web)/, /apps\//] },
  {
    dir: 'apps/server',
    forbidden: [/@papermorning\/(web|api-client)/, /apps\/web/, /packages\/api-client/],
  },
];
const sourceFiles = (dir) =>
  readdirSync(dir).flatMap((name) => {
    if (['node_modules', 'dist', 'coverage'].includes(name)) return [];
    const path = join(dir, name);
    return statSync(path).isDirectory()
      ? sourceFiles(path)
      : /\.(m?[jt]sx?)$/.test(name)
        ? [path]
        : [];
  });
const problems = [];
for (const { dir, forbidden } of rules) {
  const base = join(root, dir);
  const manifest = JSON.parse(readFileSync(join(base, 'package.json'), 'utf8'));
  for (const field of ['dependencies', 'devDependencies', 'peerDependencies']) {
    for (const name of Object.keys(manifest[field] ?? {})) {
      if (forbidden.some((re) => re.test(name)))
        problems.push(`${dir}/package.json ${field}: ${name}`);
    }
  }
  for (const file of sourceFiles(base)) {
    const text = readFileSync(file, 'utf8');
    for (const match of text.matchAll(
      /(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"]([^'"]+)['"]/g,
    )) {
      const target = match[1];
      const resolved = target.startsWith('.')
        ? relative(root, resolve(join(file, '..'), target))
        : target;
      if (forbidden.some((re) => re.test(resolved)))
        problems.push(`${relative(root, file)} imports ${target}`);
    }
  }
}
if (problems.length > 0) {
  console.error(`Workspace boundary violations:\n${problems.map((p) => `  ${p}`).join('\n')}`);
  process.exit(1);
}
console.log('Workspace boundaries OK (server -> contract -> api-client -> web)');
