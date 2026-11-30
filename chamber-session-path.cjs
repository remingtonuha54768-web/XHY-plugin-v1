'use strict';
const path=require('node:path'),os=require('node:os');
function chamberSessionDirectory(env=process.env){return path.join(env.LOCALAPPDATA||path.join(os.homedir(),'AppData','Local'),'XiehuiyiAdminTools','chamber-sessions');}
module.exports={chamberSessionDirectory};
