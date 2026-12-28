<template>
  <section class="zip">
    <h3>导入角色 ZIP</h3>
    <p class="sp-hint">仅导入有权使用的角色。ZIP 根目录放 idle.webm，可选 click、random、sleep、work、drag、turn 同扩展名文件，单段不超过 512 KiB。可选 role.json：{{example}}。</p>
    <input type="file" aria-label="选择角色 ZIP" accept=".zip,application/zip" :disabled="busy" @change="select"/>
    <p class="sp-hint">文件选择支持 4 MiB。若宿主未打开选择器，可填写工作区路径（ZIP ≤512 KiB）。</p>
    <label>工作区 ZIP<input class="sp-input" placeholder="pet.zip" v-model.trim="path"></label>
    <button type="button" class="sp-btn" :disabled="busy||!path" @click="prepare()">检查工作区 ZIP</button>
    <template v-if="pack">
      <div class="sp-actions"><button v-for="f in pack.files" :key="f.name" class="sp-btn" :disabled="busy" @click="preview(f.name)">{{f.name}} · {{Math.ceil(f.size/1024)}} KiB</button></div>
      <video v-if="url" :src="url" muted loop autoplay playsinline @error="message='无法解码预览，请检查素材'" />
      <label>新角色名称<input class="sp-input" v-model.trim="pack.name" maxlength="24"></label>
      <label>人设（可编辑，使用台词模型时发送）<textarea rows="3" class="sp-input" v-model="pack.persona" maxlength="500"/></label>
      <label>默认音色<input class="sp-input" v-model.trim="pack.voice" maxlength="100"></label>
      <button class="sp-btn primary" :disabled="busy || !pack.name" @click="commit">确认导入</button>
      <button class="sp-link" :disabled="busy" @click="reset">取消</button>
    </template>
    <p class="sp-hint" role="status">{{message}}</p>
  </section>
</template>
<script setup lang="ts">
import {onBeforeUnmount,ref} from 'vue';
import {base64ToBlobUrl} from '../assets';
import type {PetSettings} from '../../core/settings';
import {profile} from '../../core/options';
type Pack={name:string;persona:string;voice:string;id:string;files:{name:string;size:number}[]};
const example='{"name":"小云","persona":"温柔","voice":""}';
const props=defineProps<{settings:PetSettings}>();
const emit=defineEmits<{(e:'saved'):void}>();
const pack=ref<Pack>(),path=ref(''),message=ref(''),url=ref(''),busy=ref(false);
let disposed=false;
function reset(){if(url.value)URL.revokeObjectURL(url.value);url.value='';pack.value=undefined;message.value='';}
onBeforeUnmount(()=>{disposed=true;reset();});
function select(e:Event){const el=e.target as HTMLInputElement;const f=el.files?.[0];el.value='';if(f)void prepare(f);}
async function prepare(file?:File){
  reset();busy.value=true;
  try{
    const id=Date.now().toString(36);
    let result:Pack|undefined;
    if(!file) result=await aicode.invoke<Pack>('ui.studio.zip',{id,path:path.value,last:true});
    else {
      if(!file.size||file.size>4194304)throw new Error('请选择 4 MiB 以内的 ZIP');
      const size=192*1024;
      for(let start=0,index=0;start<file.size;start+=size,index++){
        if(disposed)return;
        const chunk=new Uint8Array(await file.slice(start,start+size).arrayBuffer());let bytes='';
        for(let i=0;i<chunk.length;i+=8192)bytes+=String.fromCharCode(...chunk.subarray(i,i+8192));
        message.value=`正在检查 ${index+1}/${Math.ceil(file.size/size)}`;
        result=await aicode.invoke<Pack>('ui.studio.zip',{id,index,data:btoa(bytes),last:start+size>=file.size});
      }
    }
    if(!result?.files?.length)throw new Error('未读到有效素材');
    pack.value=result;message.value='请核对人设、音色与动画，3 分钟内确认。';await preview('idle.webm');
  }catch(e){message.value=(e as Error).message;}finally{busy.value=false;}
}
async function preview(name:string){
  busy.value=true;
  try{
    let offset=0,base64='';
    do{const p=await aicode.invoke<{data:string;next:number}>('ui.studio.preview',{id:pack.value!.id,name,offset});offset=p.next;base64+=p.data;}while(offset&&!disposed);
    if(disposed)return;
    if(url.value)URL.revokeObjectURL(url.value);url.value=base64ToBlobUrl(base64,'video/webm');
  }catch(e){message.value=(e as Error).message;}finally{busy.value=false;}
}
async function commit(){
  busy.value=true;
  try{
    const {id:zipId,name,persona,voice}=pack.value!;
    const {id}=await aicode.invoke<{id:string}>('ui.plus.import',{zipId,name,persona});
    if(voice)props.settings.plus.profiles[id]={...profile(),voice};
    reset();emit('saved');message.value='已导入，请在角色页选择。';
  }catch(e){message.value=(e as Error).message;}finally{busy.value=false;}
}
</script>
<style scoped>
.zip input,.zip textarea,.zip video {display:block;width:100%;max-width:100%;box-sizing:border-box;margin:6px 0 10px}
.zip video{height:132px;background:var(--sp-fill);border-radius:16px}.zip{overflow-wrap:anywhere}
</style>
