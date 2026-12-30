<template>
  <div class="panel" role="dialog" aria-modal="true" aria-label="帮助与反馈" @keydown.esc="close">
    <header><div><strong>帮助与反馈</strong><small>{{ info.plugin }} · {{info.version}}</small></div><button @click="close">关闭</button></header>
    <nav><button v-for="v in tabs" :aria-pressed="current===v" @click="current=v;message=''">{{v}}</button></nav>
    <p v-if="message" class="notice" role="status">{{message}}</p>
    <div v-if="!info.plugin"><button @click="load" :disabled="busy">重新读取</button></div>
    <template v-else-if="current===tabs[0]">
      <section><h2>本机自检</h2><p>只读取状态，不会触发模型、下载或语音合成。未运行的项目没有结果。</p>
        <button :disabled="busy" @click="inspect">一键检测</button>
        <template v-if="report"><p>AiCode {{report.app}} · Android API {{report.sdk||'未知'}}</p>
          <p v-if="!report.results.length">暂无检测记录，请先复现问题再检测。</p>
          <div class="row" v-for="r in report.results"><span>{{r.check==='startup' ? startupLabel : info.checks[r.check]}}</span><b :class="{warn:!r.ok}">{{r.ok?'正常':'请检查'}}</b></div>
        </template>
      </section>
      <section><h2>反馈问题</h2>
        <p v-if="!info.endpoint">未连接服务。可先做本机自检，或在「隐私」填写开发者提供的服务地址。</p>
        <div class="pair"><label>问题类型<select v-model="kind"><option v-for="(v,k) in kinds" :value="k">{{v}}</option></select></label>
        <label>复现频率<select v-model="frequency"><option v-for="(v,k) in frequencies" :value="k">{{v}}</option></select></label></div>
        <label>描述与复现步骤<textarea v-model="content" maxlength="4000" rows="5" :placeholder="hint"/></label>
        <p v-if="warning" class="warn" role="status">{{warning}}</p>
        <div>可选截图 · 请先遮挡隐私</div>
        <p v-if="picking" role="status">请在浏览器中选择图片，完成后返回这里预览。</p>
        <p v-else>通过系统浏览器在本机选图，支持 10 MB 以内的 JPG、PNG 或 WebP。</p>
        <button v-if="picking" @click="cancelPick">取消选择</button>
        <button v-else :disabled="busy" @click="pick">{{photo?'更换图片':'选择文件'}}</button>
        <p v-if="pickError" class="warn" role="alert">{{pickError}}</p>
        <template v-if="photo"><img :src="photo" alt="待提交截图"><button :disabled="!!picking" @click="photo=null;pickError=''">移除图片</button></template>
        <label class="row">附带本机自检结果<input type="checkbox" v-model="include" :disabled="busy" @change="include && inspect()"></label>
        <p v-if="include">仅附带 AiCode 版本、Android API 和检测项是否正常。可在下一步核对，取消勾选则不发送。</p>
        <p>手动反馈独立于自动上报。描述、截图与所选诊断仅供后台处理，保留最多 90 天。请勿填写密钥、账号、代码或对话。</p>
        <button class="primary" :disabled="busy || !!picking || !info.endpoint || content.trim().length<4 || (include&&!report)" @click="preview">预览待发内容</button>
      </section>
    </template>
    <template v-else-if="current==='确认发送'">
      <section><h2>即将发给 {{info.endpoint}}</h2><p>{{info.plugin}} · {{info.version}} · {{kinds[kind]}} · {{frequencies[frequency]}}</p>
        <pre>{{content.trim()}}</pre><img v-if="photo" :src="photo" alt="将要上传的截图"><pre v-if="include">{{JSON.stringify(report,null,2)}}</pre>
        <p v-if="warning" class="warn">{{warning}}</p>
        <p>确认图片和描述不含敏感信息后再发送。</p><button @click="current=tabs[0]">返回修改</button> <button class="primary" :disabled="busy" @click="submit">确认发送</button></section>
    </template>
    <template v-else-if="current===tabs[1]">
      <section v-if="receipt"><h2>已提交 · {{receipt.ticket}}</h2><p>{{receipt.saved?'已在本机加密保存，最近 12 条可直接查询。':'本机保存失败，请妥善保管查询凭证。'}}</p>
        <details><summary>查看一次性展示的查询凭证</summary><pre>{{receipt.secret}}</pre></details></section>
      <section><h2>反馈进度</h2>
        <label v-if="info.tickets.length">本机最近提交<select v-model="ticket" @change="secret=''"><option value="">选择编号</option><option v-for="id in info.tickets">{{id}}</option></select></label>
        <label>反馈编号<input v-model.trim="ticket" maxlength="16"></label>
        <label v-if="!info.tickets.includes(ticket)">查询凭证<input type="password" maxlength="32" autocomplete="off" v-model.trim="secret"></label>
        <button :disabled="busy||!ticket" @click="lookup">查询进度</button>
        <article v-if="result"><h3>{{status[result.status]}} · {{result.id}}</h3><p>{{new Date(result.updated).toLocaleString()}}</p><pre>{{result.reply||'还没有开发者回复'}}</pre></article>
      </section>
    </template>
    <section v-else-if="current===tabs[2]"><h2>已知问题与修复通知</h2><p>只在点按刷新时向服务查询当前插件的公告。</p>
      <button @click="news" :disabled="busy||!info.endpoint">刷新公告</button><p v-if="posts && !posts.length">暂无公告</p>
      <article v-for="p of posts"><h3>{{postKinds[p.kind]}} · {{p.version}}</h3><pre>{{p.content}}</pre></article>
    </section>
    <template v-else>
      <section><h2>反馈服务</h2><label>开发者提供的 HTTPS 服务地址<input v-model.trim="endpoint" type="url" maxlength="240" placeholder="尚未配置" @input="fresh.errors=fresh.quality=false"></label>
        <p>默认反馈服务的 443 和 8443 端口可互换，保留回执和授权。更换到其他服务会清空本机旧回执和待发送数据，并需重新授权。</p>
        <label class="row">自动发送错误报告<input type="checkbox" v-model="consent.errors"></label><p>仅发送失败检测项，不含原始异常、堆栈、文件名或任务内容。默认服务仅将插件、版本、检测项和汇总计数同步到公开的 GitHub Issue。</p>
        <label class="row">参与质量统计<input type="checkbox" v-model="consent.quality"></label><p>报告功能检测成功和失败次数，用于计算各版本运行成功率。</p>
        <p>两项默认关闭。上传字段仅限插件与版本、AiCode 版本、Android API、日期、检测项、结果、次数、通道、去重编号和每 30 天更换的分通道随机标识。服务保留 30 天，问题汇总保留至最后发生后 90 天。网络服务可见连接 IP。关闭并保存后清除此项待发数据。</p>
        <button class="primary" :disabled="busy" @click="save">保存服务与授权</button>
      </section>
      <section><h2>自动发送状态</h2><p>{{info.errors||info.quality?(info.paused?'暂未送达，将重试':'已授权'):'未授权'}} · 待发送 {{info.pending}} 条</p><p>断网时加密暂存，最多 80 条、7 天。</p>
        <button @click="load" :disabled="busy">刷新状态</button> <button :disabled="busy||!info.pending" @click="retry">重试发送</button></section>
    </template>
  </div>
