#!/usr/bin/env node
'use strict';
const path = require('node:path');
const { createDomainCli } = require('../../packages/core/domain-cli.cjs');

const cli = createDomainCli({
  moduleDir: path.join(__dirname, 'module'), title: '已核验只读试点', cliName: 'plugins/verified-read/cli.cjs',
});
if (require.main === module) {
  Promise.resolve().then(() => cli.main()).then(value => console.log(JSON.stringify(value, null, 2))).catch(error => {
    console.error(error.message);
    process.exitCode = error.exitCode || 1;
  });
}
module.exports = cli;
