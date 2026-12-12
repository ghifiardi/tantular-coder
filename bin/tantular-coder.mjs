#!/usr/bin/env node
// Tantular Coder CLI entry point. Thin: argument handling and logic live in src/cli/main.mjs.
// No self re-execution and no child processes: to run under the Node permission model, start Node
// with --permission yourself (see `tantular-coder doctor`).
import { main } from '../src/cli/main.mjs';

const controller = new AbortController();
process.once('SIGINT', () => controller.abort(new Error('interrupted')));
process.once('SIGTERM', () => controller.abort(new Error('terminated')));

const code = await main(process.argv.slice(2), { stdout: process.stdout, stderr: process.stderr, signal: controller.signal });
process.exitCode = code;
