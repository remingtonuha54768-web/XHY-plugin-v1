import fs from 'node:fs';
import path from 'node:path';
import { createPlatformHost } from '../../packages/composition/host.js';
import { publicError } from '../../packages/protocol/errors.js';
function planUsesSimulation(directory) {
    if (!directory)
        return false;
    try {
        const raw = fs.readFileSync(path.join(directory, 'plan.json'), 'utf8');
        return /"simulation"\s*:\s*\{|"kind"\s*:\s*"synthetic-read"/.test(raw);
    }
    catch {
        return false;
    }
}
if (planUsesSimulation(process.argv[2])) {
    await import('../../packages/testkit/fake-transport.js');
}
const host = await createPlatformHost([
    { id: 'task-supervisor', url: new URL('../../packages/supervisor/provider.js', import.meta.url).href },
    { id: 'service-broker', url: new URL('../../packages/services/provider.js', import.meta.url).href },
]);
try {
    await host.load('service-broker');
    await host.load('task-supervisor');
    await host.ctx.get('taskSupervisor').run(process.argv[2]);
}
catch (error) {
    // This inherited diagnostic handle may survive a directory ACL failure. It is never a success/cleanup receipt.
    try {
        process.stderr.write(JSON.stringify({ taskSupervisor: 'failed', error: publicError(error) }) + '\n');
    }
    catch { }
    process.exitCode = 1;
}
finally {
    await host.close();
}
