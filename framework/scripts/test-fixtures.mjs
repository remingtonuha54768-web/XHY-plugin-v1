import fs from 'node:fs';
import path from 'node:path';

const sources = {
  'protect.ps1': 'protect.ps1',
  'ssl-test-only.key': 'test-fixtures/ssl-test-only.key',
  'ssl-test-only.pem': 'test-fixtures/ssl-test-only.pem',
};

export function resolveTestFixtures(framework) {
  return Object.fromEntries(Object.entries(sources).map(([name, source]) => {
    const packaged = path.join(framework, 'tests', 'fixtures', name);
    const file = fs.existsSync(packaged) ? packaged : path.resolve(framework, '..', source);
    if (!fs.lstatSync(file).isFile()) throw Error('Test fixture must be a regular file: ' + name);
    return [name, file];
  }));
}
