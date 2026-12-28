<template>
  <div class="work-status" :style="appearance"
    :class="{ multi:studio?.multiline,shade:studio?.textBg,outline: config.outlineBox, bounded: config.textPosition >= 0 && config.textPosition <= 100 }">
    <div ref="line" class="work-status-line">
      <span ref="label" :key="text" class="work-status-inner" :class="{ scrolling: distance > 0 }"
        :style="{ '--travel': distance / 2 + 'px', '--duration': Math.max(2, 1.2 + distance / 65)*100/(studio?.textSpeed||100) + 's', '--steps': steps }"
      >{{ text }}</span>
      <span v-if="clock" ref="time" class="work-status-time">{{ clock }}</span>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { autoOutlineColor, type PetSettings } from '../../core/settings';

const props = defineProps<{ studio?:PetSettings['studio'];config: PetSettings['workStatus']; text: string; clock?: string }>();
const line = ref<HTMLElement>();
const label = ref<HTMLElement>();
const time = ref<HTMLElement>();
const distance = ref(0);
const steps = ref(1);
const edge = ref(0);

// WebView 会限制最小字号。以 20px 排版再缩放，描边与投影按目标像素补偿。
const scale = computed(() => props.config.textSize / 20);
const appearance = computed(() => {
  const { textSize, textPosition, color, outline, outlineColor, shadow } = props.config;
  const ratio = scale.value;
  const y = Math.round(Math.max(1, Math.round(textSize * 0.15)) / ratio);
  const radius = Math.round(Math.max(2, Math.round(textSize * 0.5)) / ratio);
  return {
    '--status-scale': ratio,
    '--status-top': textPosition + '%',
    '--status-edge': edge.value + 'px',
    color,
    WebkitTextStrokeColor: outlineColor || autoOutlineColor(color) + 'e6',
    WebkitTextStrokeWidth: (outline ? Math.max(0.2, outline * 0.009 / ratio) : 0) + 'px',
    textShadow: `0 ${y}px ${radius}px rgba(0, 0, 0, ${shadow * 0.009})`
  };
});

// 文字与行宽都取缩放前的布局尺寸；预览外层的取景缩放不能再算一次。
watch([line, label, time], ([row, text, timer], _, cleanup) => {
  if (!row || !text) return;
  const observer = new ResizeObserver(() => {
    const width = row.clientWidth;
    if (!width) return;
    distance.value = Math.max(0, text.offsetWidth - width);
    steps.value = Math.max(1, Math.ceil(distance.value / (width * 0.8)));
    edge.value = Math.ceil(row.offsetHeight * scale.value / 2) + 2;
    if (timer) timer.style.transform = `scale(${Math.min(1, width / timer.offsetWidth)})`;
  });
  observer.observe(row);
  observer.observe(text);
  if (timer) observer.observe(timer);
  cleanup(() => observer.disconnect());
}, { flush: 'post' });
</script>

<style scoped>
.work-status {
  position: absolute;
  left: 50%;
  top: var(--status-top);
  transform: translate(-50%, -50%);
  width: 100%;
  display: flex;
  justify-content: center;
  overflow: hidden;
  padding: 0 4px;
  box-sizing: border-box;
  z-index: 5;
  pointer-events: none;
  font: 400 20px/1.3 var(--aicode-font-sans, system-ui, sans-serif);
  letter-spacing: normal;
  -webkit-text-size-adjust: none;
  paint-order: stroke fill;
}
.work-status.bounded {
  top: clamp(var(--status-edge), var(--status-top), calc(100% - var(--status-edge)));
}
.work-status.outline .work-status-inner {
  outline: 1px dashed var(--aicode-primary, #4a5bd6);
  outline-color: color-mix(in srgb, var(--aicode-primary, #4a5bd6) 75%, transparent);
  outline-offset: 3px;
  border-radius: 4px;
}
.work-status-line {
  flex: none;
  width: calc(100% / var(--status-scale));
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  align-items: center;
  column-gap: 10px;
  transform: scale(var(--status-scale));
  white-space: nowrap;
}
.work-status-inner,
.work-status-time {
  flex: none;
  width: max-content;
}
.multi .work-status-inner{white-space:normal;overflow-wrap:anywhere;max-width:100%;text-align:center;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.shade .work-status-line{background:var(--aicode-surface,#ffffffe6);border-radius:12px}
.work-status-time {
  font-size: 17px;
  font-variant-numeric: tabular-nums;
}
.work-status-inner.scrolling {
  animation: work-status-marquee var(--duration) linear infinite alternate;
}
@keyframes work-status-marquee {
  0%, 12% { transform: translateX(var(--travel)); }
  88%, 100% { transform: translateX(calc(-1 * var(--travel))); }
}
@media (prefers-reduced-motion: reduce) {
  .work-status-inner.scrolling {
    animation-timing-function: steps(var(--steps), end);
  }
}
</style>
