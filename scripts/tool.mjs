#!/usr/bin/env node
// Runs a tool a node-openxr package ships, e.g.
//   node scripts/tool.mjs @kirknock/node-openxr-core/tools/probe.js [args...]
// Resolved like an import, so it works from node_modules/ and from a
// workspace's hoisted copy alike. Tools read their flags by name, so the
// specifier staying in process.argv does no harm.
await import(process.argv[2]);
