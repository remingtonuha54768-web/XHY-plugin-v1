// Domain plugin worker for "site@2.0.0" (pure native isolated worker, 29 operations: 24 association + 5 super).
import * as h_0 from './handlers/site-footer-bgcolor/worker.mjs';
import * as h_1 from './handlers/site-footer-contact/worker.mjs';
import * as h_2 from './handlers/site-footer-contact-info/worker.mjs';
import * as h_3 from './handlers/site-footer-inspect/worker.mjs';
import * as h_4 from './handlers/site-footer-meta/worker.mjs';
import * as h_5 from './handlers/site-footer-qr/worker.mjs';
import * as h_6 from './handlers/site-footer-qr-images/worker.mjs';
import * as h_7 from './handlers/site-footer-update/worker.mjs';
import * as h_8 from './handlers/site-global-inspect/worker.mjs';
import * as h_9 from './handlers/site-global-update/worker.mjs';
import * as h_10 from './handlers/site-head-bgcolor/worker.mjs';
import * as h_11 from './handlers/site-head-display/worker.mjs';
import * as h_12 from './handlers/site-head-logo/worker.mjs';
import * as h_13 from './handlers/site-head-nav/worker.mjs';
import * as h_14 from './handlers/site-head-style/worker.mjs';
import * as h_15 from './handlers/site-head-update/worker.mjs';
import * as h_16 from './handlers/site-inspect/worker.mjs';
import * as h_17 from './handlers/site-module-create/worker.mjs';
import * as h_18 from './handlers/site-module-online/worker.mjs';
import * as h_19 from './handlers/site-module-remove/worker.mjs';
import * as h_20 from './handlers/site-module-settings/worker.mjs';
import * as h_21 from './handlers/site-module-update/worker.mjs';
import * as h_22 from './handlers/site-nav-update/worker.mjs';
import * as h_23 from './handlers/site-write/worker.mjs';
import * as h_24 from './handlers/site-website-super/worker.mjs';

async function op_0(input, config, context) { return h_0.update(input, config, context); }
async function op_1(input, config, context) { return h_1.update(input, config, context); }
async function op_2(input, config, context) { return h_2.update(input, config, context); }
async function op_3(input, config, context) { return h_3.inspect(input, config, context); }
async function op_4(input, config, context) { return h_4.update(input, config, context); }
async function op_5(input, config, context) { return h_5.update(input, config, context); }
async function op_6(input, config, context) { return h_6.update(input, config, context); }
async function op_7(input, config, context) { return h_7.update(input, config, context); }
async function op_8(input, config, context) { return h_8.inspect(input, config, context); }
async function op_9(input, config, context) { return h_9.update(input, config, context); }
async function op_10(input, config, context) { return h_10.update(input, config, context); }
async function op_11(input, config, context) { return h_11.update(input, config, context); }
async function op_12(input, config, context) { return h_12.update(input, config, context); }
async function op_13(input, config, context) { return h_13.update(input, config, context); }
async function op_14(input, config, context) { return h_14.update(input, config, context); }
async function op_15(input, config, context) { return h_15.update(input, config, context); }
async function op_16(input, config, context) { return h_16.inspect(input, config, context); }
async function op_17(input, config, context) { return h_17.create(input, config, context); }
async function op_18(input, config, context) { return h_18.update(input, config, context); }
async function op_19(input, config, context) { return h_19.remove(input, config, context); }
async function op_20(input, config, context) { return h_20.update(input, config, context); }
async function op_21(input, config, context) { return h_21.update(input, config, context); }
async function op_22(input, config, context) { return h_22.update(input, config, context); }
async function op_23(input, config, context) { return h_23.build(input, config, context); }
async function op_24(input, config, context) { return h_24.list(input, config, context); }
async function op_25(input, config, context) { return h_24.getBaiduCode(input, config, context); }
async function op_26(input, config, context) { return h_24.updateConfig(input, config, context); }
async function op_27(input, config, context) { return h_24.deploySsl(input, config, context); }
async function op_28(input, config, context) { return h_24.verifySsl(input, config, context); }

export {
  op_0 as 'footer.bgcolor',
  op_1 as 'footer.contact',
  op_2 as 'footer.contact-info',
  op_3 as 'footer.inspect',
  op_4 as 'footer.meta',
  op_5 as 'footer.qr',
  op_6 as 'footer.qr-images',
  op_7 as 'footer.update',
  op_8 as 'global.inspect',
  op_9 as 'global.update',
  op_10 as 'head.bgcolor',
  op_11 as 'head.display',
  op_12 as 'head.logo',
  op_13 as 'head.nav',
  op_14 as 'head.style',
  op_15 as 'head.update',
  op_16 as 'inspect',
  op_17 as 'module.create',
  op_18 as 'module.online',
  op_19 as 'module.remove',
  op_20 as 'module.settings',
  op_21 as 'module.update',
  op_22 as 'nav.update',
  op_23 as 'build',
  op_24 as 'website.list',
  op_25 as 'website.baidu-code.get',
  op_26 as 'website.config.update',
  op_27 as 'website.ssl.deploy',
  op_28 as 'website.ssl.verify',
};
