<template>
  <div ref="box" class="clip-preview">
    <video v-if="url && !error" ref="video" :key="url" :src="url" playsinline muted loop
      @loadeddata="draw" @error="fail" />
    <canvas v-show="!error && ready" ref="canvas" :aria-label="label || entry?.name" />
    <div v-if="visible && ready && settings && frame && statusText" class="status-frame"
      :style="{ width: frame.width + 'px', height: frame.height + 'px', transform: `translate(-50%, -50%) scale(${frameScale})` }">
      <WorkStatus :studio="settings.studio" :config="settings.workStatus" :text="statusText"
        :clock="settings.workDetails && !settings.workStatus.texts.thinking ? '0:00' : ''" />
    </div>
    <span v-if="error || !ready" class="sp-hint">{{ error || '载入中…' }}</span>
  </div>
</template>
<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { entriesFor, slotFrame } from '../../framing';
import { framedRect } from '../../core/geometry';
import { resolveWorkText, type PetSettings } from '../../core/settings';
import WorkStatus from './work-status.vue';
import { bundledUrl, base64ToBlobUrl } from '../assets';

const props = defineProps<{ roleId: string; animation?: string; label?: string; settings?: PetSettings; slot?: number; still?: boolean }>();
const entry = computed(() => {
  const list = entriesFor(props.roleId);
  return props.animation ? list.find(a => a.name === props.animation) : list.find(a => a.cat === 'idle');
});
const frame = computed(() => props.settings && slotFrame(props.settings, props.slot ?? 0));
const frameScale = ref(1);
const statusText = computed(() => {
  const s = props.settings;
  if (!s || props.slot || !s.slots[0].follow || !s.workStatusEnabled || !s.workStatus.textEnabled) return '';
  return resolveWorkText(s, 'thinking', '');
});
const box = ref<HTMLElement>();
const canvas = ref<HTMLCanvasElement>();
const video = ref<HTMLVideoElement>();
const url = ref('');
const ready = ref(false);
const error = ref('');
const inViewport=ref(false),foreground=ref(!document.hidden);
const visible=computed(()=>inViewport.value && foreground.value);
function visibility(){foreground.value=!document.hidden;}
let observer: IntersectionObserver;
function releaseSource() {
  if (url.value.startsWith('blob:')) URL.revokeObjectURL(url.value);
  url.value = '';
}
function fail() {
  releaseSource();
  ready.value = false;
  error.value = '预览不可用';
}
function draw() {
  const c = canvas.value, v = video.value, item = entry.value;
  if (!c || !v || !item || v.readyState < 2 || !box.value || !visible.value) return;
  const w = box.value.clientWidth, h = box.value.clientHeight;
  if (!w || !h) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  if (c.width !== Math.round(w*dpr)) c.width = Math.round(w*dpr);
  if (c.height !== Math.round(h*dpr)) c.height = Math.round(h*dpr);
  const ctx = c.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(dpr,0,0,dpr,0,0);
  ctx.clearRect(0,0,w,h);
  const f = frame.value;
  if (f) {
    const k = Math.min(1.5, (w-8)/f.width, (h-8)/f.height);
    frameScale.value = k;
    const r = framedRect(item, f, f.width, f.height, 1, false);
    ctx.save();
    ctx.translate((w-f.width*k)/2, (h-f.height*k)/2);
    ctx.scale(k,k);
    ctx.beginPath(); ctx.rect(0,0,f.width,f.height); ctx.clip();
    ctx.save();
    const m=props.settings?.studio.moves[props.roleId];
    if(m){ctx.translate(f.width*(.5+m.x/100),f.height*(.5+m.y/100));ctx.scale(m.zoom/100,m.zoom/100);ctx.translate(-f.width/2,-f.height/2);}
    ctx.drawImage(v,r.sx,r.sy,r.sw,r.sh,r.dx,r.dy,r.dw,r.dh);
    ctx.restore();
    ctx.strokeStyle='#8290ab'; ctx.lineWidth=1.5; ctx.setLineDash([4,3]); ctx.strokeRect(0,0,f.width,f.height);
    ctx.restore();
  } else {
    const [x,y,bw,bh] = item.box;
    const k = Math.min(w/bw,h/bh)*0.95;
    ctx.drawImage(v,x,y,bw,bh,(w-bw*k)/2,(h-bh*k)/2,bw*k,bh*k);
  }
  ready.value = true;
  if (props.still) releaseSource();
}
watch([video, visible], ([v, show], _, cleanup) => {
  if (!v || !show) return;
  void v.play().catch(() => {});
  const timer = window.setInterval(draw, 80);
  cleanup(() => {
    window.clearInterval(timer);
    v.pause();
  });
});
// 首帧画好后由画布保留预览，滚出视口只取消还没画出首帧的请求。
watch([entry, () => visible.value || ready.value], async ([clip], _, cleanup) => {
  ready.value = false;
  error.value = '';
  if (!visible.value) return;
  if (!clip) { fail(); return; }
  let active = true;
  cleanup(() => {
    active = false;
    releaseSource();
  });
  try {
    if (clip.core) url.value = bundledUrl(clip.asset);
    else {
      const chunks: string[] = [];
      for (;;) {
        const part = await aicode.invoke<{ data: string; more: boolean }>('ui.pet.preview', { name: clip.name, index: chunks.length });
        if (!active) return;
        chunks.push(part.data);
        if (!part.more) break;
      }
      url.value = base64ToBlobUrl(chunks.join(''),'video/webm');
    }
  } catch { if (active) error.value = '无法读取预览'; }
});
onMounted(() => {
  document.addEventListener('visibilitychange',visibility);
  observer = new IntersectionObserver(([e]) => { inViewport.value = e.isIntersecting; });
  observer.observe(box.value!);
});
onBeforeUnmount(() => {observer.disconnect();document.removeEventListener('visibilitychange',visibility);});
</script>
<style scoped>
.clip-preview { position:relative; display:grid; place-items:center; height:100px; min-width:0; overflow:hidden; }
.clip-preview canvas { position:absolute; width:100%; height:100%; inset:0; }
.status-frame { position:absolute; left:50%; top:50%; overflow:hidden; pointer-events:none; }
.clip-preview video { position:absolute; width:1px; height:1px; opacity:0; pointer-events:none; }
</style>
