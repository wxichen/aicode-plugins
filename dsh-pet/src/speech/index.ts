import { muted, voiceOutputReady, type SpeechAudio, type TtsSettings } from '../core/settings';
import { asleep, bondFor, getSettings, persistState, state, today, runtime } from '../host/store';
import { memory, changeMemory } from './memory';
import { actionTags } from '../core/studio';
import { milestones, bondLine, feeling } from '../core/companionship';
import { measure } from '../../../feedback-client/client';
import { roleCatalog } from '../assetPack';
import { currentOverlayId, PET_SURFACES, postOverlay, requestPlayback, type PetSurface } from '../host/overlay';
import { cancelLines, speak as generateLine } from './generate';
import { synthesizeViaMcp } from './mcp-tts';
import { synthesize } from './tts';
import { cannedLine, CANNED_LINES, type VoiceKind } from './lines-data';

export interface LineResult {text:string;source:'model'|'canned';action?:string}
const cooldown = new Map<string,{failures:number;until:number}>();
const history=new Map<string,string>();
const audioCache=new Map<string,SpeechAudio>();
const epochs: Record<PetSurface, number> = { pet: 0, pet2: 0, pet3: 0 };
let queued=0,sequence=0;
let tail=Promise.resolve();
let active: { surface: PetSurface; controller: AbortController } | undefined;
let playing:{surface:PetSurface;id:number;finish:()=>void}|undefined;
export const voiceHealth={model:'尚未调用',tts:'尚未合成',play:'尚未播放'};
export function finishSpeech(surface:PetSurface,id:number){
  if(playing?.surface===surface && playing.id===id) playing.finish();
}
export function cancelSpeech(surface?: PetSurface) {
  for (const target of surface ? [surface] : PET_SURFACES) epochs[target]++;
  cancelLines(surface);
  if (active && (!surface || active.surface === surface)) active.controller.abort();
  if (playing && (!surface || playing.surface === surface)) {
    void postOverlay({type:'pet.stopSpeech',id:playing.id},playing.surface).catch(()=>{});
    playing.finish();
  }
}
function speaker(surface:PetSurface){
  const s=getSettings(),slot=PET_SURFACES.indexOf(surface),id=s.roles.slots[slot];
  const role=roleCatalog().find(r=>r.id===id),p=s.plus.profiles[id];
  const b=bondFor(id),name=role?.name || s.petName;
  const persona=`${p?.persona || role?.persona || s.persona}\n你的名字：${name}。性格：${p?.style||'原设'}，称呼对方为${p?.address||'主人'}。关系：${milestones(b).title}。心情：${feeling(b)}，一起完成过 ${b.tasks} 个任务。仅回答简短的一句话。`;
  return {s,slot,id,p,b,name,persona};
}
export async function speakLine(kind:VoiceKind,mood:number,surface:PetSurface='pet',question?:string):Promise<LineResult>{
  const {s,slot,id,p,b,name,persona}=speaker(surface);
  const mode=s.plus.output,stats=today(),token=epochs[surface];
  const context=question && s.studio.memory ? await memory(id):null;
  if(s!==getSettings()||token!==epochs[surface])throw new Error('聊天已取消');
  const model=s.studio.profiles[id], failure=cooldown.get(id);
  const custom=s.plus.lines.split('\n').filter(v=>v.startsWith(kind+':')).map(v=>v.slice(kind.length+1).trim().slice(0,100)).filter(Boolean);
  const allow=question || (mode!=='motion' && !muted(s,state.mutedUntil) && (voiceOutputReady(s)||mode==='text'||mode==='both') && currentOverlayId(surface) && !asleep(slot));
  const key=id+':'+kind;
  const last=history.get(key);
  let result:LineResult|undefined;
  if(question && stats.lines>=s.plus.budget) throw new Error('今日台词调用次数已用完');
  if(allow && (question || (!runtime.quiet && !custom.length && s.voice.mode==='auto' && (!failure||failure.until<=Date.now()))) && stats.lines<s.plus.budget){
    stats.lines++;persistState();
    const prompt=persona+(context?.note?'\n用户偏好：'+context.note:'')+(s.studio.modelAction?`\n可在句首用 [动作] 选择一个动作：${actionTags.join('、')}。如 [开心]今天也辛苦啦。`:'');
    const voice={...s.voice,providerId:model?.provider||s.voice.providerId,model:model?.model||(model?.provider?'':s.voice.model)};
    result=await generateLine({...s,persona:prompt,petName:name,voice:{...voice,mode:'auto'}},kind,mood,question,surface,context?.turns);
    if(token!==epochs[surface] || s!==getSettings()){
      if(question)throw new Error('聊天已取消');
      return {source:'canned',text:cannedLine(kind,name)};
    }
    if(result.source==='model'){
      cooldown.delete(id);
      const tag=s.studio.modelAction && actionTags.find(a=>result!.text.startsWith(`[${a}]`));
      if(tag && result.text.slice(tag.length+2).trim())result={...result,action:tag,text:result.text.slice(tag.length+2).trim()};
      if(context && question)await changeMemory(id,{question,answer:result.text},'',context.revision);
    }else{
      const failures=(failure?.failures||0)+1;
      cooldown.set(id,{failures,until:failures>=3?Date.now()+300000:0});
    }
    measure('model',result.source==='model');
    voiceHealth.model=result.source==='model'?'成功':'未生成，已回退';
    if(question && result.source!=='model') throw new Error('模型暂不可用，请检查台词模型');
  }
  if(!result || result.source==='canned' || (!question && last===result.text)){
    const preferred=bondLine(b,kind,name);
    const pool=(custom.length?custom:[preferred,...CANNED_LINES[kind]]).filter(Boolean).map(v=>v.replace(/\{petName\}/g,()=>name).replace(/主人/g,()=>p?.address||'主人'));
    const choices=pool.filter(v=>v!==last);
    const text=(!custom.length && preferred && last!==preferred?preferred:choices[Math.floor(Math.random()*choices.length)]) || pool[0] || cannedLine(kind,name);
    result={text,source:'canned'};
  }
  history.set(key,result.text);
  return result;
}

