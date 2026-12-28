<template>
  <div class="studio">
    <p v-if="message" role="status" class="result sp-hint">{{message}}</p>
    <template v-if="page==='smart'">
      <section class="sp-block">
        <h2>智能行为</h2>
        <SwitchRow v-model="s.smart" title="根据状态选择动作" subtitle="结合性格、心情、精力、时段与常互动时间；优先使用自定义随机池。仅本地决策。" @update:model-value="save"/>
        <SwitchRow v-model="s.follow" title="拖动主宠后同伴跟随" @update:model-value="save"/>
        <SwitchRow v-model="s.gaze" title="移动后面向同伴" @update:model-value="save"/>
        <label>连续工作休息提醒（分钟，0 关闭）<input class="sp-input" type="number" min="0" max="180" v-model.number="s.breakMin" @change="save"></label>
      </section>
      <section class="sp-block"><h2>工作分工与作息</h2>
        <p class="sp-hint">分工只影响工作动作，不会启动新任务。需开启角色的工作联动。作息按分钟检查，移动区域用于自主走动。</p>
        <div v-for="(p,i) in s.team" :key="i" class="sub">
          <b>{{slots[i]}} · {{names[i]}}</b><div class="pair">
          <label>工作职责<select class="sp-input" v-model="p.duty" @change="save"><option v-for="(v,k) in duties" :key="k" :value="k">{{v}}</option></select></label>
          <label>活动区域<select class="sp-input" v-model="p.zone" @change="save"><option v-for="(v,k) in zones" :key="k" :value="k">{{v}}</option></select></label></div>
          <SwitchRow v-model="p.schedule" title="独立作息" @update:model-value="save"/>
          <div class="pair" v-if="p.schedule"><label>入睡<input type="time" v-model="p.bed" class="sp-input" @change="save"></label><label>醒来<input type="time" v-model="p.rise" class="sp-input" @change="save"></label></div>
        </div>
      </section>
      <section class="sp-block"><h2>场景自动化</h2>
        <p class="sp-hint">按列表顺序执行。静音对所有角色生效，定时规则按本地时间、浮窗运行期间触发。</p>
        <article v-for="(r,i) in s.rules" :key="i" class="sub">
          <div class="line"><b>规则 {{i+1}}</b><label><input type="checkbox" v-model="r.enabled" @change="save"> 启用</label><button class="sp-link" @click="s.rules.splice(i,1);save()">移除</button></div>
          <label>触发条件<select v-model="r.on" class="sp-input" @change="save"><option v-for="(v,k) in triggers" :key="k" :value="k">{{v}}</option></select></label>
          <label v-if="r.on==='clock'">时间<input class="sp-input" type="time" v-model="r.time" @change="save"></label>
          <label v-if="r.on==='idle'">空闲分钟<input class="sp-input" type="number" min="1" max="240" v-model.number="r.minutes" @change="save"></label>
          <div class="pair"><label>执行动作<select v-model="r.do" class="sp-input" @change="save"><option v-for="(v,k) in effects" :key="k" :value="k">{{v}}</option></select></label>
          <label v-if="r.do!=='mute'">作用对象<select v-model.number="r.target" class="sp-input" @change="save"><option :value="-1">全体</option><option v-for="(v,j) in slots" :key="v" :value="j">{{v}}</option></select></label></div>
        </article>
        <button class="sp-btn" :disabled="s.rules.length>=16" @click="s.rules.push(newRule());save()">添加规则 · {{s.rules.length}} / 16</button>
      </section>
    </template>
    <template v-else-if="page==='editor'">
      <section class="sp-block"><h2>动作编排</h2>
        <label>编辑角色<select class="sp-input" v-model="actor"><option v-for="a in actors" :key="a.id" :value="a.id">{{a.name}}</option></select></label>
        <p class="sp-hint">仅列出可用动作。更改后自动保存，需将该角色放到桌面才能播放。</p>
        <div class="pair"><label v-for="(v,k) in mapping" :key="k">{{v}}<select v-model="motion.map[k]" class="sp-input" @change="save"><option :value="undefined">自动选择</option><option v-for="n in clips" :key="n" :value="n">{{short(n)}}</option></select></label></div>
        <div class="pair"><label v-for="r in transforms" :key="r.key">{{r.name}} · {{motion[r.key]}}%<input class="sp-slider" type="range" :min="r.min" :max="r.max" v-model.number="motion[r.key]" @change="save"></label></div>
        <button class="sp-link" @click="s.moves[actor]=newMoves();save()">重置该角色的映射与连招</button>
      </section>
      <section class="sp-block"><h2>连续动作</h2>
        <div class="sub" v-for="(step,i) in motion.steps" :key="i">
          <div class="line"><b>第 {{i+1}} 步</b><button class="sp-link" :disabled="!i" @click="up(i)">上移</button><button class="sp-link" @click="motion.steps.splice(i,1);save()">移除</button></div>
          <select class="sp-input" aria-label="连招动作" v-model="step.name" @change="save"><option v-for="n in clips" :key="n" :value="n">{{short(n)}}</option></select>
          <div class="pair"><label>循环 1–5 次<input class="sp-input" type="number" min="1" max="5" v-model.number="step.loops" @change="save"></label><label>间隔 0–5000 ms<input class="sp-input" type="number" min="0" max="5000" v-model.number="step.delay" @change="save"></label></div>
        </div>
        <div class="sp-actions"><button class="sp-btn" :disabled="!clips.length||motion.steps.length>=8" @click="addStep">添加动作</button><button class="sp-btn primary" :disabled="!motion.steps.length||slot<0||saving" @click="command('combo',slot)">播放连招</button></div>
      </section>
      <section class="sp-block"><h2>角色记忆</h2>
        <SwitchRow v-model="s.memory" title="保留最近 6 轮桌宠聊天" subtitle="全局开关。按角色保存在插件本地，后续主动聊天时发送给所选台词模型。关闭即停止读写，旧记录可手动清除。" @update:model-value="save"/>
        <SwitchRow v-model="s.modelAction" title="允许台词模型选择动作" subtitle="只从鼓励、开心、思考、休息和招呼中选择。" @update:model-value="save"/>
        <p>当前角色 · {{actorName}}</p>
        <div v-if="dialog">
          <label>希望它记住的偏好<textarea class="sp-input" v-model="dialog.note" maxlength="300"/></label>
          <button class="sp-btn" :disabled="!s.memory||loading" @click="dialogAction('note')">保存偏好</button>
          <div class="sub" v-for="(turn,i) in dialog.turns" :key="i"><b>我</b> · {{turn.question}}<br><b>{{actorName}}</b> · {{turn.answer}}</div>
          <p v-if="!dialog.turns.length" class="sp-hint">暂无保存的聊天</p>
          <button class="sp-link" @click="dialog=undefined">收起</button>
          <button class="sp-link" :disabled="loading" @click="confirmClear ? dialogAction('clear') : confirmClear=true">{{confirmClear?'确认清除对话和偏好':'清除这只的记忆'}}</button>
        </div>
        <button v-else class="sp-btn" :disabled="loading" @click="dialogAction('read')">查看偏好与对话</button>
        <label>快捷话题（每行一条，最多六条）<textarea class="sp-input" v-model="s.topics" maxlength="400" placeholder="留空使用默认话题" @change="save"/></label>
        <label>角色台词模型服务<select class="sp-input" v-model="profile.provider" @change="profile.model='';save()"><option value="">跟随全局</option><option v-for="v in providers" :key="v.id" :value="v.id">{{v.name}}</option></select></label>
        <label v-if="profile.provider">模型<select class="sp-input" v-model="profile.model" @change="save"><option value="">默认模型</option><option v-for="m in models" :key="m.id" :value="m.id">{{m.displayName||m.id}}</option></select></label>
        <label v-if="settings.voice.tts.provider==='mcp'">角色 MCP 语音工具<input v-model.trim="profile.tool" class="sp-input" placeholder="留空跟随全局" maxlength="150" @change="save"></label>
      </section>
    </template>
    <template v-else>
      <section class="sp-block"><h2>迷你窗口</h2>
        <label>收起形态<select class="sp-input" v-model="s.form" @change="save"><option v-for="(v,k) in forms" :key="k" :value="k">{{v}}</option></select></label>
        <div class="pair"><label>显示 · {{badge.width}} × {{badge.height}} dp<input type="range" :min="s.form==='capsule'?24:16" max="40" class="sp-slider" v-model.number="s.miniSize" @change="save"></label><label>待机颜色<input type="color" class="sp-input" v-model="s.accent" @change="save"></label></div>
        <p class="sp-hint">图案缩小后，仍保留至少 48 × 48 dp 的触摸区域，轻点即可展开。</p>
        <SwitchRow v-model="s.expandDone" title="任务结束后展开" @update:model-value="save"/>
        <SwitchRow v-model="s.restore" title="结束 8 秒后恢复原迷你状态" @update:model-value="save"/>
        <SwitchRow v-model="s.alert" title="任务失败保留提醒，点按确认" @update:model-value="save"/>
        <SwitchRow v-model="s.typewriter" title="气泡逐字显示" @update:model-value="save"/>
        <SwitchRow v-model="s.textBg" title="工作状态文字背景" @update:model-value="save"/>
        <SwitchRow v-model="s.multiline" title="长文字最多两行" subtitle="关闭时自动横向滚动。" @update:model-value="save"/>
        <label v-if="!s.multiline">文字滚动速度 · {{s.textSpeed}}%<input type="range" min="50" max="200" class="sp-slider" v-model.number="s.textSpeed" @change="save"></label>
      </section>
      <section class="sp-block"><h2>快捷菜单排序</h2>
        <div class="line" v-for="(k,i) in s.menu" :key="k"><span>{{menuActions[k]}}</span><button class="sp-link" :disabled="!i" @click="s.menu.splice(i-1,0,...s.menu.splice(i,1));save()">上移</button><button class="sp-link" :disabled="s.menu.length===1" @click="s.menu.splice(i,1);save()">隐藏</button></div>
        <button class="sp-link" @click="s.menu=studio().menu;save()">恢复默认按钮</button>
      </section>
      <section class="sp-block"><h2>性能与语音调度</h2>
        <label>性能模式<select class="sp-input" v-model="settings.performance" @change="save"><option v-for="(v,k) in PERFORMANCE" :key="k" :value="k">{{v.label}}</option></select></label>
        <SwitchRow v-model="s.autoQuality" title="自适应渲染分辨率" subtitle="根据桌宠大小和实际帧率调整，高清模式优先清晰度。" @update:model-value="save"/>
        <label v-for="row in sliders" :key="row.k">{{row.title}} · {{s[row.k]}} {{row.unit}}<input class="sp-slider" type="range" :min="row.min" :max="row.max" v-model.number="s[row.k]" @change="save"></label>
        <p class="sp-hint">素材预算只计算缓存的压缩文件大小，不代表系统总内存用量。台词模型连续失败三次后自动生成暂停五分钟。</p>
      </section>
      <section class="sp-block"><h2>诊断与恢复</h2>
        <div class="line" v-for="(v,i) in names" :key="i"><span>{{slots[i]}} · {{v}}</span><button class="sp-link" :disabled="!settings.roles.slots[i]||saving" @click="command('restart',i)">重启窗口</button></div>
        <div class="sp-actions"><button class="sp-btn" @click="diagnose">生成脱敏报告</button><button class="sp-btn" :disabled="saving" @click="restore">{{confirmRestore?'确认恢复上次设置':'恢复上一版设置'}}</button></div>
        <textarea aria-label="诊断报告" v-if="report" :value="report" class="sp-input" rows="7" readonly/>
        <p class="sp-hint">仅含版本、窗口性能、运行状态与语音服务状态，不含对话、文件路径、角色人设或密钥。恢复仅影响设置。</p>
      </section>
    </template>
    <p v-if="message" class="sp-hint">{{message}}</p>
  </div>
