<template>
  <section class="quick-menu" aria-label="桌宠快捷菜单" @input="emit('activity')" @click="emit('activity')">
    <div class="quick-title"><strong>{{ name }}</strong><button class="close" @click="emit('close')">收起</button></div>
    <template v-if="chat">
      <div class="chat-text" role="status">{{ asking ? '正在思考…' : answer || (studio.memory?'将发送本次输入、人设、偏好和本角色最近 6 轮对话。':'只发送本次输入与角色人设，每次占用一次台词模型额度。') }}</div>
      <button v-for="prompt in topics" :key="prompt" @click="question=prompt" :disabled="asking">{{ prompt }}</button>
      <textarea v-model="question" rows="2" maxlength="240" aria-label="和这只桌宠聊天" placeholder="输入消息或选上方话题" :disabled="asking" />
      <button @click="chat=false">返回菜单</button>
      <button class="close" :disabled="sleeping || asking || !question.trim()" @click="emit('ask',question.trim())">发送给台词模型</button>
    </template>
    <template v-else>
    <nav><button v-for="t in ['互动','工作','更多']" :key="t" :aria-pressed="tab===t" @click="tab=t">{{t}}</button></nav>
    <template v-if="tab==='互动'">
      <div v-if="needSteps && !studio.moves[roleId]?.steps.length" class="stats combo-hint" role="status">请先在「桌宠设置 → 编排」中选择这只桌宠，点击「添加动作」，再播放连招。</div>
      <div v-else class="stats">{{ sleeping?'睡梦中':feeling }} · 心情 {{ mood }} · 精力 {{ energy }}</div>
      <button v-for="key in studio.menu" :key="key" @click="pick(key)" :disabled="sleeping && !['mini','nap'].includes(key)">{{key==='nap'&&sleeping?'叫醒这只':menuActions[key]}}</button>
    </template>
    <template v-else-if="tab==='工作'">
      <div class="summary"><b>{{label}} · {{elapsed}}</b><br>任务 {{info.parallel}} · 工具 {{info.calls}} 次<br>Token {{info.input}} 入 / {{info.output}} 出</div>
      <button @click="emit('action','pet.focus')">{{ timing?'停止计时':'开始专注' }}</button>
      <button :disabled="!info.active" @click="emit('action','pet.roundQuiet')">{{info.quiet?'结束安静':'本轮安静'}}</button>
      <button @click="emit('action','mini')">迷你模式</button>
      <button @click="emit('action','pet.openSettings')">报告指引</button>
    </template>
    <template v-else>
    <button @click="emit('action','pet.toggleSleep')">全体睡眠 / 唤醒</button>
    <button v-if="!primary" @click="emit('action','pet.swap')">设为主宠</button>
    <button @click="emit('action','pet.arrange')">重新排列</button>
    <label class="duration">临时操作的时长<select v-model="minutes"><option v-for="m in ['5','15','30','60']" :key="m" :value="m">{{ m }} 分钟</option></select></label>
    <button @click="emit('action','pet.mute',{minutes})">{{ muted ? '取消临时静音' : `静音 ${minutes} 分钟` }}</button>
    <button @click="emit('action','pet.snooze',{minutes})">隐藏 {{ minutes }} 分钟</button>
    <select aria-label="切换角色" :value="roleId" @change="emit('action','pet.choose',{roleId:($event.target as HTMLSelectElement).value})"><option v-for="r in choices" :key="r.id" :value="r.id">{{ r.name }}</option></select>
    <select aria-label="切换场景" :value="scene" @change="emit('action','pet.choose',{scene:($event.target as HTMLSelectElement).value})"><option v-for="(label,id) in SCENES" :key="id" :value="id">{{ label }}</option></select>
    <button class="stats" @click="emit('action','pet.openSettings')">设置指引</button>
    </template>
    </template>
  </section>
</template>
<script setup lang="ts">
import {ref,computed,nextTick} from 'vue';
import {menuActions,type Studio} from '../../core/studio';
import { SCENES } from '../../core/settings';
const minutes=ref('15');
const chat=ref(false), question=ref('');
const tab=ref('互动');
const needSteps=ref(false);
const topics=computed(()=>props.studio.topics.trim()?props.studio.topics.split('\n').map(t=>t.trim().slice(0,60)).filter(Boolean).slice(0,6):['今天心情如何？','给我打打气']);
function pick(key:keyof typeof menuActions){
  if (key==='combo' && !props.studio.moves[props.roleId]?.steps.length) {
    needSteps.value=true;
    void nextTick(()=>document.querySelector('.quick-menu')?.scrollTo(0,0));
    return;
  }
  if(key==='chat')chat.value=true;
  else if(key==='nap')emit('action','pet.nap');
  else if(key==='combo'||key==='mini')emit('action',key);
  else emit('action','pet.interact',{kind:key});
}
const props=defineProps<{ studio:Studio;primary:boolean;info:{active:boolean;quiet:boolean;input:number;output:number;parallel:number;calls:number};elapsed:string;label:string;asking:boolean;answer:string;name:string;mood:number;sleeping:boolean;muted:boolean;choices:Array<{id:string;name:string}>;roleId:string;scene:string;feeling:string;energy:number;timing:boolean }>();
const emit=defineEmits<{(event:'activity'):void;(event:'ask',text:string):void;(event:'close'):void;(event:'action',type:string,data?:Record<string,string>):void}>();
</script>
<style scoped>
.quick-menu {
  width: min(252px, calc(100% - 48px));
  height: min(304px, calc(100% - 48px));
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  overflow: auto;
  overscroll-behavior: contain;
  padding: 0 10px 12px;
  gap: 6px;
  font-size: 13px;
  background: var(--aicode-surface, #fcfcff);
  color: var(--aicode-on-surface, #252638);
  border-radius: 18px;
  border: 1px solid #8491bc40;
  box-shadow: 0 7px 20px #17224d30, 0 2px 4px #17224d12;
  touch-action: pan-y;
}
.quick-menu button,.quick-menu select{font:inherit;border:none;background:color-mix(in srgb,currentColor 8%,transparent);color:inherit;min-width:0;min-height:40px;border-radius:11px}
.stats,.quick-title,.duration,.chat-text,.quick-menu textarea{grid-column:1/-1}
.chat-text{overflow-wrap:anywhere;line-height:1.5;max-height:78px;overflow:auto}
.quick-menu textarea{width:100%;font:inherit;resize:none;padding:7px;background:transparent;color:inherit;border:1px solid #8888;border-radius:10px;user-select:text;-webkit-user-select:text}
.quick-menu button:disabled{opacity:.5}
.quick-title strong{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.quick-title button{flex-shrink:0}
.quick-title,.duration{display:flex;align-items:center;justify-content:space-between;gap:6px}
nav,.summary{grid-column:1/-1}.summary{background:#8894c418;padding:9px;border-radius:12px;line-height:1.6;font-variant-numeric:tabular-nums}
nav{display:flex;gap:3px}nav button{flex:1}.quick-menu nav button[aria-pressed=true]{background:var(--aicode-primary,#4454bb);color:var(--aicode-on-primary,white)}
.quick-menu{align-content:start}.quick-menu button{overflow-wrap:anywhere}.quick-title{z-index:2;position:sticky;top:0;background:inherit;padding:6px 0}
.quick-menu .close{padding:4px 16px;background:#4454bb;color:white}
.stats{text-align:center;padding:4px;opacity:.85}
.stats.combo-hint { text-align:left; padding:9px 11px; line-height:1.55; overflow-wrap:anywhere; background:#7581d51c; border-radius:10px; opacity:1; }
</style>
