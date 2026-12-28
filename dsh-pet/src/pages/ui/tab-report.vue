<template>
  <section class="report">
    <div v-if="!data" class="sp-block" role="status">{{error||'正在汇总本地记录…'}}</div>
    <template v-else>
      <section class="sp-block">
        <h2>工作概览 <small>本地统计</small></h2>
        <div class="tiles"><div v-for="[k,v] in tiles" :key="k"><b>{{v}}</b>{{k}}</div></div>
        <p v-if="!data.live.length" class="sp-hint">当前没有运行中的任务</p>
        <div class="row" v-for="r in data.live" :key="r.number"><b>任务 {{r.number}}</b><span>运行 {{time(now-r.since)}} · 工具 {{r.calls}} 次 · 执行中 {{r.busy}}</span></div>
        <p v-if="data.live.length" class="sp-hint">模型请求 {{data.work.waiting}} 个 · 距最近事件 {{time(now-data.work.last)}}</p>
        <p v-if="data.report" class="sp-hint">上一轮 · {{data.report}}</p>
      </section>
      <section class="sp-block">
        <h2>最近七天</h2>
        <div class="sp-actions"><button v-for="(v,k) in modes" :key="k" class="sp-btn" :class="{primary:metric===k}" @click="metric=k">{{v}}</button></div>
        <div class="chart" :aria-label="modes[metric]">
          <button v-for="d in week" :key="d.day" :aria-pressed="day===d.day" @click="day=d.day"><small>{{fmt(d.value)}}</small><i :style="{height:Math.max(2,d.value/peak*75)+'px'}"/><small>{{date(d.day)}}</small></button>
        </div>
        <p>近七日合计 · {{sum}} {{modes[metric]}}</p>
        <div v-if="current.recorded" class="diary"><b>{{date(current.day)}} · 桌宠日记</b><p>陪你工作了 {{time(current.ms)}}，完成 {{current.tasks}} 个任务，失败 {{current.failed}} 个。{{current.recovered?`工具出错后恢复了 ${current.recovered} 次。`:''}}一起互动 {{current.touches}} 次，完成 {{current.focus}} 次专注。{{current.tasks?'辛苦啦！':'今天也在等你。'}}</p>
        <small>心情 {{current.mood}} · 输入 {{current.input}} / 输出 {{current.output}} Token</small></div>
        <div v-else class="diary">{{date(current.day)}} · 当日没有记录</div>
        <div class="row" v-for="(count,k) in current.groups" :key="k"><span>{{toolLabels[k]}}</span><progress :value="count" :max="current.tools||1"/>{{count}}</div>
        <p class="sp-hint">按设备日期汇总，模型请求结束后更新用量。未收到事件的日期按 0 展示，不读取会话正文。</p>
      </section>
      <details class="sp-block"><summary>心情日历 · 最近 31 天</summary>
        <div class="calendar"><button v-for="d in calendar" :key="d.day" @click="day=d.day" :aria-pressed="day===d.day"><small>{{date(d.day)}}</small><b>{{d.record?.mood??'—'}}</b></button></div>
        <p v-if="current.recorded">{{date(current.day)}} · {{time(current.ms)}} · 完成 {{current.tasks}} 项 · 互动 {{current.touches}} 次</p><p v-else>当日没有记录</p>
      </details>
      <details class="sp-block" open><summary>任务记录 · 最近 50 项</summary>
        <div class="row" v-for="(e,i) in data.history" :key="i"><small>{{stamp(e.at)}}</small><b :class="{failed:e.status==='失败'}">{{e.status}}</b><span>{{time(e.duration)}} · {{e.calls}} 次工具</span></div>
        <p class="sp-hint" v-if="!data.history.length">完成一轮任务后会出现在这里。</p>
      </details>
      <details class="sp-block"><summary>陪伴时间轴</summary><div class="row" v-for="(e,i) in data.events" :key="i"><small>{{stamp(e.at)}}</small><span>{{e.text}}</span></div></details>
    </template>
  </section>
