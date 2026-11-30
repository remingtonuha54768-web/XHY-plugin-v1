// Native isolated domain plugin worker for "questionnaire@2.0.0" (zero legacy CLI dependencies).
import * as hExport from './handlers/questionnaire-answer-export/worker.mjs';
import * as hCopy from './handlers/questionnaire-copy/worker.mjs';
import * as hCreate from './handlers/questionnaire-create/worker.mjs';
import * as hDelete from './handlers/questionnaire-delete/worker.mjs';
import * as hDetail from './handlers/questionnaire-detail/worker.mjs';
import * as hRequired from './handlers/questionnaire-field-required/worker.mjs';
import * as hSort from './handlers/questionnaire-field-sort/worker.mjs';
import * as hForm from './handlers/questionnaire-form/worker.mjs';
import * as hList from './handlers/questionnaire-list/worker.mjs';
import * as hPublish from './handlers/questionnaire-publish/worker.mjs';
import * as hQuestions from './handlers/questionnaire-questions/worker.mjs';
import * as hUpdate from './handlers/questionnaire-update/worker.mjs';

async function opExport(input, config, context) { return hExport.run(input, config, context); }
async function opCopy(input, config, context) { return hCopy.copy(input, config, context); }
async function opCreate(input, config, context) { return hCreate.create(input, config, context); }
async function opDelete(input, config, context) { return hDelete.remove(input, config, context); }
async function opDetail(input, config, context) { return hDetail.detail(input, config, context); }
async function opRequired(input, config, context) { return hRequired.update(input, config, context); }
async function opSort(input, config, context) { return hSort.update(input, config, context); }
async function opFormAnswers(input, config, context) { return hForm.answers(input, config, context); }
async function opFormStats(input, config, context) { return hForm.stats(input, config, context); }
async function opFormSave(input, config, context) { return hForm.save(input, config, context); }
async function opList(input, config, context) { return hList.list(input, config, context); }
async function opPublish(input, config, context) { return hPublish.publish(input, config, context); }
async function opQuestions(input, config, context) { return hQuestions.questions(input, config, context); }
async function opUpdate(input, config, context) { return hUpdate.edit(input, config, context); }

export {
  opExport as "answers.export",
  opCopy as "copy",
  opCreate as "create",
  opDelete as "delete",
  opDetail as "detail",
  opRequired as "field.required",
  opSort as "field.sort",
  opFormAnswers as "form.answers",
  opFormStats as "form.stats",
  opFormSave as "form.save",
  opList as "list",
  opPublish as "publish",
  opQuestions as "questions.inspect",
  opUpdate as "update",
};