</template>
<script setup lang="ts">
import {computed,ref,watch} from 'vue';
import {duties,zones,mapping,studio,newMoves,newRule,effects,triggers,forms,menuActions,miniBadge} from '../../core/studio';
import {PERFORMANCE,visibleSlots,type PetSettings} from '../../core/settings';
import type {Memory} from '../../speech/memory';
import type {snapshot} from '../../host/companion';
import type {RoleSummary} from './tab-roles.vue';
import SwitchRow from './switch-row.vue';
const props=defineProps<{settings:PetSettings;roles:RoleSummary[];page:string;saving:boolean;clipsDefault:string[];providers:{id:string;name:string;models:{id:string;displayName?:string}[]}[]}>();
const emit=defineEmits<{(e:'save'):void;(e:'restore',v:PetSettings):void}>();
const save=()=>emit('save');
const slots=['主宠','同伴 1','同伴 2'];
const s=computed(()=>props.settings.studio);
const badge=computed(()=>miniBadge(s.value.form,s.value.miniSize));
const actors=computed(()=>[{id:'default',name:props.settings.petName},...props.roles.filter(r=>r.installed)]);
const names=computed(()=>props.settings.roles.slots.map(id=>actors.value.find(a=>a.id===id)?.name||(id?'尚未安装':'未启用')));
const actor=ref(props.settings.roles.slots[0]);
const actorName=computed(()=>actors.value.find(a=>a.id===actor.value)?.name||actor.value);
const slot=computed(()=>visibleSlots(props.settings).indexOf(actor.value));
const clips=computed(()=> (actor.value==='default'?props.clipsDefault:(props.roles.find(r=>r.id===actor.value)?.assets||[]).map(n=>actor.value+'--'+n)).filter(n=>!props.settings.behavior.disabledAnimations.includes(n)));
const motion=computed(()=>s.value.moves[actor.value]??=newMoves());
const profile=computed(()=>s.value.profiles[actor.value]??={model:'',provider:'',tool:''});
const models=computed(()=>props.providers.find(v=>v.id===profile.value.provider)?.models||[]);
const short=(n:string)=>n.split('--').pop();
const transforms=[{name:'速度',key:'speed',min:50,max:200},{name:'缩放',key:'zoom',min:50,max:150},{name:'水平偏移',key:'x',min:-30,max:30},{name:'垂直偏移',key:'y',min:-30,max:30}] as const;
const sliders=[{k:'ram',title:'多窗素材缓存预算',min:8,max:96,unit:'MiB'},{k:'ttl',title:'闲聊排队过期时间',min:5,max:90,unit:'秒'},{k:'workVolume',title:'工作播报相对音量',min:0,max:100,unit:'%'},{k:'idleVolume',title:'闲聊相对音量',min:0,max:100,unit:'%'}] as const;
const loading=ref(false),message=ref(''),dialog=ref<Memory>(),confirmClear=ref(false),confirmRestore=ref(false),report=ref('');
watch(actor,()=>{dialog.value=undefined;confirmClear.value=false;message.value='';});
function up(i:number){const steps=motion.value.steps;steps.splice(i-1,0,...steps.splice(i,1));save();}
function addStep(){motion.value.steps.push({name:clips.value[0],delay:0,loops:1});save();}
async function command(action:string,slot:number){
  try{await aicode.invoke('ui.studio.'+action,{slot});message.value=action==='combo'?'已发送连招':'窗口已重启';}catch(e){message.value=(e as Error).message;}
}
async function dialogAction(action:string){
  loading.value=true;const id=actor.value;
  try{const result=await aicode.invoke<Memory>('ui.studio.memory',{id,action,note:dialog.value?.note||''});
    if(actor.value===id){dialog.value=result;message.value=action==='note'?'偏好已保存':action==='clear'?'已清除':'';}
  }catch(e){message.value=(e as Error).message;}finally{loading.value=false;confirmClear.value=false;}
}
async function diagnose(){
  try{const d=await aicode.invoke<ReturnType<typeof snapshot>>('ui.plus.status');
    report.value=JSON.stringify({version:(await aicode.context()).version,performance:props.settings.performance,windows:d.views.map(v=>v&&({phase:v.phase,cache:v.cache,urls:v.urls,fps:v.fps,ms:v.ms})),voice:d.health,configRecovered:d.recoveredConfig},null,2);
  }catch(e){message.value=(e as Error).message;}
}
async function restore(){
  if(!confirmRestore.value){confirmRestore.value=true;return;}
  confirmRestore.value=false;
  try{const r=await aicode.invoke<{settings:PetSettings}>('ui.studio.previous');emit('restore',r.settings);}catch{message.value='暂时没有有效的配置备份。';}
}
</script>
<style scoped>
.studio{font-size:14px;line-height:1.55;overflow-wrap:anywhere}
.studio label:not(.sp-row){display:block;min-width:0;margin:7px 0}
.studio .pair{display:grid;gap:9px;grid-template-columns:repeat(2,minmax(0,1fr))}.studio .sp-input,.studio .sp-slider{width:100%;min-width:0;display:block;margin-top:5px;box-sizing:border-box}
.studio .line{display:flex;gap:7px;align-items:center;flex-wrap:wrap;justify-content:space-between}.line>:first-child{flex:1;min-width:4rem}
.sub{padding:11px;margin:10px 0;border-radius:12px;background:var(--sp-fill)}.sub b{color:var(--sp-accent)}.result{background:var(--sp-tint);padding:9px;border-radius:10px;position:sticky;top:4px;z-index:2}
@media(max-width:340px){.studio .pair{grid-template-columns:minmax(0,1fr);gap:0}}
</style>
