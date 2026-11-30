// Native isolated domain plugin worker for "journal@2.0.0" (zero legacy CLI dependencies).
import * as hCategories from './handlers/journal-categories/worker.mjs';
import * as hDelete from './handlers/journal-delete/worker.mjs';
import * as hEdit from './handlers/journal-edit/worker.mjs';
import * as hList from './handlers/journal-list/worker.mjs';
import * as hPublish from './handlers/journal-publish/worker.mjs';

export async function categories(input, config, context) { return hCategories.list(input, config, context); }
export async function remove(input, config, context) { return hDelete.remove(input, config, context); }
export async function edit(input, config, context) { return hEdit.update(input, config, context); }
export async function list(input, config, context) { return hList.list(input, config, context); }
export async function publish(input, config, context) { return hPublish.publish(input, config, context); }
export { remove as "delete" };
