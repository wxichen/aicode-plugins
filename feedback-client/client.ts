import { randomBytes } from 'crypto';
import { address, FEEDBACK_ENDPOINT, LEGACY_FEEDBACK_ENDPOINT, sameFeedbackService } from './config';
import { createPicker } from './picker';

const contract: {
  checks: Record<string,string>;
  known: (map:object,key:unknown)=>boolean;
  validEvent: (v:unknown)=>boolean;
  validReport: (v:unknown)=>boolean;
  version:RegExp;
} = require('../feedback-center/contract.cjs');

type Args=Record<string,unknown>;
type Call=(method:string,params?:Args)=>Promise<unknown>;
type Meta={id:string;version:string};
type Result={check:string;ok:boolean};
type Event=Result & {plugin:string;version:string;app:string;sdk:number;id:string;channel:'quality'|'error';instance:string;day:number;count:number};
type Receipt={ticket:string;secret:string};
interface State {
  endpoint:string; endpointVersion:number; errors:boolean; quality:boolean;
  rotated:number; errorId:string; qualityId:string; events:Event[]; tickets:Receipt[];
}
const key='wxichen.quality.v1';
const day=()=>Math.floor(Date.now()/86400000);
const uuid=()=>randomBytes(16).toString('hex');
function networkError(error:unknown){
  const e=error as {code?:string;message?:string};
  const reason=`${e?.code||''} ${e?.message||error}`;
  if(/ECONNRESET|connection[_ ]reset|连接重置|连接被重置/i.test(reason))return Error('反馈连接被重置，请切换网络或检查代理');
  if(/timeout|timed?[_ ]?out|超时/i.test(reason))return Error('反馈请求超时，请检查网络后重试');
  if(/certificate|certpath|trust anchor|peer not authenticated|证书/i.test(reason))return Error('反馈服务证书验证失败，请检查设备时间和服务地址');
  if(/SSL|TLS|handshake/i.test(reason))return Error('无法与反馈服务建立安全连接，请检查网络和服务地址');
  if(/unknownhost|unable to resolve host|ENOTFOUND|EAI_AGAIN|域名解析/i.test(reason))return Error('反馈服务域名解析失败，请检查网络和服务地址');
  return Error('无法连接反馈服务，请检查网络和服务地址');
}
let record:(check:string,ok:boolean)=>void=()=>{};
export function measure(check:string,ok:boolean){record(check,ok);}

