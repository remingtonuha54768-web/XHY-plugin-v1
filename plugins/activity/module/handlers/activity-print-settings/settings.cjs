'use strict';

const settingFields = ['showMobile', 'showRoom', 'canEditPrintInfo', 'printUnitPrice', 'feeName'];

function selectSettings(value) {
  return Object.fromEntries(settingFields.map(key => [key, value[key]]));
}

function decimalKey(value) {
  if (value === '') return '';
  const text = String(value);
  const match = /^(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(text);
  if (!match || match[0] !== text || !(match[1] + (match[2] ?? ''))) throw Error('打印单价格式无效');
  const [, integer, fraction = '', exponent = '0'] = match;
  const significant = (integer + fraction).replace(/^0+/, '');
  if (!significant) return '0';
  const digits = significant.replace(/0+$/, '');
  return digits + 'e' + (Number(exponent) - fraction.length + significant.length - digits.length);
}

function changedFields(before, after) {
  return settingFields.filter(key => key === 'printUnitPrice'
    ? decimalKey(before[key]) !== decimalKey(after[key])
    : before[key] !== after[key]);
}

function cardLayoutSummary(layout) {
  if (layout === null) return {configured: false, itemCount: 0};
  if (!Array.isArray(layout?.items) || layout.items.some(item => !item || typeof item !== 'object' || Array.isArray(item))) {
    throw Error('胸卡打印布局缺少有效的 items 数组');
  }
  return {configured: true, itemCount: layout.items.length};
}

module.exports = {settingFields, selectSettings, changedFields, cardLayoutSummary};
