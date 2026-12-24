#!/usr/bin/env node
// Coding agent entry point. Start it with bin/tantular, which supplies the permission grants.
import { agentMain } from '../src/agent/cli.mjs';

process.exitCode = await agentMain(process.argv.slice(2), { stdin: process.stdin, stdout: process.stdout, stderr: process.stderr });
