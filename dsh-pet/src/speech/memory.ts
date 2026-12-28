import { hostCall } from '@jieapi/plugin-sdk';
import { validId } from '../core/options';

export type Turn = {question:string;answer:string};
export type Memory = {note:string;turns:Turn[];revision:number};
const empty = ():Memory=>({note:'',turns:[],revision:0});
const writes = new Map<string,Promise<void>>();
function file(id:string){
  if(!validId(id))throw new Error('角色无效');
  return `data://dialog-${id}.json`;
}
async function read(id:string):Promise<Memory>{
  const path=file(id);
  try {
    const raw=JSON.parse((await hostCall<{content:string}>('host.fs.read',{path})).content);
    if(!Array.isArray(raw.turns)||typeof raw.note!=='string')throw new Error('记录格式错误');
    return {note:raw.note.slice(0,300),revision:Number(raw.revision)||0,turns:raw.turns.slice(-6).filter((v:Turn)=>typeof v?.question==='string'&&typeof v?.answer==='string')};
  } catch(e){
    if(['FILE_NOT_FOUND','NOT_FOUND'].includes(String((e as {code?:string}).code)))return empty();
    throw new Error('无法读取角色记忆，请检查本地数据');
  }
}
export async function memory(id:string){await writes.get(id);return read(id);}
export function changeMemory(id:string,change:'clear'|'note'|Turn,note='',revision?:number){
  const path=file(id);
  const update=(writes.get(id)??Promise.resolve()).then(async()=>{
    const data=await read(id);
    if(change==='clear'){data.turns=[];data.note='';data.revision++;}
    else if(change==='note'){data.note=note.trim().slice(0,300);data.revision++;}
    else {
      if(revision!==data.revision)return;
      data.turns=[...data.turns,change].slice(-6);
    }
    const res=await hostCall<{ok?:boolean}>('host.fs.write',{path,content:JSON.stringify(data)});
    if(res?.ok===false)throw new Error('记忆未保存');
  });
  const done=update.catch(()=>{});writes.set(id,done);
  void done.then(()=>{if(writes.get(id)===done)writes.delete(id);});
  return update;
}
