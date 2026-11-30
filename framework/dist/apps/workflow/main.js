import fs from 'node:fs';
import path from 'node:path';
import { createPlatformHost } from '../../packages/composition/host.js';
import { publicError } from '../../packages/protocol/errors.js';
function workflowUsesSimulation(directory) {
    if (!directory)
        return false;
    try {
        const raw = fs.readFileSync(path.join(directory, 'workflow-plan.json'), 'utf8');
        return /"simulation"\s*:\s*\{|"kind"\s*:\s*"synthetic-read"/.test(raw);
    }
    catch {
        return false;
    }
}
if (workflowUsesSimulation(process.argv[2])) {
    await import('../../packages/testkit/fake-transport.js');
}
const host = await createPlatformHost([
    { id: 'workflow-engine', url: new URL('../../packages/workflow/provider.js', import.meta.url).href },
]);
try {
    await host.load('workflow-engine');
    await host.ctx.get('workflowEngine').run(process.argv[2], process.argv[3]);
}
catch (error) {
    try {
        process.stderr.write(JSON.stringify({ workflow: 'failed', error: publicError(error) }) + '\n');
    }
    catch { }
    process.exitCode = 1;
}
finally {
    await host.close();
}