</template>
<script setup>
import {computed,onBeforeUnmount,onMounted,reactive,ref,shallowRef,watch} from 'vue';
import {address,sameFeedbackService} from './config';
const tabs=['反馈','进度','公告','隐私'];
const status={new:'已收到',triaged:'处理中',resolved:'已解决',closed:'已关闭'};
const kinds={bug:'功能异常',compatibility:'兼容问题',suggestion:'功能建议',other:'其他'};
const frequencies={unknown:'未指定',always:'每次都会',sometimes:'偶尔发生',once:'一次'};
const postKinds={known:'已知问题',fixed:'修复通知',update:'更新日志'};
const info=ref({}),endpoint=ref(''),current=ref(tabs[0]);
const existing=reactive({errors:false,quality:false}),fresh=reactive({errors:false,quality:false});
const sameService=computed(()=>{
  try{return sameFeedbackService(info.value.endpoint,address(endpoint.value))}catch{return false}
});
const consent=computed(()=>sameService.value?existing:fresh);
watch(current,()=>{const host=document.querySelector('wx-feedback');if(host)host.scrollTop=0});
const report=ref(null),message=ref(''),busy=ref(false),receipt=ref(null),result=ref(null),posts=ref(null);
const kind=ref('bug'),frequency=ref('unknown'),include=ref(false),photo=ref(null),content=ref(''),ticket=ref(''),secret=ref('');
const startupLabel=computed(()=>info.value.plugin==='wxichen.imbridge'?'桥接连接':info.value.plugin==='wxichen.perks'?'QuWork 网关与提供商':info.value.checks.startup);
const hint=computed(()=>{
  if(kind.value==='suggestion')return '希望改进什么？请说明使用场景和期望效果。';
  if(info.value.plugin==='wxichen.imbridge')return 'QQ 还是微信？在扫码、连接、收消息还是回复时出错？请补充脱敏报错。';
  if(info.value.plugin==='wxichen.perks')return '在哪项福利、哪一步出错？请说明预期结果、实际结果和脱敏报错。';
  return '在哪个页面，做了什么，实际和预期有什么差别？';
});
const warning=computed(()=>{
  const text=content.value.trim();
  if(!text)return '';
  const plain=text.replace(/[\s，。！？、,.!?~～…]/g,'');
  if(!plain || /^(?:测试|test|123|看看|试试)+$/i.test(plain) || /^(.)\1{3,}$/u.test(plain))return '这看起来是测试内容。如有实际问题，请补充复现步骤，避免提交无效反馈。';
  if(text.length<4)return '请至少填写 4 个字。'+hint.value;
  if(kind.value==='bug'||kind.value==='compatibility'){
    if(plain.length<8 || (info.value.plugin==='wxichen.imbridge'&&!/qq|微信|weixin|wechat/i.test(plain)))return '信息可能不足。'+hint.value;
  }
  return '';
});
let draftRevision=0,queryRevision=0;
watch([kind,frequency,include,photo,content],()=>{draftRevision++},{flush:'sync'});
watch([ticket,secret],()=>{queryRevision++;result.value=null},{flush:'sync'});
const invoke=(name,args={})=>window.aicode.invoke('ui.feedback.'+name,args);
async function run(fn){
  if(busy.value)return;
  busy.value=true;message.value='';
  try{await fn()}catch(e){message.value=String(e?.message||'操作未完成，请重试').slice(0,140)}finally{busy.value=false}
}
function sync(v){
  if(info.value.plugin&&!sameFeedbackService(info.value.endpoint,v.endpoint)){
    ticket.value=secret.value='';receipt.value=result.value=posts.value=null;
    fresh.errors=fresh.quality=false;
  }
  info.value=v;endpoint.value=v.endpoint;Object.assign(existing,{quality:v.quality,errors:v.errors});
}
const load=()=>run(async()=>{sync(await invoke('status'))});
const inspect=()=>run(async()=>{report.value=null;report.value=await invoke('inspect')});
const retry=()=>run(async()=>{sync(await invoke('retry'));message.value=info.value.pending?'已发送一批，剩余将自动重试':'发送完成'});
const save=()=>run(async()=>{
  const target=address(endpoint.value),changed=!sameService.value;
  if(changed&&(info.value.tickets.length||info.value.pending)&&!confirm('更换服务将清空本机回执和待发记录，继续？'))return;
  sync(await invoke('settings',{endpoint:target,...consent.value}));
  message.value='已保存';
});
const news=()=>run(async()=>{posts.value=await invoke('posts')});
const lookup=()=>run(async()=>{
  const revision=queryRevision,id=ticket.value;
  result.value=null;
  try{
    const item=await invoke('lookup',{endpoint:info.value.endpoint,ticket:id,secret:info.value.tickets.includes(id)?'':secret.value});
    if(revision!==queryRevision)return;
    if(item?.id!==id.toUpperCase())throw Error('服务返回的反馈编号不匹配，请重试');
    secret.value='';result.value=item;
  }catch(e){if(revision===queryRevision)throw e}
});
function preview(){current.value='确认发送';message.value=''}
const submit=()=>run(async()=>{
  const draft=draftRevision,query=queryRevision;
  receipt.value=await invoke('submit',{endpoint:info.value.endpoint,confirmed:true,includeDiagnostic:include.value,kind:kind.value,frequency:frequency.value,content:content.value.trim(),diagnostic:include.value?report.value:null,image:photo.value});
  if(query===queryRevision){
    ticket.value=receipt.value.ticket;secret.value=receipt.value.saved?'':receipt.value.secret;result.value=null;
  }
  if(draft===draftRevision){photo.value=null;content.value='';include.value=false}
  if(current.value==='确认发送')current.value=tabs[1];
  else message.value='反馈已提交，请在「进度」查看回执';
  sync(await invoke('status'));
});
const picking=shallowRef(null),pickError=ref('');
function cancelPick(){
  const job=picking.value;
  if(!job)return;
  picking.value=null;
  clearTimeout(job.timer);
  if(job.id)void invoke('pickResult',{id:job.id,cancel:true}).catch(()=>{});
}
async function pick(){
  pickError.value='';
  const job=picking.value={};
  try{
    const {id,url}=await invoke('pick');
    if(picking.value!==job){await invoke('pickResult',{id,cancel:true});return}
    job.id=id;
    await window.aicode.ui.openUrl(url);
    async function check(){
      if(picking.value!==job)return;
      try{
        const result=await invoke('pickResult',{id});
        if(picking.value!==job)return;
        if(result.state==='pending'){job.timer=setTimeout(check,1000);return}
        picking.value=null;
        if(result.state==='ready')photo.value=result.image;
        if(result.state==='expired')pickError.value='选图已过期，请重新选择';
      }catch{
        if(picking.value!==job)return;
        cancelPick();pickError.value='无法读取所选截图，请重新选择';
      }
    }
    await check();
  }catch{
    if(picking.value!==job)return;
    cancelPick();pickError.value='无法打开本机选图页，请检查系统浏览器后重试';
  }
}
watch(current,cancelPick);
onBeforeUnmount(cancelPick);
function close(){document.querySelector('wx-feedback')?.dispatchEvent(new Event('dismiss'))}
onMounted(load);
</script>
<style>
:host{all:initial;position:fixed;inset:0;z-index:2147483640;display:block;background:var(--aicode-page-bg,var(--aicode-bg,#f3f5fb));color:var(--aicode-on-surface,#202438);font:calc(14px * var(--aicode-font-scale,1))/1.55 system-ui,sans-serif;overflow:auto;overscroll-behavior:contain;overflow-wrap:anywhere}*{box-sizing:border-box}.panel{margin:auto;max-width:680px;padding:0 16px 56px}header,nav,.row{display:flex;align-items:center;gap:8px;justify-content:space-between}header{position:sticky;top:0;z-index:2;padding:16px 0 12px;background:var(--aicode-page-bg,var(--aicode-bg,#f3f5fb));border-bottom:1px solid #8992ad26}strong{font-size:1.22em;letter-spacing:-.01em}small{display:block;opacity:.68;margin-top:1px}nav{gap:4px;margin:12px 0 14px;padding:4px;background:#818ac412;border:1px solid #8992ad2e;border-radius:12px}nav button{flex:1;min-height:34px;padding:6px 8px;border-color:transparent;background:transparent;font-size:.94em}nav button[aria-pressed=true]{box-shadow:0 1px 3px #1d24401f}section{background:var(--aicode-surface,#fff);padding:16px;border:1px solid #8992ad36;border-radius:14px;margin:10px 0;box-shadow:0 3px 14px #1d24400a}h2,h3{margin:0 0 8px;font-size:1.08em}p{opacity:.78;margin:6px 0 14px}article{border-top:1px solid #8d96ab44;margin-top:12px;padding-top:10px}label{display:block;margin:10px 0}button,input,select,textarea{font:inherit;min-width:0;max-width:100%;border:1px solid #8992ad66;border-radius:10px;color:inherit;background:var(--aicode-surface,#fff);min-height:40px;padding:7px 11px;transition:border-color .16s ease,background .16s ease,box-shadow .16s ease}button{cursor:pointer;font-weight:600}button:not(:disabled):hover{border-color:#8992ada8;background:var(--aicode-surface-variant,#f4f5ff)}button:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible{outline:2px solid var(--aicode-primary,#485ac6);outline-offset:1px}input:not([type=checkbox]),select,textarea{display:block;width:100%;margin:4px 0}input[type=checkbox]{width:23px;min-height:23px;flex:none;accent-color:var(--aicode-primary,#485ac6)}button:disabled{opacity:.55}.primary,[aria-pressed=true]{background:var(--aicode-primary,#485ac6);color:var(--aicode-on-primary,white);border-color:transparent}.primary:not(:disabled):hover,nav button[aria-pressed=true]:hover{background:var(--aicode-primary,#485ac6);filter:brightness(.96)}pre{font:inherit;white-space:pre-wrap;background:#818ac418;padding:10px;border-radius:10px;user-select:text}.notice{position:sticky;top:0;z-index:3;background:var(--aicode-surface,#fff);padding:10px 12px;border:1px solid #8992ad36;border-left:3px solid var(--aicode-primary,#485ac6);border-radius:10px;opacity:1}.pair{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(165px,100%),1fr));gap:6px}.pair label{min-width:0}img{max-width:100%;display:block;max-height:420px;margin:10px auto;border-radius:10px}b{color:var(--aicode-success,#197453)}.warn{color:var(--aicode-error,#c6354a)}
</style>
