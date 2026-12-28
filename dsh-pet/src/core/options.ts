export const styles = ['原设','活泼','傲娇','温柔','高冷','呆萌'] as const;
export const outputs = {auto:'沿用原设置',motion:'仅动作',text:'仅文字',audio:'仅语音',both:'文字和语音'};
export const rotations = {off:'不轮换',start:'每次启动',day:'每天一次'};
export type Position = {x:number;y:number};
export type Preset = {name:string; roles:[string,string,string]; points:Position[]};
export const validId = (v:unknown): v is string => typeof v==='string' && /^[a-z0-9][a-z0-9-]{0,31}$/.test(v) && !Object.prototype.hasOwnProperty.call(Object.prototype,v);
const str = (v:unknown,n:number) => typeof v==='string'?v.slice(0,n):'';
const num = (v:unknown,min:number,max:number,def:number) => typeof v==='number' && Number.isFinite(v)?Math.max(min,Math.min(max,Math.round(v))):def;
function one<T extends object>(o:T,v:unknown,d:keyof T):keyof T {return typeof v==='string' && Object.prototype.hasOwnProperty.call(o,v)?v as keyof T:d;}
function record(v:unknown):Record<string,unknown>{return v && typeof v==='object' && !Array.isArray(v)?v as Record<string,unknown>:{};}
export function profile(raw?:unknown){
  const p=record(raw);
  return {style:styles.find(s=>s===p.style)??styles[0],persona:str(p.persona,500),address:str(p.address,24),voice:str(p.voice,100),size:p.size?num(p.size,20,100,0):0,frequency:num(p.frequency,0,300,100)};
}
export function options(raw?:unknown){
  const o=record(raw);
  const profiles:Record<string,ReturnType<typeof profile>>=Object.create(null);
  for(const [id,p] of Object.entries(record(o.profiles)).slice(0,64)) if(validId(id)) profiles[id]=profile(p);
  const presets:Preset[]=[];
  for(const item of Array.isArray(o.presets)?o.presets.slice(0,12):[]){
    const p=record(item);
    if(!Array.isArray(p.roles)||!validId(p.roles[0])) continue;
    const [a,b,c]=p.roles;
    const points=(Array.isArray(p.points)?p.points:[]).slice(0,3).map(v=>({x:num(v?.x,0,8192,0),y:num(v?.y,0,8192,0)}));
    presets.push({name:str(p.name,30)||'我的组合',roles:[a,validId(b)?b:'',validId(c)?c:''],points});
  }
  return {profiles,presets,rotation:one(rotations,o.rotation,'off'),output:one(outputs,o.output,'auto'),
    adaptive:o.adaptive!==false,deepSleep:o.deepSleep!==false,diagnostics:o.diagnostics===true,
    greeting:o.greeting===true,banter:o.banter===true,walk:o.walk===true,dragEffect:o.dragEffect===true,
    preventOverlap:o.preventOverlap===true,lock:o.lock===true,edge:o.edge===true,background:o.background===true,
    shrink:num(o.shrink,0,60,0),opacity:num(o.opacity,20,100,100),tapMs:num(o.tapMs,180,500,250),
    volume:num(o.volume,0,100,100),budget:num(o.budget,0,1000,30),bubbleSize:num(o.bubbleSize,9,22,12),
    bubbleSeconds:num(o.bubbleSeconds,2,20,5),bubbleOpacity:num(o.bubbleOpacity,20,100,90),
    bubbleColor:typeof o.bubbleColor==='string' && /^#[a-f0-9]{6}$/i.test(o.bubbleColor)?o.bubbleColor:'#252941',
    fallback:o.fallback!==false,lines:str(o.lines,3000),tokens:o.tokens===true,summary:o.summary===true,
    focus:num(o.focus,1,120,25),rest:num(o.rest,1,45,5)};
}
export type Options=ReturnType<typeof options>;
export function cacheBudget(limit:number, count:number,primary:boolean){
  if(count<=1) return limit;
  const total=Math.max(limit+2,count*2);
  const share=Math.floor(total/count);
  return primary?share+total%count:share;
}
export function localDay(offset:number,now=Date.now()){return Math.floor((now-offset*60000)/86400000);}
export function greeting(first:number,gap:number,offset:number,now=Date.now()){
  const d=new Date(now-offset*60000),h=d.getUTCHours(),m=d.getUTCMonth()+1,day=d.getUTCDate();
  const origin=new Date(first*86400000);
  if(first && first<localDay(offset,now) && origin.getUTCMonth()===m-1 && origin.getUTCDate()===day) return '今天是我们相遇的纪念日，真好！';
  const holiday:Record<string,string>={'1-1':'新年快乐，今年也请多关照。','5-1':'劳动节快乐，别忘了放松！','10-1':'国庆快乐，今天要不要歇会儿？','12-25':'圣诞快乐！'};
  return holiday[`${m}-${day}`] || (gap>=3?`有 ${gap} 天没见啦，欢迎回来。`:h<6||h>=23?'夜深啦，注意休息。':h<11?'早安，今天从哪里开始？':h<14?'中午好，记得吃饭呀。':h<18?'下午好，一起专注一会儿吧。':'晚上好，我来陪你收尾。');
}
