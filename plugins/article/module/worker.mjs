// Native isolated domain plugin worker for "article@2.0.0" (zero legacy CLI dependencies).
import * as hBodyEdit from './handlers/article-body-edit/worker.mjs';
import * as hBodyUpload from './handlers/article-body-upload/worker.mjs';
import * as hCategories from './handlers/article-categories/worker.mjs';
import * as hCategoryCreate from './handlers/article-category-create/worker.mjs';
import * as hCategoryOnline from './handlers/article-category-online/worker.mjs';
import * as hCategoryRemove from './handlers/article-category-remove/worker.mjs';
import * as hCategorySettings from './handlers/article-category-settings/worker.mjs';
import * as hCategorySort from './handlers/article-category-sort/worker.mjs';
import * as hCategoryUpdate from './handlers/article-category-update/worker.mjs';
import * as hCopy from './handlers/article-copy/worker.mjs';
import * as hDelete from './handlers/article-delete/worker.mjs';
import * as hDetail from './handlers/article-detail/worker.mjs';
import * as hDraftCreate from './handlers/article-draft-create/worker.mjs';
import * as hDraftsCreate from './handlers/article-drafts-create/worker.mjs';
import * as hEdit from './handlers/article-edit/worker.mjs';
import * as hList from './handlers/article-list/worker.mjs';
import * as hNewsExport from './handlers/article-news-export/worker.mjs';
import * as hPublish from './handlers/article-publish/worker.mjs';
import * as hSchedulesCancel from './handlers/article-schedules-cancel/worker.mjs';
import * as hSchedulesCreate from './handlers/article-schedules-create/worker.mjs';
import * as hMigrate from './handlers/article-write/worker.mjs';

async function opBodyEdit(input, config, context) { return hBodyEdit.edit(input, config, context); }
async function opBodyUpload(input, config, context) { return hBodyUpload.upload(input, config, context); }
async function opCategories(input, config, context) { return hCategories.categories(input, config, context); }
async function opCategoryCreate(input, config, context) { return hCategoryCreate.create(input, config, context); }
async function opCategoryOnline(input, config, context) { return hCategoryOnline.state(input, config, context); }
async function opCategoryRemove(input, config, context) { return hCategoryRemove.remove(input, config, context); }
async function opCategorySettings(input, config, context) { return hCategorySettings.settings(input, config, context); }
async function opCategorySort(input, config, context) { return hCategorySort.sort(input, config, context); }
async function opCategoryUpdate(input, config, context) { return hCategoryUpdate.update(input, config, context); }
async function opCopy(input, config, context) { return hCopy.copy(input, config, context); }
async function opDelete(input, config, context) { return hDelete.remove(input, config, context); }
async function opDetail(input, config, context) { return hDetail.detail(input, config, context); }
async function opDraftCreate(input, config, context) { return hDraftCreate.create(input, config, context); }
async function opDraftsCreate(input, config, context) { return hDraftsCreate.create(input, config, context); }
async function opEdit(input, config, context) { return hEdit.edit(input, config, context); }
async function opList(input, config, context) { return hList.list(input, config, context); }
async function opNewsExport(input, config, context) { return hNewsExport.run(input, config, context); }
async function opPublish(input, config, context) { return hPublish.publish(input, config, context); }
async function opSchedulesCancel(input, config, context) { return hSchedulesCancel.cancel(input, config, context); }
async function opSchedulesCreate(input, config, context) { return hSchedulesCreate.schedule(input, config, context); }
async function opMigrate(input, config, context) { return hMigrate.migrate(input, config, context); }

export {
  opBodyEdit as "body.edit",
  opBodyUpload as "body.upload",
  opCategories as "categories",
  opCategoryCreate as "category.create",
  opCategoryOnline as "category.online",
  opCategoryRemove as "category.remove",
  opCategorySettings as "category.settings",
  opCategorySort as "category.sort",
  opCategoryUpdate as "category.update",
  opCopy as "copy",
  opDelete as "delete",
  opDetail as "detail",
  opDraftCreate as "draft.create",
  opDraftsCreate as "drafts.create",
  opEdit as "edit",
  opList as "list",
  opNewsExport as "news.export",
  opPublish as "publish",
  opSchedulesCancel as "schedules.cancel",
  opSchedulesCreate as "schedules.create",
  opMigrate as "migrate",
};
