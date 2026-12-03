#!/usr/bin/env node
// Deploys the STAGING twin (env.staging in wrangler.jsonc) from anywhere, including a Claude cloud session, which
// can't upload Workers static assets (overyondr-website-v1 docs/PLATFORM.md §4). It writes a one-off config from
// env.staging WITHOUT the `assets` block (git-ignored, deleted afterwards), bundles the card's own files into the Worker
// (scripts/bundle.mjs --card; the big email GIF/MP4 redirect to the live card's identical public copies), and runs
// `wrangler deploy` with it. Production is never touched: other name, host and database, checked first.
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { parseJsonc, stagingProblems } from './staging-rules.mjs';

const cfg = parseJsonc(readFileSync('wrangler.jsonc', 'utf8'));
const problems = stagingProblems(cfg);
if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
const { env, assets, routes, d1_databases, vars, $schema, ...base } = cfg;
const out = { ...base, ...env.staging, name: cfg.name + '-staging', build: { command: 'node scripts/bundle.mjs --card', watch_dir: 'public' } };
if (out.name === cfg.name || JSON.stringify(out).includes(cfg.d1_databases[0].database_id)) throw new Error('refusing: looks like production');
const file = 'wrangler.staging.generated.json';
writeFileSync(file, JSON.stringify(out, null, 2));
try {
  execFileSync('npx', ['wrangler', 'deploy', '-c', file], { stdio: 'inherit' });
} finally {
  rmSync(file, { force: true });
  execFileSync('node', ['scripts/bundle.mjs'], { stdio: 'ignore' }); // back to the production bundle (no card files)
}
