import fs from 'node:fs';
import path from 'node:path';
import { root, mutate } from './helpers.mjs';
import { fixture as workflowFixture, directInputs } from './workflow-fixture.mjs';
import { checkPython } from '../scripts/python-lock.mjs';

export const extension = (id, mode = 'required', needs = [], properties = { engine: { literal: 'NODE' } }, inputs = directInputs) =>
  ({ id, select: { extension: 'synthetic.decorate/v1', mode, properties: structuredClone(properties) }, needs, inputs: structuredClone(inputs) });
export async function fixture(t, specs = [{ language: 'node' }, { language: 'python' }], configs = {}) {
  const f = await workflowFixture(t, configs);
  for (const [index, spec] of specs.entries()) {
    const directory = path.join(f.cwd, 'extension-' + index);
    fs.cpSync(path.join(root, 'examples/extensions', spec.language), directory, { recursive: true, force: false, errorOnExist: true });
    const id = spec.id || 'synthetic.extension-' + spec.language;
    mutate(directory, m => {
      m.id = id;
      if (spec.match) m.contributes[0].match = spec.match;
      if (spec.priority !== undefined) m.contributes[0].priority = spec.priority;
      if (spec.timeoutMs) m.limits.timeoutMs = spec.timeoutMs;
      spec.manifest?.(m);
    });
    spec.files?.(directory);
    f.store.install(directory, spec.language === 'python' ? { executable: checkPython().executable } : {});
    f.profile.modules.push({ id, version: '1.0.0', config: spec.config || {} });
  }
  fs.writeFileSync(f.profileFile, JSON.stringify(f.profile));
  return f;
}
