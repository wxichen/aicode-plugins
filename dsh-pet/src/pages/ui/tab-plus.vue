<template>
  <div class="plus">
    <section class="sp-block">
      <h2>今日协作</h2>
      <div v-if="data" class="metrics">
        <div v-for="row in metrics" :key="row[0]"><strong>{{row[1]}}</strong><small>{{row[0]}}</small></div>
      </div>
      <p v-if="data?.work.parallel">并行任务 {{data.work.parallel}} · 模型请求 {{data.work.waiting}} · 工具 {{data.work.calls}} 次 · {{Math.max(0, Math.floor((now-data.work.last)/1000))}} 秒前收到事件</p>
      <p v-if="data?.report" class="sp-hint">上一轮 · {{data.report}}</p>
      <p class="sp-hint">统计来自运行事件，Token 在模型请求结束后更新，未上报的用量不计。AI 运行时长每分钟结算。</p>
      <SwitchRow v-model="o.tokens" title="浮窗显示 Token 用量" subtitle="工作详情开启时显示" @update:model-value="save" />
      <SwitchRow v-model="o.summary" title="完成时展示本轮汇总" subtitle="用时、工具次数和 Token" @update:model-value="save" />
      <div class="pair"><label>专注（分钟）<input type="number" class="sp-input" min="1" max="120" v-model.number="o.focus" @change="save"></label><label>休息（分钟）<input type="number" class="sp-input" min="1" max="45" v-model.number="o.rest" @change="save"></label></div>
      <button class="sp-btn" :disabled="busy||saving||!settings.pet.enabled" @click="act('focus')">{{data?.focusEnd?`停止${data.resting?'休息':'专注'} · ${remaining}`:'开始专注'}}</button>
    </section>
    <p v-if="message" class="sp-warn result" role="status">{{message}}</p>
    <details class="sp-block" open><summary>角色与聊天</summary>
      <label>选择角色<select class="sp-input" v-model="selected" @change="reply=''">
        <option value="default">{{settings.petName}} · 默认</option><option v-for="r in roles" :key="r.id" :value="r.id">{{r.name}}</option>
      </select></label>
      <div class="pair"><label>性格<select class="sp-input" v-model="person.style" @change="save"><option v-for="v in styles" :key="v">{{v}}</option></select></label>
      <label>怎么称呼你<input class="sp-input" v-model.trim="person.address" maxlength="24" placeholder="主人" @change="save"></label></div>
      <label>专属人设<textarea class="sp-input" rows="2" v-model="person.persona" maxlength="500" placeholder="留空沿用角色原设" @change="save" /></label>
      <label>专属音色<input class="sp-input" v-model.trim="person.voice" maxlength="100" placeholder="填写当前 TTS / MCP 支持的音色名" @change="save"></label>
      <div class="pair"><label>大小 · {{person.size||'跟随槽位'}}<input class="sp-slider" type="range" min="20" max="100" v-model.number="person.size" @change="save"></label><label>动作频率 · {{person.frequency}}%<input class="sp-slider" type="range" min="0" max="300" step="10" v-model.number="person.frequency" @change="save"></label></div>
      <button class="sp-link" @click="person.size=0;save()">跟随槽位大小</button>
      <p class="sp-hint">每 30 点亲密度升一级。达到 2 级后每第 5 次互动轻点可触发特别回应。精力按工作、空闲和睡眠恢复变化。</p>
      <template v-if="slot>=0">
        <button class="sp-btn ghost" :disabled="busy" @click="act('nap',{slot})">{{data?.naps[slot]?'唤醒这只':'单独睡眠'}}</button>
        <label>和这只桌宠说句话<textarea class="sp-input" rows="2" maxlength="240" v-model="question" :placeholder="settings.studio.memory?'附带本角色偏好与最近 6 轮桌宠聊天':'只发送本次输入与人设，不读取会话'"/></label>
        <button class="sp-btn" :disabled="!question.trim()||busy||saving" @click="ask">发送给台词模型</button>
        <p v-if="reply" role="status" class="answer">{{reply}}</p>
      </template><p v-else class="sp-hint">在角色页将它放入槽位后即可聊天。</p>
      <p class="sp-hint">今天已发起 {{data?.today.lines||0}} / {{o.budget}} 次台词模型请求（含聊天）。</p>
      <div v-for="(minutes,key) in data?.friends" :key="key" class="sp-hint">{{key}} · 同行 {{minutes}} 分钟 · {{minutes>=60?'老搭档':'新伙伴'}}</div>
    </details>
    <details class="sp-block"><summary>台词、气泡与语音</summary>
      <label>自动回应方式<select class="sp-input" v-model="o.output" @change="save"><option v-for="(title,id) in outputs" :key="id" :value="id">{{title}}</option></select></label>
      <p class="sp-hint">仅文字或文字和语音可在未配置 TTS 时使用台词模型。手动试听和 AI 指令朗读独立于自动回应。</p>
      <label>每天模型调用上限（0 停用）<input class="sp-input" type="number" min="0" max="1000" v-model.number="o.budget" @change="save"></label>
      <label v-for="field in voiceSliders" :key="field.key">{{field.label}} · {{o[field.key]}}<input class="sp-slider" type="range" :min="field.min" :max="field.max" v-model.number="o[field.key]" @change="save"></label>
      <label>气泡底色 <input type="color" v-model="o.bubbleColor" @change="save"></label>
      <SwitchRow title="语音失败时用文字回应" v-model="o.fallback" @update:model-value="save"/>
      <label>自定义台词<textarea rows="5" class="sp-input" maxlength="3000" v-model="o.lines" placeholder="feed:好吃！&#10;idle:喝一口水吧。" @change="save"/></label>
      <p class="sp-hint">每行一条，英文冒号分隔。idle 空闲、headpat 摸头、feed 喂食、cheer 鼓励、wake 唤醒、success 成功、error 失败。优先于自动生成。</p>
      <p v-if="data" class="sp-hint">模型：{{data.health.model}} · 合成：{{data.health.tts}} · 浮窗：{{data.health.play}}</p>
    </details>
    <details class="sp-block"><summary>互动与悬浮窗</summary>
      <SwitchRow v-for="item in toggles" :key="item.key" v-model="o[item.key]" :title="item.label" :subtitle="item.note" @update:model-value="save"/>
      <label v-for="field in viewSliders" :key="field.key">{{field.label}} · {{o[field.key]}}<input class="sp-slider" type="range" :min="field.min" :max="field.max" v-model.number="o[field.key]" @change="save"></label>
      <p class="sp-hint">双击桌宠打开菜单，点菜单周围的空白即可收起。选择迷你模式后，单击恢复。快速滑动在拖动松手时识别，可在行为页绑定。</p>
      <template v-if="o.diagnostics"><div v-for="(v,i) in data?.views" :key="i" class="sp-hint"><span v-if="v">槽位 {{i+1}} · {{v.phase}} · 绘制 {{v.fps}} fps · 视频 {{v.cache}} / 地址 {{v.urls}} · 动作加载 {{v.ms}} ms</span></div></template>
    </details>
    <details class="sp-block"><summary>组合与位置</summary>
      <label>启动时轮换主宠<select class="sp-input" v-model="o.rotation" @change="save"><option v-for="(title,id) in rotations" :key="id" :value="id">{{title}}</option></select></label>
      <div class="sp-actions"><button v-for="(label,mode) in layouts" class="sp-btn ghost" :key="mode" @click="act('arrange',{mode})">{{label}}</button></div>
      <label>当前组合命名<input class="sp-input" maxlength="30" v-model.trim="presetName" placeholder="如：阅读"/></label>
      <button class="sp-btn" :disabled="busy||saving||o.presets.length>=12" @click="capture">保存当前组合和位置</button>
      <div v-for="(p,i) in o.presets" :key="i" class="preset"><span>{{p.name}}</span><button class="sp-link" :disabled="saving||busy" @click="apply(i)">应用</button><button class="sp-link" @click="o.presets.splice(i,1);save()">移除</button></div>
    </details>
    <details class="sp-block"><summary>素材检查与导入</summary>
      <p class="sp-hint">检查文件大小、缺片和下载失败项。旧版超过 512 KiB 的单文件可用「修复可下载项」重新分片下载。深度检查会逐个读取文件头。</p>
      <div class="sp-actions"><button class="sp-btn" :disabled="busy" @click="inspect(false)">检查占用与异常</button><button class="sp-btn ghost" :disabled="busy" @click="inspect(true)">深度检查</button><button v-if="checking" class="sp-link" @click="checking=false">停止</button></div>
      <p class="sp-hint" v-for="(size,key) in audit?.sizes" :key="key">{{key}} · {{(size/1048576).toFixed(2)}} MiB</p>
      <p v-if="audit?.bad.length" class="sp-hint">重新下载约 {{(audit.bad.reduce((total,n)=>total+(audit?.estimates?.[n]||0),0)/1048576).toFixed(2)}} MiB（不含重试）</p>
      <button v-if="audit?.bad.length" class="sp-btn" :disabled="busy" @click="repair(audit.bad)">修复可下载项</button>
      <div v-for="name in audit?.bad" :key="name" class="preset"><span>{{name}}</span><button v-if="!name.startsWith('local-')" class="sp-link" :disabled="busy" @click="repair([name])">重试</button><small v-else>请重新导入</small></div>
      <RoleImport :settings="settings" @saved="emit('save');emit('refresh')" />
      <h3>按目录导入</h3><p class="sp-hint">填写执行环境中的工作区目录。放入自己有权使用的 640×360 透明 VP8 / VP9 WebM，每段 ≤512 KiB。必需 idle.webm，可选 click、random、sleep、work、drag、turn（同扩展名）。</p>
      <label>角色名<input class="sp-input" v-model.trim="localName" maxlength="24"/></label><label>素材目录<input class="sp-input" v-model.trim="path" placeholder="如：my-pet"/></label>
      <button class="sp-btn" :disabled="busy||!path||!localName" @click="importRole">导入角色</button>
    </details>
    <details class="sp-block"><summary>配置备份</summary>
      <p class="sp-hint">复制配置文本保存或粘贴恢复。含自定义人设及台词，不含语音服务配置、密钥、下载源、聊天、素材文件或陪伴记录。导入后需单独安装角色。</p>
      <textarea class="sp-input" rows="5" aria-label="配置文本" v-model="backup" maxlength="512000"/>
      <div class="sp-actions"><button class="sp-btn ghost" @click="exportConfig">生成配置文本</button><button class="sp-btn" :disabled="!backup||busy||saving" @click="restoreConfig">{{confirming?'确认应用配置':'检查导入'}}</button></div>
    </details>
  </div>
