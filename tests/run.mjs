#!/usr/bin/env node
// Runs every scenario in web/js/scenarios.js against the current rulebook.
// Usage: node tests/run.mjs [--verbose] [--only <id>]
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const require = createRequire(import.meta.url);
const R = require(path.join(root, 'web/js/rulesmd.js'));
require(path.join(root, 'web/js/slots.js'));
require(path.join(root, 'web/js/engine.js'));
const T = require(path.join(root, 'web/js/testrunner.js'));
const scenarios = require(path.join(root, 'web/js/scenarios.js'));

const args = process.argv.slice(2);
const verbose = args.includes('--verbose');
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : null;

const md = readFileSync(path.join(root, 'rules/wangoz-ev-rules.md'), 'utf8');
const cfg = R.parseConfig(md);
const drift = R.checkSync(md, cfg.values);
if (drift.length) {
  console.log(`⚠  ${drift.length} tagged value(s) in the prose don't match §2:`);
  drift.forEach((d) => console.log(`   line ${d.line}: ${d.key} shows "${d.inner}", expected "${d.expected}"`));
}

let pass = 0;
const list = only ? scenarios.filter((s) => s.id === only) : scenarios;
for (const s of list) {
  const r = T.runScenario(s, cfg.values);
  if (r.pass) pass++;
  console.log(`${r.pass ? '✔' : '✘'} ${s.id} — ${s.title}`);
  if (!r.pass || verbose) {
    if (r.error) console.log('   error:', r.error);
    r.checks.filter((c) => verbose || !c.pass).forEach((c) => console.log(`   ${c.pass ? ' ' : '!'} ${c.key}: expected ${JSON.stringify(c.expected)}, got ${JSON.stringify(c.actual)}`));
    if (verbose || !r.pass) r.log.forEach((l) => console.log(`      ${l.t} ${l.rule ? '[' + l.rule + '] ' : ''}${l.msg}`));
  }
}
console.log(`\n${pass}/${list.length} passed (rulebook ${cfg.meta.version}, ${Object.keys(cfg.values).length} values)`);
process.exit(pass === list.length ? 0 : 1);
