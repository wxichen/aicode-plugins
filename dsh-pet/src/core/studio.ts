import { validId } from './options';

export const duties = {all:'全部工作', model:'模型与思考', files:'阅读、搜索与编辑', build:'命令、浏览器与其他工具'};
export const forms = {dot:'圆点', avatar:'角色头像', capsule:'工作胶囊'};
export function miniBadge(form: keyof typeof forms, size: number) {
  if (form !== 'capsule') return {width:size, height:size};
  const height = Math.max(24, size);
  return {width:height * 2 + 28, height};
}
export const triggers = {start:'任务开始', success:'任务成功', error:'任务失败', idle:'空闲满指定分钟', clock:'每天指定时间', focus:'专注完成', touch:'轻点互动'};
export const effects = {mini:'收起为迷你', expand:'展开', mute:'静音 15 分钟', sleep:'单独睡眠', wake:'唤醒', cheer:'联动回应', combo:'播放连招', rest:'喝水提醒'};
export const mapping = {idle:'待机', click:'点按', thinking:'思考', working:'工具执行', success:'成功', error:'失败', sleep:'睡眠', turn:'转身'};
export const zones = {all:'全屏', left:'左半屏', right:'右半屏', bottom:'下半屏'};
export const menuActions = {headpat:'摸摸头',feed:'喂点心',cheer:'求鼓励',chat:'和我聊天',combo:'播放连招',nap:'单独睡觉',mini:'迷你模式'};
export const actionTags = ['鼓励','开心','思考','休息','招呼'] as const;
export type Trigger = keyof typeof triggers;
export type Rule = {on:Trigger; do:keyof typeof effects; target:number; minutes:number; time:string; enabled:boolean};
export type Step = {name:string; loops:number; delay:number};
export type Moves = {map:Partial<Record<keyof typeof mapping,string>>; steps:Step[]; speed:number; x:number; y:number; zoom:number};
export function newRule(): Rule {return {on:'success',do:'cheer',target:0,minutes:20,time:'23:00',enabled:true};}
export function newMoves(): Moves { return {map:{},steps:[],speed:100,x:0,y:0,zoom:100}; }
const obj = (x:unknown): Record<string,unknown> => x && typeof x==='object' && !Array.isArray(x)?x as Record<string,unknown>:{};
const str = (x:unknown,max=90) => typeof x==='string'?x.trim().slice(0,max):'';
const num = (x:unknown,d:number,min:number,max:number) => typeof x==='number' && Number.isFinite(x)?Math.max(min,Math.min(max,Math.round(x))):d;
const clock = (x:unknown,d:string) => typeof x==='string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(x)?x:d;
function key<T extends object>(o:T,x:unknown,d:keyof T):keyof T {return typeof x==='string' && Object.prototype.hasOwnProperty.call(o,x)?x as keyof T:d;}
export function studio(raw?:unknown) {
  const s=obj(raw);
  const team = [0,1,2].map(i=>{
    const p=obj(Array.isArray(s.team)?s.team[i]:null);
    return {duty:key(duties,p.duty,'all'),zone:key(zones,p.zone,'all'),bed:clock(p.bed,'23:00'),rise:clock(p.rise,'07:00'),schedule:p.schedule===true};
  });
  const rules:Rule[]=[];
  if (Array.isArray(s.rules)) for(const row of s.rules.slice(0,16)) {
    const r=obj(row);
    if(typeof r.on!=='string' || typeof r.do!=='string' || !Object.prototype.hasOwnProperty.call(triggers,r.on) || !Object.prototype.hasOwnProperty.call(effects,r.do))continue;
    rules.push({on:key(triggers,r.on,'success'),do:key(effects,r.do,'cheer'),enabled:r.enabled===true,target:num(r.target,0,-1,2),minutes:num(r.minutes,20,1,240),time:clock(r.time,'23:00')});
  }
  const moves: Record<string,Moves> = Object.create(null);
  for (const [id,raw] of Object.entries(obj(s.moves)).slice(0,48)) {
    if(!validId(id))continue;
    const p=obj(raw), map=obj(p.map), m=newMoves();
    for (const k of Object.keys(mapping) as (keyof typeof mapping)[]) if(str(map[k]))m.map[k]=str(map[k]);
    if(Array.isArray(p.steps)) for(const item of p.steps.slice(0,8)){
      const v=obj(item);if(str(v.name))m.steps.push({name:str(v.name),loops:num(v.loops,1,1,5),delay:num(v.delay,0,0,5000)});
    }
    moves[id]={...m,speed:num(p.speed,100,50,200),x:num(p.x,0,-30,30),y:num(p.y,0,-30,30),zoom:num(p.zoom,100,50,150)};
  }
  const order = Object.keys(menuActions) as (keyof typeof menuActions)[];
  const menu = Array.isArray(s.menu)?Array.from(new Set(s.menu.filter((v):v is keyof typeof menuActions=>order.includes(v)))):order;
  const profiles:Record<string,{provider:string;model:string;tool:string}> = Object.create(null);
  for(const [id,raw] of Object.entries(obj(s.profiles)).slice(0,48)){
    if(!validId(id))continue;
    const p=obj(raw);profiles[id]={provider:str(p.provider,120),model:str(p.model,150),tool:str(p.tool,150)};
  }
  // 旧设置 48–88 是宿主窗口大小；现在单独调节可见徽标，触摸范围仍至少 48 dp。
  const size = typeof s.miniSize === 'number' && s.miniSize >= 48 ? s.miniSize / 2 + 2 : s.miniSize;
  return {team,rules,moves,profiles,menu:menu.length?menu:order, form:key(forms,s.form,'dot'), miniSize:num(size,28,16,40),
    accent:/^#[a-f\d]{6}$/i.test(str(s.accent))?str(s.accent):'#4454bb', smart:s.smart!==false, follow:s.follow===true, gaze:s.gaze===true,
    restore:s.restore===true, alert:s.alert===true, expandDone:s.expandDone===true, breakMin:num(s.breakMin,0,0,180),
    memory:s.memory===true, modelAction:s.modelAction===true, topics:str(s.topics,400), ttl:num(s.ttl,20,5,90),
    workVolume:num(s.workVolume,100,0,100), idleVolume:num(s.idleVolume,100,0,100),
    compact:s.compact===true, autoQuality:s.autoQuality!==false, ram:num(s.ram,32,8,96), typewriter:s.typewriter===true,
    favorites:Array.isArray(s.favorites)?s.favorites.filter((v):v is string=>typeof v==='string'&&v.length<32).slice(0,12):[],
    textSpeed:num(s.textSpeed,100,50,200), multiline:s.multiline===true, textBg:s.textBg===true};
}
export type Studio = ReturnType<typeof studio>;
export function toolGroup(tool:string) {
  return /browser/i.test(tool)?'browser':/image/i.test(tool)?'image':/search|webfetch/i.test(tool)?'search':/read|list/i.test(tool)?'read':/edit|write/i.test(tool)?'write':/bash|terminal/i.test(tool)?'terminal':'other';
}
export const toolLabels = {read:'阅读',write:'编辑',search:'搜索',terminal:'命令',image:'图像',browser:'浏览器',other:'其他'};
export function onDuty(duty:keyof typeof duties, tools:string[]) {
  if(duty==='all')return true;
  if(duty==='model')return tools.length===0;
  return tools.some(t=>(duty==='files')===['read','write','search'].includes(t));
}
export function wallClock(offset:number,now=Date.now()) {return new Date(now-offset*60000).toISOString().slice(11,16);}
export function scheduled(p:Studio['team'][number],time:string) {
  if(!p.schedule || p.bed===p.rise)return false;
  return p.bed<p.rise?time>=p.bed && time<p.rise:time>=p.bed || time<p.rise;
}
export function smartChoice<T extends {name:string;cat:string}>(pool:T[],recent:string[],style:string,energy:number,mood:number,hour:number,roll=Math.random()) {
  const candidates=pool.filter(v=>v.cat==='random' && !recent.includes(v.name));
  const pattern=energy<30||hour>=23||hour<6?/休息|小憩|喝|哈欠|懒腰|睡|悠闲/:mood<40?/安慰|抱|摸|叹气/:mood>=90||style==='活泼'?/跃|开心|雀跃|兴奋|挥|跳|玩/:style==='高冷'?/读|代码|看|思考|专心/:style==='傲娇'?/哼|生气|害羞|委屈/:style==='呆萌'?/萌|呆|冒泡|摸鱼/:/喝|招呼|微笑|悠闲|书/;
  const matches=candidates.filter(i=>pattern.test(i.name));
  const list=matches.length && roll<.65?matches:candidates;
  return list[Math.floor((roll*13%1)*list.length)] ?? null;
}
