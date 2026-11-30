#!/usr/bin/env node
'use strict';
const path = require('node:path');
const { createDomainCli } = require('../../packages/core/domain-cli.cjs');
const cli = createDomainCli({ moduleDir: path.join(__dirname, 'module'), title: "问卷调查域插件", cliName: 'plugins/questionnaire/cli.cjs' });
if (require.main === module) Promise.resolve().then(() => cli.main()).then(v => console.log(JSON.stringify(v, null, 2))).catch(e => { console.error(e.message); process.exitCode = e.exitCode || 1; });
module.exports = cli;
