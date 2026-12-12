#!/usr/bin/env node
// Enforces ADR-001: Tantular Coder ships with zero third-party dependencies.
// Fails if package.json declares any dependency field, or if node_modules/ or a lockfile with packages exists.
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const problems = [];
for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'bundleDependencies', 'bundledDependencies']) {
  if (pkg[field] && Object.keys(pkg[field]).length > 0) problems.push(`package.json declares ${field}`);
}
if (existsSync(path.join(root, 'node_modules'))) problems.push('node_modules/ exists');
const lock = path.join(root, 'package-lock.json');
if (existsSync(lock)) {
  const pkgs = JSON.parse(readFileSync(lock, 'utf8')).packages ?? {};
  if (Object.keys(pkgs).some((k) => k !== '')) problems.push('package-lock.json lists packages');
}
if (problems.length) {
  console.error('zero-dependency check FAILED:\n  - ' + problems.join('\n  - '));
  process.exit(1);
}
console.log('zero-dependency check OK');