export function deliverSpeech(text:string,tts:TtsSettings=getSettings().voice.tts,previewKey='',surface:PetSurface='pet',cache=false,kind:VoiceKind='greet'):Promise<SpeechAudio>{
  const {s,slot,p}=speaker(surface),token=epochs[surface];
  const expires=kind==='idle'?Date.now()+s.studio.ttl*1000:Infinity;
  if(queued>=6) return Promise.reject(new Error('语音队列已满'));
  function check(){
    if(token!==epochs[surface]||s!==getSettings()||Date.now()>expires||runtime?.quiet) throw new Error('朗读已取消');
    if(muted(s,state.mutedUntil)) throw new Error('当前处于静音或免打扰时段');
    if(asleep(slot)||!currentOverlayId(surface)) throw new Error('桌宠正在睡眠或未显示');
  }
  const alternate=s.studio.profiles[s.roles.slots[slot]]?.tool;
  const voice={...tts};
  if(tts===s.voice.tts){
    if(p?.voice){voice.voice=p.voice;voice.mcpVoice=p.voice;}
    if(alternate && voice.provider==='mcp')voice.mcpTool=alternate;
  }
  const target={...s,voice:{...s.voice,tts:voice}};
  const key=JSON.stringify([voice,text]);
  queued++;
  let completion:Promise<void>|undefined;
  const job=tail.then(async()=>{
    check();
    const controller=new AbortController();active={surface,controller};
    let audio=cache?audioCache.get(key):undefined;
    try{
      if(!audio){
        voiceHealth.tts='合成中';
        const result=voice.provider==='mcp'?await synthesizeViaMcp(target,text):await synthesize(target,text,previewKey,controller.signal);
        if(!result) throw new Error('语音未配置或缺少工具/密钥');
        check();audio=result;
        if(cache && !previewKey && audio.url.length<512000){
          if(audioCache.size>=8) audioCache.delete(audioCache.keys().next().value!);
          audioCache.set(key,audio);
        }
        measure('tts',true);
        voiceHealth.tts='成功';
      }else voiceHealth.tts='缓存命中';
    }catch(error){
      if(!controller.signal.aborted && token===epochs[surface])measure('tts',false);
      voiceHealth.tts=controller.signal.aborted?'已取消':'未完成';throw error;
    }
    finally{active=undefined;}
    check();
    const id=++sequence;
    completion=new Promise<void>(resolve=>{
      const timer=setTimeout(finish,Math.max(15000,audio!.durationHintMs*2+5000));
      function finish(){clearTimeout(timer);if(playing?.id===id) playing=undefined;resolve();}
      playing={surface,id,finish};
    });
    try{
      const volume=kind==='idle'?s.studio.idleVolume:kind==='success'||kind==='error'?s.studio.workVolume:100;
      await requestPlayback({type:'pet.speech',audio,id,volume},surface);
      check();measure('audio',true);voiceHealth.play='已确认播放';return audio;
    }catch(error){
      if(token===epochs[surface] && s===getSettings())measure('audio',false);
      finishSpeech(surface,id);voiceHealth.play='播放未确认';throw error;
    }
  });
  tail=job.then(()=>completion,()=>{}).finally(()=>{queued--;});
  return job;
}
export async function present(text:string,surface:PetSurface,cache=false,interactive=false,kind:VoiceKind='greet'){
  const {s,slot}=speaker(surface),token=epochs[surface],mode=s.plus.output;
  if(mode==='motion'||runtime.quiet||asleep(slot)||!currentOverlayId(surface)) return;
  const bubble=()=>postOverlay({type:'pet.feedback',text},surface).catch(()=>{});
  const show=mode==='text'||mode==='both'||(mode==='auto'&&interactive);
  if(show) await bubble();
  if(mode==='text'||token!==epochs[surface]||s!==getSettings()||muted(s,state.mutedUntil)) return;
  if(!voiceOutputReady(s)){
    if(!show && mode==='audio' && s.plus.fallback) await bubble();
    return;
  }
  void deliverSpeech(text,s.voice.tts,'',surface,cache,kind).catch(error=>{
    if(error.message==='朗读已取消')return;
    if(!show && token===epochs[surface] && s===getSettings() && s.plus.fallback && !asleep(slot)) void bubble();
  });
}
export async function sayLine(kind:VoiceKind,mood:number,surface:PetSurface='pet',question?:string):Promise<LineResult>{
  const token=epochs[surface],s=getSettings();
  const line=await speakLine(kind,mood,surface,question);
  if(token===epochs[surface] && s===getSettings()) {
    if(line.action && !runtime.quiet)await postOverlay({type:'pet.emote',tag:line.action},surface).catch(()=>{});
    await present(line.text,surface,line.source==='canned',!!question || ['feed','cheer','headpat'].includes(kind),kind);
  }
  return line;
}
export { listVoiceOptions } from './generate';
export { saveTtsKey, ttsKeyPresent, listTtsPresets, probeTtsEndpoint } from './tts';
export { INTERACTIONS, type VoiceKind, CANNED_LINES } from './lines-data';
