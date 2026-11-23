#!/usr/bin/env node
// Builds one self-contained HTML file (no server needed) with the rulebook embedded.
// Usage: node tools/bundle.mjs [out.html]   (default: dist/wangoz-ev-simulator.html)
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.resolve(root, process.argv[2] || 'dist/wangoz-ev-simulator.html');
const web = (p) => readFileSync(path.join(root, 'web', p), 'utf8');
const noClose = (s) => s.replace(/<\/script/gi, '<\\/script');

let html = web('index.html');
html = html.replace(/<link rel="stylesheet" href="([^"]+)">/g, (m, href) => `<style>\n${web(href)}\n</style>`);
html = html.replace(/<script src="([^"]+)"><\/script>/g, (m, src) => `<script>\n${noClose(web(src))}\n</script>`);
const md = readFileSync(path.join(root, 'rules/wangoz-ev-rules.md'), 'utf8');
html = html.replace('<!-- EMBEDDED-RULES -->', `<script type="text/plain" id="embedded-rules">\n${noClose(md)}\n</script>`);
mkdirSync(path.dirname(out), { recursive: true });
writeFileSync(out, html);
console.log(`wrote ${path.relative(root, out)} (${(html.length / 1024).toFixed(0)} KB)`);
