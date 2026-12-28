import { hostCall, type PluginArgs } from '@jieapi/plugin-sdk';
import { asleep, bondFor, checkpoint, getSettings, persistState, readString, state, today, runtime, recordEvent, recoveredConfig } from './store';
import { scheduled, wallClock, type Trigger } from '../core/studio';
import { activeSurfaces, currentOverlayId, PET_SURFACES, postOverlay, publishState, publishWorkStatus, type PetSurface } from './overlay';
import { cancelSpeech, present, voiceHealth } from '../speech';
import { greeting, localDay, type Position } from '../core/options';
import { muted, quietNow, visibleSlots } from '../core/settings';

export const work={parallel:0,calls:0,errors:0,input:0,output:0,waiting:0,last:0};
const seen=new Set<string>(),waiting=new Map<string,string>();
export function clearRound(){
  runtime.tools=[];runtime.quiet=false;
  waiting.clear();Object.assign(work,{parallel:0,calls:0,errors:0,input:0,output:0,waiting:0,last:Date.now()});
}
export function finishRun(id:string){
  for(const [key,run] of waiting) if(run===id) waiting.delete(key);
  work.waiting=waiting.size;
}
export async function modelEvent(args:PluginArgs,finished:boolean,inRound:boolean){
  const s=getSettings(),run=readString(args,'runId')||readString(args,'sessionId');
  const key=run+':'+readString(args,'requestId');
  if(seen.has(key) || (!finished && (!inRound || waiting.has(key)))) return;
  if(finished){
    seen.add(key);if(seen.size>1024) seen.delete(seen.values().next().value!);
    for(const field of ['input','output'] as const){
      const n=Number(args[field+'Tokens']);
      if(Number.isSafeInteger(n)&&n>0){today()[field]+=n;if(inRound)work[field]+=n;}
    }
    if (!inRound) { void persistState(); return; }
    waiting.delete(key);
  }else waiting.set(key,run);
  work.waiting=waiting.size;work.last=Date.now();
  Object.assign(runtime,work);
  if (s.pet.enabled && state.runActive && s.workStatusEnabled) await publishState();
  if(!state.runActive||state.toolsActive||!s.pet.enabled||asleep(0)||!s.workStatusEnabled||!s.workDetails||s.workStatus.texts.thinking||!s.slots[0].follow||state.hiddenUntil>Date.now())return;
  const tokens=s.plus.tokens?` · 输入 ${work.input} / 输出 ${work.output}`:'';
  await publishWorkStatus((work.waiting?'模型请求中':'整理回复')+tokens,false,true);
}
export function surfaceFor(args:PluginArgs){
  const surface=PET_SURFACES[Number(args.slot??0)];
  if(!surface)throw new Error('无效槽位');return surface;
}
export async function nap(surface:PetSurface,action:string){
  if(!currentOverlayId(surface))throw new Error('该桌宠未显示');
  const index=PET_SURFACES.indexOf(surface),next=action==='wake'?false:action==='sleep'?true:!asleep(index);
  checkpoint();
  if(state.sleeping){state.sleeping=false;state.naps=visibleSlots(getSettings()).map(Boolean);}
  state.naps[index]=next;
  if (next) cancelSpeech(surface);
  await Promise.all([persistState(),publishState()]);return {ok:true,sleeping:next};
}
let timer:ReturnType<typeof setTimeout>|undefined;
export function stopFocusTimer(){clearTimeout(timer);}
export function resumeFocus(){
  stopFocusTimer();if(!state.focusEnd||!getSettings().pet.enabled)return;
  timer=setTimeout(()=>{
    const s=getSettings();
    if(!s.pet.enabled||!state.focusEnd)return;
    const over=state.resting||Date.now()-state.focusEnd>=s.plus.rest*60000;
    if(!state.resting){today().focus++;recordEvent('完成一次专注');void automate('focus');}
    state.resting=!over;state.focusEnd=over?0:state.focusEnd+s.plus.rest*60000;
    const text=over?'休息结束，准备好再出发。':`专注完成，休息 ${s.plus.rest} 分钟吧。`;
    if(!quietNow(s)&&!runtime.quiet&&!asleep(0)&&!state.hiddenUntil){
      void postOverlay({type:'pet.feedback',text}).catch(()=>{});
      void hostCall('host.notify',{title:'桌宠专注钟',body:text,key:'dsh-focus'}).catch(()=>{});
    }
    void persistState();void publishState();resumeFocus();
  },Math.max(0,state.focusEnd-Date.now()));
}
export async function focus(){
  const s=getSettings();if(!s.pet.enabled)throw new Error('请先开启桌宠');
  state.focusEnd=state.focusEnd?0:Date.now()+s.plus.focus*60000;state.resting=false;
  resumeFocus();await Promise.all([persistState(),publishState()]);return {end:state.focusEnd};
}
export function welcome(){
  const s=getSettings(),offset=s.quietHours.offset,day=localDay(offset);
  if(!s.plus.greeting||asleep(0)||state.greetingDay===day||state.runActive||muted(s,state.mutedUntil)||!currentOverlayId())return;
  const b=bondFor();state.greetingDay=day;persistState();
  const address=s.plus.profiles[s.roles.slots[0]]?.address;
  void present((address?address+'，':'')+greeting(b.firstDay,b.absence,offset),'pet',true,true);
}
let lastActivity=Date.now(), lastBreak=0, lastChat=0;
const idleFired=new Set<number>();
const clockFired=new Map<number,number>();
const previousBed=new Map<PetSurface,boolean>();
export function active() {lastActivity=Date.now();idleFired.clear();}
export async function automate(trigger:Trigger) {
  const s=getSettings();
  if(!s.pet.enabled || state.hiddenUntil>Date.now())return;
  const now=Date.now(),day=localDay(s.quietHours.offset,now);
  for(const [i,rule] of s.studio.rules.entries()){
    if(!rule.enabled || rule.on!==trigger || getSettings()!==s)continue;
    if(trigger==='idle'){
      if(state.runActive || idleFired.has(i) || now-lastActivity<rule.minutes*60000)continue;
      idleFired.add(i);
    }
    if(trigger==='clock'){
      if(rule.time!==wallClock(s.quietHours.offset,now) || clockFired.get(i)===day)continue;
      clockFired.set(i,day);
    }
    if(rule.do==='mute'){
      state.mutedUntil=Math.max(state.mutedUntil,now+900000);cancelSpeech();void persistState();await publishState();continue;
    }
    for(const surface of activeSurfaces()){
      const slot=PET_SURFACES.indexOf(surface);
      if(rule.target!==-1 && rule.target!==slot)continue;
      if(rule.do==='sleep'||rule.do==='wake')await nap(surface,rule.do).catch(()=>{});
      else if(!asleep(slot) && !(rule.do==='rest' && (runtime.quiet||quietNow(s))))await postOverlay({type:'pet.automatic',action:rule.do},surface).catch(()=>{});
    }
  }
}
export function checkClock(){
  const s=getSettings(),time=wallClock(s.quietHours.offset);
  for(const surface of activeSurfaces()){
    const p=s.studio.team[PET_SURFACES.indexOf(surface)];
    if(!p.schedule){previousBed.delete(surface);continue;}
    const bedtime=scheduled(p,time), was=previousBed.get(surface);
    previousBed.set(surface,bedtime);
    if(bedtime!==was && (bedtime || was===true)) void nap(surface,bedtime?'sleep':'wake').catch(()=>{});
  }
  void automate('clock');void automate('idle');
  const span=s.studio.breakMin*60000;
  if(span && state.runActive && Date.now()-Math.max(state.workStarted,lastBreak)>=span && !asleep(0) && !runtime.quiet && !quietNow(s)){
    lastBreak=Date.now();void postOverlay({type:'pet.automatic',action:'rest'}).catch(()=>{});
  }
}
export function minute(){
  const s=getSettings(),ids=visibleSlots(s),awake=activeSurfaces().filter(p=>!asleep(PET_SURFACES.indexOf(p)));
  const active=new Set(awake.map(p=>ids[PET_SURFACES.indexOf(p)]));
  let changed=false;
  for(const id of new Set(ids.filter(Boolean))){
    const b=bondFor(id),old=b.energy;
    b.energy=Math.max(0,Math.min(100,old+(!active.has(id)?5:state.runActive?-1:2)));
    if(old!==b.energy)changed=true;
  }
  for(const a of active)for(const b of active)if(a<b){const key=a+' / '+b;state.friends[key]=(state.friends[key]||0)+1;changed=true;}
  if(changed){void persistState();void publishState();}
  if(!s.together||!s.plus.banter||awake.length<2||state.runActive||muted(s,state.mutedUntil)||Date.now()-lastChat<600000)return;
  lastChat=Date.now();
  const [a,b]=awake;
  const pair=[a,b].map(surface=>ids[PET_SURFACES.indexOf(surface)]).sort().join(' / ');
  const level=state.friends[pair] || 0;
  const lines=level>=60?['老搭档，今天谁来守着进度？','交给我吧，你去伸伸懒腰。']:['一起给今天的任务打气吧？','好啊，我来加油！'];
  void postOverlay({type:'pet.reply'},a);void present(lines[0],a,true,true);
  setTimeout(()=>{if(s===getSettings() && !state.runActive&&!muted(s,state.mutedUntil)&&!state.hiddenUntil&&!asleep(PET_SURFACES.indexOf(b))){void postOverlay({type:'pet.reply'},b);void present(lines[1],b,true,true);}},3300);
}
interface View extends Position{width:number;height:number;fps:number;cache:number;urls:number;ms:number;phase:string;time:number}
const views=new Map<PetSurface,View>();
const targets=new Map<PetSurface,Position>();
export function snapshot(){return {today:today(),work,recoveredConfig,quiet:runtime.quiet,days:state.days,events:state.events,history:state.history,report:state.report,focusEnd:state.focusEnd,resting:state.resting,friends:state.friends,naps:PET_SURFACES.map((_,i)=>asleep(i)),health:voiceHealth,views:PET_SURFACES.map(p=>currentOverlayId(p)?views.get(p):undefined)};}
export async function position(surface:PetSurface,raw:Record<string,unknown>){
  const n=(k:string)=>Math.round(Number(raw[k])||0);
  const v={x:n('x'),y:n('y'),width:n('width'),height:n('height'),fps:n('fps'),cache:n('cache'),urls:n('urls'),ms:n('ms'),phase:String(raw.phase||''),time:Date.now()};
  views.set(surface,v);
  let point=targets.get(surface);targets.delete(surface);
  if(!point && raw.moved && getSettings().plus.preventOverlap && !getSettings().plus.lock){
    const others=activeSurfaces().filter(p=>p!==surface).map(p=>views.get(p)).filter((x):x is View=>!!x);
    const free=({x,y}:Position)=>x>=0&&y>=0&&x+v.width<=n('sw')&&y+v.height<=n('sh')&&others.every(o=>x>=o.x+o.width||x+v.width<=o.x||y>=o.y+o.height||y+v.height<=o.y);
    if(!free(v))point=others.flatMap(o=>[{x:v.x,y:o.y+o.height},{x:v.x,y:o.y-v.height},{y:v.y,x:o.x+o.width},{y:v.y,x:o.x-v.width}]).find(free);
  }
  if(point)await postOverlay({type:'pet.place',...point},surface);
  const s=getSettings();
  if(raw.moved && (s.studio.follow||s.studio.gaze)){
    for(const other of activeSurfaces()){
      if(other===surface)continue;
      const o=views.get(other);if(!o)continue;
      if(s.studio.gaze){
        await postOverlay({type:'pet.face',left:v.x<o.x},other);
        await postOverlay({type:'pet.face',left:o.x<v.x},surface);
      }
      if(s.studio.follow && !s.plus.lock && surface==='pet'){
        const right=v.x<n('sw')/2;
        const col=PET_SURFACES.indexOf(other)-1;
        const x=Math.max(0,Math.min(n('sw')-o.width,right?v.x+v.width:v.x-o.width));
        await postOverlay({type:'pet.place',x,y:Math.max(0,Math.min(n('sh')-o.height,v.y+col*o.height))},other);
      }
    }
  }
}
export async function arrange(mode:string,index:number){
  const s=getSettings();
  if(mode==='preset'){
    const preset=s.plus.presets[index];if(!preset)throw new Error('组合不存在');
    targets.clear();
    preset.points.forEach((point,i)=>{if(preset.roles[i])targets.set(PET_SURFACES[i],point);});
  }else targets.clear();
  await Promise.all(activeSurfaces().map((surface,i)=>postOverlay({type:'pet.arrange',mode,index:i},surface)));
  return {ok:true};
}
