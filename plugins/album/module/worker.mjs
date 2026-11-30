// Native isolated domain plugin worker for "album@2.0.0" (zero legacy CLI dependencies).
import * as hDetail from './handlers/album-detail/worker.mjs';
import * as hList from './handlers/album-list/worker.mjs';
import * as hPublish from './handlers/album-publish/worker.mjs';
import * as hUnpublish from './handlers/album-unpublish/worker.mjs';
import * as hCreate from './handlers/album-write/worker.mjs';

export async function detail(input, config, context) { return hDetail.detail(input, config, context); }
export async function list(input, config, context) { return hList.list(input, config, context); }
export async function publish(input, config, context) { return hPublish.publish(input, config, context); }
export async function unpublish(input, config, context) { return hUnpublish.unpublish(input, config, context); }
export async function create(input, config, context) { return hCreate.create(input, config, context); }
