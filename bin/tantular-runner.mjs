#!/usr/bin/env node
// Command helper of the coding agent, started by bin/tantular. It ends when the agent does.
import { serveCommands } from '../src/agent/runner.mjs';

const [workspace, dir, node] = process.argv.slice(2);
const agent = process.ppid;
process.on('SIGINT', () => {}); // Ctrl-C is for the agent, which cancels the running command
await serveCommands({ workspace, dir, node, stopped: () => process.ppid !== agent });