</template>
<script setup lang="ts">
import {computed,ref,onMounted,onBeforeUnmount,watch} from 'vue';
import {outputs,rotations,styles,profile} from '../../core/options';
import {normalizeSettings,visibleSlots,type PetSettings} from '../../core/settings';
import type {snapshot} from '../../host/companion';
import type {audit as auditFn} from '../../assetPack';
import type {RoleSummary} from './tab-roles.vue';
import SwitchRow from './switch-row.vue';
import RoleImport from './role-import.vue';
const props=defineProps<{settings:PetSettings;roles:RoleSummary[];saving:boolean}>();
const emit=defineEmits<{(e:'save'):void;(e:'refresh'):void}>();
const settings=computed(()=>props.settings),o=computed(()=>settings.value.plus);
const data=ref<ReturnType<typeof snapshot>>(),audit=ref<Awaited<ReturnType<typeof auditFn>>>();
const selected=ref(settings.value.roles.slots[0]),person=computed(()=>o.value.profiles[selected.value]??=profile());
const slot=computed(()=>visibleSlots(settings.value).indexOf(selected.value));
const question=ref(''),reply=ref(''),message=ref(''),busy=ref(false),now=ref(Date.now()),checking=ref(false);
const presetName=ref(''),backup=ref(''),confirming=ref(false),localName=ref(''),path=ref('');
const remaining=computed(()=>{const sec=Math.max(0,Math.ceil(((data.value?.focusEnd||0)-now.value)/1000));return Math.floor(sec/60)+':'+String(sec%60).padStart(2,'0');});
const metrics=computed(()=>{const d=data.value!.today;return [['AI 分钟',Math.floor(d.ms/60000)],['成功 / 失败',`${d.tasks} / ${d.failed}`],['工具 / 异常',`${d.tools} / ${d.errors}`],['输入 Token',d.input],['输出 Token',d.output],['专注次数',d.focus]];});
const voiceSliders=[{key:'volume',label:'语音音量 %',min:0,max:100},{key:'bubbleSize',label:'气泡字号',min:9,max:22},{key:'bubbleSeconds',label:'显示秒数',min:2,max:20},{key:'bubbleOpacity',label:'背景不透明度 %',min:20,max:100}] as const;
const viewSliders=[{key:'opacity',label:'桌宠不透明度 %',min:20,max:100},{key:'tapMs',label:'连点间隔 ms',min:180,max:500},{key:'shrink',label:'空闲收缩分钟（0 关闭）',min:0,max:60}] as const;
const toggles=[
 {key:'adaptive',label:'智能降帧',note:'空闲 2 / 10 分钟分级降低绘制频率'},
 {key:'deepSleep',label:'深度睡眠',note:'睡眠 30 秒后保留静态画面并暂停解码'},
 {key:'greeting',label:'每日问候',note:'按时间、重逢、节日和周年回应'},
 {key:'banter',label:'同伴对话',note:'需开启同伴互动，空闲时最多每十分钟一次'},
 {key:'walk',label:'自主走动',note:'日常随机动作时小步移动'},
 {key:'dragEffect',label:'拖动回应',note:'根据方向、速度与距离回应'},
 {key:'edge',label:'贴边收起',note:'吸附后切换到「高级」中选定的迷你形态'},
 {key:'lock',label:'锁定拖动',note:'保留点击，暂停手动拖动和自主走动'},
 {key:'preventOverlap',label:'自动避让',note:'拖动结束后尝试寻找空位'},
 {key:'background',label:'仅在 AiCode 后台显示',note:'优先于始终置顶'},
 {key:'diagnostics',label:'绘制诊断',note:'每三秒采样一次，显示各窗口实际绘制次数'}
] as const;
const layouts={line:'靠左排列',edges:'左右分布',reset:'恢复位置'};
let timer=0,polling=false;
async function refresh(){if(polling||document.hidden)return;polling=true;try{const result=await aicode.invoke<ReturnType<typeof snapshot>>('ui.plus.status');if(result?.today)data.value=result;}catch{message.value='读取协作统计失败';}finally{polling=false;}}
onMounted(()=>{void refresh();timer=window.setInterval(()=>{now.value=Date.now();void refresh();},2500);});
onBeforeUnmount(()=>{window.clearInterval(timer);checking.value=false;});
function save(){settings.value.quietHours.offset=new Date().getTimezoneOffset();emit('save');}
async function run(job:()=>Promise<void>){if(busy.value)return;busy.value=true;message.value='';try{await job();await refresh();}catch(e){message.value=(e as Error).message;}finally{busy.value=false;}}
function act(id:string,args:Record<string,string|number>={}){return run(async()=>{await aicode.invoke('ui.plus.'+id,args);});}
function ask(){return run(async()=>{const id=selected.value;reply.value='正在思考…';try{const r=await aicode.invoke<{text:string}>('ui.plus.ask',{slot:slot.value,text:question.value});if(selected.value===id)reply.value=r.text;}catch(e){reply.value='';throw e;}});}
function capture(){return run(async()=>{
  await aicode.invoke('ui.plus.arrange',{mode:'measure'});await new Promise(r=>setTimeout(r,450));
  const d=await aicode.invoke<ReturnType<typeof snapshot>>('ui.plus.status');
  const points=d.views.map(v=>({x:v?.x||0,y:v?.y||0}));
  o.value.presets.push({name:presetName.value||`组合 ${o.value.presets.length+1}`,roles:[...settings.value.roles.slots],points});save();presetName.value='';
});}
function apply(index:number){return run(async()=>{
  const preset=o.value.presets[index];if(preset.roles.some(id=>id && id!=='default'&&!props.roles.some(r=>r.id===id&&r.installed)))throw new Error('请先安装组合中的所有角色');
  settings.value.roles.slots=[...preset.roles];save();
  await new Promise(r=>setTimeout(r,400));
  if(props.saving)await new Promise<void>(resolve=>{const stop=watch(()=>props.saving,v=>{if(!v){stop();resolve();}});});
  await aicode.invoke('ui.plus.arrange',{mode:'preset',index});
});}
function inspect(deep:boolean){return run(async()=>{
  const result=await aicode.invoke<Awaited<ReturnType<typeof auditFn>>>('ui.plus.audit');audit.value=result;
  if(deep){checking.value=true;for(const name of result.names){if(!checking.value)break;
    message.value='检查 '+name;
    try{const r=await aicode.invoke<{data:string}>('ui.pet.preview',{name,index:0});if(!r.data.startsWith('GkXfow')&&!atob(r.data.slice(0,8)).startsWith('\x1a\x45\xdf\xa3'))throw new Error();}catch{if(!result.bad.includes(name))result.bad.push(name);}
  }checking.value=false;}
  message.value=`已列出 ${result.names.length} 段，异常或下载失败 ${result.bad.length} 段`;
});}
function repair(names:string[]){return run(async()=>{
  for(const name of [...names]){if(name.startsWith('local-'))continue;message.value='修复 '+name;
    try{await aicode.invoke('ui.plus.retry',{name});if(audit.value)audit.value.bad=audit.value.bad.filter(n=>n!==name);}catch{continue;}}
  message.value=`剩余 ${audit.value?.bad.length} 项`;emit('refresh');
});}
function importRole(){return run(async()=>{await aicode.invoke('ui.plus.import',{name:localName.value,path:path.value});emit('refresh');message.value='已导入，请到角色页选择槽位。';});}
watch(backup,()=>confirming.value=false);
function exportConfig(){
  const {voice,assetSource,studio,...config}=settings.value;
  const {profiles,memory,...preferences}=studio;
  backup.value=JSON.stringify({format:'dsh-pet/1',config:{...config,studio:preferences}});
}
function restoreConfig(){try{
  const obj=JSON.parse(backup.value);if(obj?.format!=='dsh-pet/1'||!obj.config?.pet||!obj.config?.roles)throw new Error();
  if(!confirming.value){confirming.value=true;message.value='将替换外观、角色、行为等偏好，请确认来源可信。';return;}
  const s=settings.value;Object.assign(s,normalizeSettings({...obj.config,studio:{...obj.config.studio,profiles:s.studio.profiles,memory:s.studio.memory},voice:s.voice,assetSource:s.assetSource}));save();confirming.value=false;message.value='已应用，请检查保存状态。';
}catch{message.value='配置格式无效';}}
</script>
<style scoped>
.plus{min-width:0;display:grid;gap:12px;overflow-wrap:anywhere}
.plus .sp-block{min-width:0;margin:0}
.plus summary{cursor:pointer;font-weight:650;line-height:1.7}
.plus details[open] summary{margin-bottom:14px}
.plus label:not(.sp-row){display:block;min-width:0;margin:10px 0;line-height:1.6;font-size:14px}
.plus .sp-input,.plus .sp-slider{box-sizing:border-box;display:block;width:100%;min-width:0;margin-top:5px}
.plus textarea{resize:vertical;min-height:62px;font:inherit}
.metrics,.pair{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
.metrics>div,.answer{padding:12px;border-radius:13px;background:color-mix(in srgb,currentColor 6%,transparent)}
.metrics strong,.metrics small{display:block;font-variant-numeric:tabular-nums}
.metrics strong{font-size:17px}.metrics small{opacity:.75;margin-top:4px}
.preset{display:flex;align-items:center;gap:8px;margin-top:10px}.preset span{flex:1;min-width:0}
.result{position:sticky;top:8px;z-index:2;background:var(--aicode-surface,#fff)}
</style>
