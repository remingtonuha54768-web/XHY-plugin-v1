'use strict';
const {error} = require('./common.cjs');
const names = ['容器','首页轮播','公告列表','文字列表','图文列表','图文轮播列表','文字超链接','图片超链接','会刊','广告图片','视图轮播','工具条','滚动公告',null,'风采轮播','分支机构','瀑布流','分组链接','广告轮播','富文本','栏目板块','个人风采','单位风采','图片拼图','卡片轮播','单位展示','数据图表','栏目文章平铺','图文混合列表','栏目列表'];
const articles = new Set([2,3,4,5,10,12,14,16,24,27,28,29]);
const createTypes=require('../../../contracts/protocols/site-module-create.v1.json').supportedShowTypes;
const updateTypes=require('../../../contracts/protocols/site-module-save.v1.json').supportedShowTypes;
function capabilities(showType) {
  if (showType !== undefined && (!Number.isInteger(showType) || !names[showType])) throw error('INVALID_INPUT','未知 showType');
  return {
    schemaVersion:'site-capabilities/v2', writeToolAvailable:showType===undefined||createTypes.includes(showType)||updateTypes.includes(showType),
    execution:{entry:'site-cli.cjs',capabilityId:'site.build',runtimeFormat:'site-run/v2',createShowTypes:createTypes,updateShowTypes:updateTypes,preview:'plan/prepare offline; apply/resume without --submit only verify',limitations:['not an all-types writer','compilePlan may block missing contracts or incomplete settings','knowledge entries do not imply upload or visual acceptance']},
    evidencePolicy:'历史配置被接受不等于所有样式、真实数据及交互通过；前端菜单不构成服务端白名单。',
    modules:names.flatMap((name,type) => !name || (showType !== undefined && type !== showType) ? [] : [{
      showType:type,name,implementation:createTypes.includes(type)||updateTypes.includes(type)?'site-build-v2':'knowledge-only',plannedFirstRelease:[0,3,4,5,19].includes(type),
      writeToolAvailable:createTypes.includes(type)||updateTypes.includes(type),operations:{create:createTypes.includes(type),update:updateTypes.includes(type),status:createTypes.includes(type)||updateTypes.includes(type),delete:createTypes.includes(type)||updateTypes.includes(type),constraints:'existing operations require verified instance and explicit plan; no cross-parent move or field removal'},
      source:type===0?'child-modules':type===1?'association-home-slides':type===19?'html-css':articles.has(type)?'article-category':'type-specific',
      needs:type===19?['contentFile','style-scope','motion-evidence']:articles.has(type)?['live-categorySn','content-availability']:type===0?['child-bindings']:['live-data-or-resource-contract'],
      evidence:{level:'historical-single-site',date:'2026-10-24',allVariantsVerified:false},
      notes:type===0?['菜单提供 3/7/9/10/19；另有类型6在容器内成功的样本，不推广到全部类型']:type===1?['轮播条目按协会共享；读取使用分页，不传 siteId']:type===4?['同栏目对照：缺 articleGroupStyle 为空态，1 有内容；不是接口必填规则']:type===27?['父栏目样本省略样式也有内容，不强制 articleGroupStyle=2']:type===19?['CSS 动效可作为视觉层；SVG内联、动画与文件上传分开验证']:[]
    }]),
    saveSemantics:{global:'complete-known-writable-fields',head:'complete-known-writable-fields',foot:'complete-known-writable-fields; custom HTML requires bound fullInput asset',navigation:'whole-tree from live categories',module:'complete-settings for registered update types; field removal unsupported'},
    gaps:['其他模块类型和字段删除语义','任意排序/移动及原子条件更新契约','平台 DOM 稳定定位','SVG 各机制及上传权限范围'],
    references:['docs/协会官网智能搭建设计.md','首页模块-接口说明.md','skills/association-homepage/references/api.md']
  };
}
module.exports = {capabilities};
