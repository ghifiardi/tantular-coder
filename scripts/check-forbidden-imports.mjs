#!/usr/bin/env node
// Enforces ADR-001 / discovery §10 T8 in shipped code (bin/, src/, benchmarks/runner.mjs):
//  - no process-spawning, worker, VM or raw-socket modules, with one exception decided by the owner:
//    child_process in src/agent/runner.mjs, which runs operator-approved commands in the macOS sandbox;
//  - no node:http/https (all network I/O goes through fetch in src/providers/http.mjs);
//  - fetch( only in src/providers/http.mjs (single, guarded egress point);
//  - no eval / new Function.
// Tests (test/) may use child_process and node:http for trusted fixtures (loopback servers, CLI runs).
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FORBIDDEN_MODULES = ['child_process', 'worker_threads', 'vm', 'net', 'dgram', 'cluster', 'http', 'https', 'http2', 'inspector', 'repl', 'wasi'];
/** Exactly one module in exactly one file. */
const MODULE_ALLOWED = new Set(['src/agent/runner.mjs:child_process']);
const FETCH_ALLOWED = new Set(['src/providers/http.mjs']);

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) yield* walk(p);
    else if (/\.(mjs|js|cjs)$/.test(name)) yield p;
  }
}

const targets = [...walk(path.join(root, 'src')), ...walk(path.join(root, 'bin')), path.join(root, 'benchmarks', 'runner.mjs')];
const problems = [];
const modPattern = new RegExp(`(?:from\\s*|import\\s*\\(\\s*|require\\s*\\(\\s*)['"](?:node:)?(${FORBIDDEN_MODULES.join('|')})(?:/[^'"]*)?['"]`, 'g');
for (const file of targets) {
  const rel = path.relative(root, file).split(path.sep).join('/');
  const src = readFileSync(file, 'utf8');
  for (const m of src.matchAll(modPattern)) if (!MODULE_ALLOWED.has(`${rel}:${m[1]}`)) problems.push(`${rel}: imports forbidden module '${m[1]}'`);
  if (/\beval\s*\(/.test(src)) problems.push(`${rel}: uses eval(`);
  if (/new\s+Function\s*\(/.test(src)) problems.push(`${rel}: uses new Function(`);
  if (/\bprocess\.binding\s*\(/.test(src)) problems.push(`${rel}: uses process.binding(`);
  if (!FETCH_ALLOWED.has(rel) && /\bfetch\s*\(/.test(src)) problems.push(`${rel}: calls fetch( outside src/providers/http.mjs`);
}
if (problems.length) {
  console.error('forbidden-import check FAILED:\n  - ' + problems.join('\n  - '));
  process.exit(1);
}
console.log(`forbidden-import check OK (${targets.length} files)`);
