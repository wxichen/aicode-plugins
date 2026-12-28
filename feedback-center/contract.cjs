const plugins = {
  'wxichen.dsh-pet':'桌宠', 'wxichen.bohrium-gateway':'Bohrium Gateway',
  'wxichen.guizang-design':'归藏设计', 'wxichen.imbridge':'IM 桥接', 'wxichen.memory':'记忆管理',
  'wxichen.perks':'福利中心', 'wxichen.remote-exec':'远程执行',
  'wxichen.tokens':'密钥管理', 'wxichen.yunget':'云盘'
};
const checks = {
  startup:'启动', page:'设置页渲染', handler:'插件操作', settings:'保存设置', overlay:'创建浮窗',
  frame:'绘制首帧', animation:'播放动作', download:'素材下载', model:'台词模型', tts:'语音合成',
  audio:'语音播放', position:'窗口位置恢复', layout:'界面布局', runtime:'运行时异常', storage:'配置读取', alive:'浮窗存活'
};
const version = /^\d{1,5}\.\d{1,5}\.\d{1,5}(?:-[a-zA-Z0-9.-]{1,20})?$/;
const randomId = /^[a-f0-9]{32}$/;
const known = (map, key) => typeof key === 'string' && Object.prototype.hasOwnProperty.call(map,key);
const exact = (v, fields) => v && typeof v==='object' && !Array.isArray(v) && Object.keys(v).length===fields.length && fields.every(k=>Object.prototype.hasOwnProperty.call(v,k));
const validPlugin = v=>known(plugins,v.plugin) && typeof v.version==='string' && version.test(v.version);
const validPlatform = v=>typeof v.app==='string' && (v.app==='unknown'||version.test(v.app)) && Number.isInteger(v.sdk) && v.sdk>=0 && v.sdk<=99;
function validEvent(v){
  return exact(v,['id','instance','plugin','version','app','sdk','channel','check','ok','count','day']) && validPlugin(v) && validPlatform(v)
    && known(checks,v.check) && ['id','instance'].every(k=>typeof v[k]==='string' && randomId.test(v[k]))
    && (v.channel==='quality'||(v.channel==='error' && v.ok===false)) && typeof v.ok==='boolean'
    && Number.isInteger(v.count) && v.count>0 && v.count<=1000 && Number.isInteger(v.day);
}
function validReport(v){
  return exact(v,['app','sdk','results']) && validPlatform(v) && Array.isArray(v.results) && v.results.length<=Object.keys(checks).length &&
    v.results.every(r=>exact(r,['check','ok']) && known(checks,r.check) && typeof r.ok==='boolean');
}
module.exports={plugins,checks,known,exact,validPlugin,validPlatform,validEvent,validReport,version};