</template>
<script setup lang="ts">
import {computed,onMounted,onBeforeUnmount,ref} from 'vue';
import type {snapshot} from '../../host/companion';
import type {RunTracker} from '../../core/run-tracker';
import {toolLabels} from '../../core/studio';
type Report=ReturnType<typeof snapshot>&{live:ReturnType<RunTracker['live']>};
const data=ref<Report>(),day=ref(0),error=ref(''),now=ref(Date.now());
const modes={ms:'分钟',tokens:'Token',tasks:'成功任务'};
const metric=ref<keyof typeof modes>('ms');
const time=(ms:number)=>`${Math.floor(Math.max(ms,0)/60000)}分${Math.floor(Math.max(ms,0)/1000)%60}秒`;
const date=(day:number)=>new Date(day*86400000).toISOString().slice(5,10).replace('-','/');
const stamp=(at:number)=>new Date(at).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
const fmt=(n:number)=>n<1000?n:n>=1000000?(n/1e6).toFixed(1)+'M':(n/1000).toFixed(1)+'k';
const calendar=computed(()=>Array.from({length:31},(_,i)=>{
  const t=data.value!.today,day=t.day-30+i,record=day===t.day?t:data.value!.days.find(d=>d.day===day);
  const value=!record?0:metric.value==='tokens'?record.input+record.output:metric.value==='ms'?Math.floor(record.ms/60000):record.tasks;
  return {day,record,value};
}));
const current=computed(()=>{
  const d=calendar.value.find(d=>d.day===day.value)||calendar.value[30];
  return {recorded:!!d.record,...(d.record??{day:d.day,ms:0,tasks:0,failed:0,recovered:0,focus:0,touches:0,mood:0,groups:{},input:0,output:0,tools:0})};
});
const week=computed(()=>calendar.value.slice(-7));
const sum=computed(()=>week.value.reduce((n,d)=>n+d.value,0));
const peak=computed(()=>Math.max(1,...week.value.map(d=>d.value)));
const tiles=computed(()=>{const d=data.value!.today;return [['今日分钟',Math.floor(d.ms/60000)],['并行任务',data.value!.live.length],['工具调用',d.tools],['今日 Token',fmt(d.input+d.output)]] as const;});
let timer=0,loading=false;
async function refresh(){
  if(loading||document.hidden)return;loading=true;
  try{const r=await aicode.invoke<Report>('ui.plus.status');if(!r?.today)throw new Error();
    if(!day.value || day.value===data.value?.today.day)day.value=r.today.day;
    data.value={...r,days:r.days||[],live:r.live||[],history:r.history||[],events:r.events||[]};now.value=Date.now();
  }catch{error.value='无法读取统计，请稍后重试。';}finally{loading=false;}
}
onMounted(()=>{void refresh();timer=window.setInterval(refresh,3000);});onBeforeUnmount(()=>window.clearInterval(timer));
</script>
<style scoped>
.report {font-size:14px;line-height:1.6;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.tiles,.chart,.calendar{display:grid;gap:4px;text-align:center;grid-template-columns:repeat(7,minmax(0,1fr))}
.tiles{grid-template-columns:repeat(auto-fit,minmax(87px,1fr));font-size:12px}.tiles div,.diary{background:var(--sp-tint);border-radius:12px;padding:10px}.tiles b{display:block;font-size:21px;color:var(--sp-accent)}
.chart{align-items:end;margin-top:14px}.report button:not(.sp-btn){border:0;border-radius:7px;background:var(--sp-fill);color:inherit;padding:6px 0;font:inherit;min-width:0}.report button[aria-pressed=true]{background:var(--sp-tint);color:var(--sp-accent)}
.chart i{display:block;margin:4px auto;width:48%;background:var(--sp-primary);border-radius:5px 5px 1px 1px}.calendar b,.chart small,.calendar small{display:block;font-size:clamp(9px,2.6vw,12px)}.row{display:flex;justify-content:space-between;gap:6px;align-items:center;flex-wrap:wrap;padding:7px 0;border-bottom:1px solid var(--sp-line)}.failed{color:var(--sp-error)}.row small{color:var(--sp-muted)}summary{font-weight:650;cursor:pointer}.calendar{margin:10px 0}.diary p{margin:4px 0}
</style>