export function createClient(meta:Meta,host:unknown,inspect?:()=>Promise<Result[]>){
  const call=host as Call;
  const base={plugin:meta.id,version:meta.version};
  const latest=new Map<string,boolean>();
  const initial:State={endpoint:address(FEEDBACK_ENDPOINT),endpointVersion:2,errors:false,quality:false,rotated:0,errorId:'',qualityId:'',events:[],tickets:[]};
  let state:State|undefined,reading:Promise<State>|undefined;
  let pending=Promise.resolve(),sending:Promise<void>|undefined;
  let timer:ReturnType<typeof setTimeout>|undefined,backoff=0;
  let epoch=0;
  async function load(){
    if(state)return state;
    if(!reading)reading=(async()=>{
      const stored=await call('host.secrets.get',{key}).catch(async()=>{
        const {keys}=await call('host.secrets.list') as {keys:string[]};
        if(!Array.isArray(keys)||keys.includes(key))throw Error('读取反馈设置失败，请重试');
        return {};
      }) as {value?:string};
      if(!stored?.value)return state={...initial};
      const v=JSON.parse(stored.value) as State;
      const saved=address(v.endpoint);
      // 旧版默认地址只迁移一次，之后明确选回 443 的设置应保留。
      const endpoint=!v.endpointVersion && saved===LEGACY_FEEDBACK_ENDPOINT?initial.endpoint:saved;
      const errors=!!endpoint && v.errors===true,quality=!!endpoint && v.quality===true;
      const events=v.events.filter(e=>contract.validEvent(e)&&e.plugin===meta.id&&e.day>=day()-6&&e.day<=day()&&(e.channel==='quality'?quality:errors)).slice(-80);
      return state={endpoint,endpointVersion:initial.endpointVersion,errors,quality,rotated:v.rotated,errorId:v.errorId,qualityId:v.qualityId,events,tickets:v.tickets.slice(-12)};
    })().finally(()=>{reading=undefined});
    return reading;
  }
  function mutate(edit:(draft:State)=>void){
    const job=pending.then(async()=>{
      const prev=await load();
      const draft={...prev,events:prev.events.slice(),tickets:prev.tickets.slice()};
      edit(draft);
      const result=await call('host.secrets.set',{key,value:JSON.stringify(draft)}) as {ok?:boolean};
      if(result?.ok===false)throw Error('本机未能保存反馈设置');
      state=draft;
    });
    pending=job.catch(()=>{});return job;
  }
  async function platform(){
    const info=await call('host.app.info').catch(()=>null) as {versionName?:string;sdkInt?:number}|null;
    const v=info?.versionName||'',sdk=info?.sdkInt||0;
    return {app:typeof v==='string'&&contract.version.test(v)?v:'unknown',sdk:Number.isInteger(sdk)&&sdk>=0&&sdk<=99?sdk:0};
  }
  async function request(endpoint:string,route:string,body?:unknown){
    if(!endpoint)throw Error('请先保存反馈服务地址');
    const response=await call('host.http.request',{url:endpoint+'/v1/'+route,method:body?'POST':'GET',headers:{'Content-Type':'application/json'},
      ...(body?{body:JSON.stringify(body)}:{}),timeout:8}).catch(e=>{throw networkError(e)}) as {status:number;body:string;truncated?:boolean}|null;
    if(!response?.status)throw Error('未收到反馈服务的响应，请检查网络和服务地址');
    const {status}=response;
    if(status===429)throw Error('操作频繁，请一分钟后再试');
    if(status===404 && route==='lookup')throw Error('没有匹配的反馈，或凭证不正确');
    if(status===413)throw Error('反馈内容过大（HTTP 413），请缩小截图或精简描述');
    if(status>=500)throw Error(`反馈服务暂时不可用（HTTP ${status}），请稍后再试`);
    if(status!==200)throw Error(`反馈请求失败（HTTP ${status}），请检查服务地址和提交内容`);
    if(response.truncated)throw Error('反馈服务返回的内容过大，响应已被截断');
    let result;
    try{result=JSON.parse(response.body)}catch{}
    if(result?.ok!==true)throw Error('反馈服务未确认接收');
    return result;
  }
  function schedule(delay=2500){
    if(timer||sending||!state?.events.length)return;
    timer=setTimeout(()=>{timer=undefined;void flush().catch(()=>{})},delay);
    timer.unref?.();
  }
  function flush(){
    if(sending)return sending;
    if(timer)clearTimeout(timer);timer=undefined;
    sending=(async()=>{
      await pending;
      const s=await load();
      if(!s.endpoint||!s.events.length)return;
      const old=epoch;
      const batch=s.events.filter(e=>e.day>=day()-6&&e.day<=day()&&(e.channel==='quality'?s.quality:s.errors)).slice(0,32);
      if(batch.length)await request(s.endpoint,'events',batch);
      const ids=new Set(batch.map(e=>e.id));
      await mutate(v=>{if(epoch===old)v.events=v.events.filter(e=>!ids.has(e.id)&&e.day>=day()-6&&e.day<=day())});
      backoff=0;
    })().catch(error=>{backoff=Math.min(6,backoff+1);throw error}).finally(()=>{sending=undefined;schedule(backoff?30000*2**backoff:2500)});
    return sending;
  }
  let platformInfo:ReturnType<typeof platform>|undefined;
  const counts=new Map<string,{check:string;ok:boolean;count:number}>();
  let collect:ReturnType<typeof setTimeout>|undefined;
  function drain(){
    if(collect)clearTimeout(collect);collect=undefined;
    if(!counts.size)return pending;
    const rows=Array.from(counts.values());counts.clear();
    const generation=epoch;
    return (async()=>{
      const info=await (platformInfo??=platform());
      if(epoch!==generation)return;
      await mutate(v=>{
        if(epoch!==generation)return;
        if(!v.rotated||day()-v.rotated>=30||day()<v.rotated){v.errorId='';v.qualityId='';v.rotated=day()}
        for(const r of rows){
          for(const channel of ['quality','error'] as const){
            if(channel==='quality'?!v.quality:(!v.errors||r.ok))continue;
            const field=channel==='quality'?'qualityId':'errorId';
            if(!/^[a-f0-9]{32}$/.test(v[field]))v[field]=uuid();
            v.events.push({...base,...info,...r,day:day(),id:uuid(),instance:v[field],channel});
          }
        }
        v.events=v.events.slice(-80);
      });
      schedule();
    })();
  }
  function track(check:string,ok:boolean){
    if(!contract.known(contract.checks,check)||typeof ok!=='boolean')return;
    latest.set(check,ok);
    const generation=epoch;
    void load().then(s=>{
      if(generation!==epoch||!s.endpoint)return;
      schedule();
      if(!s.quality && (!s.errors||ok))return;
      const id=check+ok;
      counts.set(id,{check,ok,count:Math.min(1000,(counts.get(id)?.count||0)+1)});
      if(!collect){collect=setTimeout(()=>void drain().catch(()=>{}),400);collect.unref?.()}
    }).catch(()=>{});
  }
  record=track;
  const status=async()=>{
    const s=await load();schedule();
    return {...base,checks:contract.checks,errors:s.errors,quality:s.quality,endpoint:s.endpoint,pending:s.events.length,
      tickets:s.tickets.map(t=>t.ticket).reverse(),paused:backoff>0};
  };
  const picker=createPicker();
  const handlers:Record<string,(args:Args)=>Promise<unknown>>={
    'ui.feedback.pick':picker.start,
    'ui.feedback.pickResult':picker.result,
    'ui.feedback.status':status,
    'ui.feedback.settings':async a=>{
      const endpoint=address(a.endpoint),quality=a.quality===true,errors=a.errors===true;
      if((quality||errors)&&!endpoint)throw Error('请先填写反馈服务地址');
      backoff=0;
      await mutate(v=>{
        const same=sameFeedbackService(v.endpoint,endpoint);
        if(!same || quality!==v.quality || errors!==v.errors){epoch++;counts.clear()}
        if(!same){Object.assign(v,{...initial,events:[],tickets:[]})}
        v.endpoint=endpoint;v.errors=errors;v.quality=quality;
        if(!quality)v.qualityId='';if(!errors)v.errorId='';
        v.events=v.events.filter(e=>e.channel==='quality'?quality:errors);
      });
      return status();
    },
    'ui.feedback.page':async a=>{
      if(['page','layout','runtime'].includes(String(a.check)) && typeof a.ok==='boolean')track(String(a.check),a.ok);
      return {ok:true};
    },
    'ui.feedback.inspect':async()=>{
      const results=new Map(latest);
      // 启动钩子返回时连接可能尚未完成，这两个插件以实时状态为准。
      if(meta.id==='wxichen.imbridge'||meta.id==='wxichen.perks')results.delete('startup');
      for(const r of await inspect?.()||[])if(contract.known(contract.checks,r.check)&&typeof r.ok==='boolean')results.set(r.check,r.ok);
      return {...await platform(),results:Array.from(results,([check,ok])=>({check,ok}))};
    },
    'ui.feedback.retry':async()=>{await drain();await flush();return status()},
    'ui.feedback.posts':async()=>{
      const {endpoint}=await load();
      const r=await request(endpoint,'posts/'+meta.id);
      return r.posts;
    },
    'ui.feedback.submit':async a=>{
      const {endpoint}=await load();
      if(!endpoint||a.endpoint!==endpoint||a.confirmed!==true)throw Error('请核对目标地址并确认发送');
      const content=typeof a.content==='string'?a.content.trim():'';
      if(content.length<4||content.length>4000)throw Error('请填写 4–4000 字的问题描述');
      if(a.diagnostic!==null && a.includeDiagnostic!==true)throw Error('请先勾选附带本机自检结果');
      if(a.diagnostic!==null&&!contract.validReport(a.diagnostic))throw Error('请重新生成脱敏诊断');
      if(!['bug','suggestion','compatibility','other'].includes(String(a.kind))||!['always','sometimes','once','unknown'].includes(String(a.frequency)))throw Error('请检查问题分类');
      if(a.image!==null && (typeof a.image!=='string'||a.image.length>420000||!/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(a.image)))throw Error('请重新选择图片');
      const {ticket,secret}=await request(endpoint,'feedback',{...base,kind:String(a.kind),frequency:String(a.frequency),content,diagnostic:a.diagnostic,image:a.image});
      if(!/^[A-F0-9]{16}$/.test(ticket)||!/^[A-Za-z0-9_-]{32}$/.test(secret))throw Error('服务未返回有效编号');
      let saved=false;
      await mutate(v=>{if(sameFeedbackService(v.endpoint,endpoint)){v.tickets=[...v.tickets,{ticket,secret}].slice(-12);saved=true}}).catch(()=>{saved=false});
      return {ticket,secret,saved};
    },
    'ui.feedback.lookup':async a=>{
      const s=await load();
      if(a.endpoint!==s.endpoint)throw Error('服务地址已变更，请重新打开反馈页面');
      const ticket=String(a.ticket||'').trim().toUpperCase();
      const secret=String(a.secret||'').trim()||s.tickets.find(t=>t.ticket===ticket)?.secret;
      if(!/^[A-F0-9]{16}$/.test(ticket)||!secret||!/^[A-Za-z0-9_-]{32}$/.test(secret))throw Error('请核对编号和查询凭证');
      return (await request(s.endpoint,'lookup',{ticket,secret})).item;
    }
  };
  return {handlers,track};
}

