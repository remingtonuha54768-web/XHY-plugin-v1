// Native isolated domain plugin worker for "cert@2.0.0" (zero legacy CLI dependencies).
import * as hDetail from './handlers/cert-detail/worker.mjs';
import * as hImageClear from './handlers/cert-image-clear/worker.mjs';
import * as hImagesPreview from './handlers/cert-images-preview/worker.mjs';
import * as hImagesUpdate from './handlers/cert-images-update/worker.mjs';
import * as hRecordField from './handlers/cert-record-field/worker.mjs';
import * as hRecordRemove from './handlers/cert-record-remove/worker.mjs';
import * as hRecordStatus from './handlers/cert-record-status/worker.mjs';
import * as hRecords from './handlers/cert-records/worker.mjs';
import * as hRecordsBatchDelete from './handlers/cert-records-batch-delete/worker.mjs';
import * as hRecordsBatchOnline from './handlers/cert-records-batch-online/worker.mjs';
import * as hTemplateCreate from './handlers/cert-template-create/worker.mjs';
import * as hTemplateDefault from './handlers/cert-template-default/worker.mjs';
import * as hTemplateDetail from './handlers/cert-template-detail/worker.mjs';
import * as hTemplateFieldRemove from './handlers/cert-template-field-remove/worker.mjs';
import * as hTemplateFieldRequired from './handlers/cert-template-field-required/worker.mjs';
import * as hTemplateFieldSave from './handlers/cert-template-field-save/worker.mjs';
import * as hTemplateFieldUpdate from './handlers/cert-template-field-update/worker.mjs';
import * as hTemplateFields from './handlers/cert-template-fields/worker.mjs';
import * as hTemplatePageAdd from './handlers/cert-template-page-add/worker.mjs';
import * as hTemplatePageRemove from './handlers/cert-template-page-remove/worker.mjs';
import * as hTemplatePageUpdate from './handlers/cert-template-page-update/worker.mjs';
import * as hTemplateRemove from './handlers/cert-template-remove/worker.mjs';
import * as hTemplateUpdate from './handlers/cert-template-update/worker.mjs';
import * as hTemplates from './handlers/cert-templates/worker.mjs';

async function opRecordsDetail(input, config, context) { return hDetail.detail(input, config, context); }
async function opImageClear(input, config, context) { return hImageClear.clear(input, config, context); }
async function opImagesPreview(input, config, context) { return hImagesPreview.preview(input, config, context); }
async function opImagesUpdate(input, config, context) { return hImagesUpdate.update(input, config, context); }
async function opRecordField(input, config, context) { return hRecordField.update(input, config, context); }
async function opRecordStatus(input, config, context) { return hRecordStatus.update(input, config, context); }
async function opRecordsList(input, config, context) { return hRecords.list(input, config, context); }
async function opRecordsBatchDelete(input, config, context) { return hRecordsBatchDelete.remove(input, config, context); }
async function opRecordsBatchOnline(input, config, context) { return hRecordsBatchOnline.update(input, config, context); }
async function opTemplateCreate(input, config, context) { return hTemplateCreate.create(input, config, context); }
async function opTemplateDefault(input, config, context) { return hTemplateDefault.set(input, config, context); }
async function opTemplatesDetail(input, config, context) { return hTemplateDetail.detail(input, config, context); }
async function opTemplateFieldRemove(input, config, context) { return hTemplateFieldRemove.remove(input, config, context); }
async function opTemplateFieldRequired(input, config, context) { return hTemplateFieldRequired.update(input, config, context); }
async function opTemplateFieldSave(input, config, context) { return hTemplateFieldSave.create(input, config, context); }
async function opTemplateFieldUpdate(input, config, context) { return hTemplateFieldUpdate.update(input, config, context); }
async function opTemplateFieldsInspect(input, config, context) { return hTemplateFields.inspect(input, config, context); }
async function opTemplatePageAdd(input, config, context) { return hTemplatePageAdd.add(input, config, context); }
async function opTemplatePageRemove(input, config, context) { return hTemplatePageRemove.remove(input, config, context); }
async function opTemplatePageUpdate(input, config, context) { return hTemplatePageUpdate.update(input, config, context); }
async function opTemplateRemove(input, config, context) { return hTemplateRemove.remove(input, config, context); }
async function opTemplateUpdate(input, config, context) { return hTemplateUpdate.update(input, config, context); }
async function opTemplatesList(input, config, context) { return hTemplates.list(input, config, context); }
async function opRecordsRemove(input, config, context) { return hRecordRemove.remove(input, config, context); }

export {
  opRecordsDetail as "records.detail",
  opImageClear as "records.image.clear",
  opImagesPreview as "images.preview",
  opImagesUpdate as "images.update",
  opRecordField as "records.field.update",
  opRecordStatus as "records.status.update",
  opRecordsList as "records.list",
  opRecordsBatchDelete as "records.batch.delete",
  opRecordsBatchOnline as "records.batch.online",
  opTemplateCreate as "template.create",
  opTemplateDefault as "template.default",
  opTemplatesDetail as "templates.detail",
  opTemplateFieldRemove as "template.field.remove",
  opTemplateFieldRequired as "template.field.required",
  opTemplateFieldSave as "template.field.save",
  opTemplateFieldUpdate as "template.field.update",
  opTemplateFieldsInspect as "template.fields.inspect",
  opTemplatePageAdd as "template.page.add",
  opTemplatePageRemove as "template.page.remove",
  opTemplatePageUpdate as "template.page.update",
  opTemplateRemove as "template.remove",
  opTemplateUpdate as "template.update",
  opTemplatesList as "templates.list",
  opRecordsRemove as "records.remove",
};
