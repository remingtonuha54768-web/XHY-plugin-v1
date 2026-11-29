import { runSimulation } from '../../packages/testkit/fake-service.js';
try {
    await runSimulation(process.argv[2]);
}
catch {
    process.exitCode = 1;
}
