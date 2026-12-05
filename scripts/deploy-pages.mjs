// Build the standalone (in-browser) version and publish it to the gh-pages branch of `origin`.
// Usage: npm run deploy:pages
import { execSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const run = (cmd, opts = {}) => execSync(cmd, { stdio: 'inherit', ...opts });
const read = (cmd) => execSync(cmd).toString().trim();

const out = join(process.cwd(), 'dist', 'pages');
run('npx vite build --mode pages');
writeFileSync(join(out, '.nojekyll'), '');

const remote = read('git remote get-url origin');
const name = read('git config user.name');
const email = read('git config user.email');
const sha = read('git rev-parse --short HEAD');

rmSync(join(out, '.git'), { recursive: true, force: true });
const git = (args) => run(`git ${args}`, { cwd: out });
git('init -q -b gh-pages');
git('add -A');
git(`-c user.name="${name}" -c user.email="${email}" commit -q -m "Deploy ${sha} to GitHub Pages"`);
git(`push -f "${remote}" gh-pages`);
rmSync(join(out, '.git'), { recursive: true, force: true });
console.log('\nDeployed to the gh-pages branch.');