type Handler=(args:Args,...rest:never[])=>unknown;
export function withFeedback<T extends {handlers:Record<string,Handler>}>(register:(d:T)=>void,host:unknown,meta:Meta,inspect?:()=>Promise<Result[]>){
  return (definition:T)=>{
    const client=createClient(meta,host,inspect);
    const handlers:Record<string,Handler>={...definition.handlers};
    for(const [name,original] of Object.entries(definition.handlers)){
      // 不从 AI 的全局任务结果推断插件故障，流式工具保持原始调用约定。
      if(!/^(?:(?:ui|pages?|tools|config|quwork)\.|sync\.now$|backend\.health$|hooks\.(boot|enabled|installed)$)/.test(name)||original.constructor.name==='AsyncGeneratorFunction')continue;
      const check=name.startsWith('hooks.')?'startup':/settings\.save|saveSettings|saveConfig/.test(name)?'settings':'handler';
      handlers[name]=async(...args)=>{
        try{
          const value=await original(...args) as {ok?:boolean;error?:unknown;ready?:boolean}|undefined;
          client.track(check,value?.ok!==false && value?.ready!==false && !value?.error);
          return value;
        }catch(e){client.track(check,false);throw e}
      };
    }
    register({...definition,handlers:{...handlers,...client.handlers}});
  };
}
