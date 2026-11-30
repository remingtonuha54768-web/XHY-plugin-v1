// Native isolated domain plugin worker for "person@2.0.0" (zero legacy CLI dependencies).
import * as hDetail from './handlers/person-detail/worker.mjs';
import * as hFields from './handlers/person-fields/worker.mjs';
import * as hRead from './handlers/person-read/worker.mjs';
import * as hPhotos from './handlers/person-photos/worker.mjs';

async function opDetail(input, config, context) { return hDetail.detail(input, config, context); }
async function opFieldsList(input, config, context) { return hFields.fields(input, config, context); }
async function opList(input, config, context) { return hRead.list(input, config, context); }
async function opPhotosPreview(input, config, context) { return hPhotos.preview(input, config, context); }
async function opPhotosUpload(input, config, context) { return hPhotos.upload(input, config, context); }
async function opPhotosVerify(input, config, context) { return hPhotos.verify(input, config, context); }

export {
  opDetail as "detail",
  opFieldsList as "fields.list",
  opList as "list",
  opPhotosPreview as "photos.preview",
  opPhotosUpload as "photos.upload",
  opPhotosVerify as "photos.verify",
};
