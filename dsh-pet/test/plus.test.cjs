const assert=require('node:assert/strict');
const {test}=require('node:test');
const path=require('node:path');
const build=(file,mocks={})=>{
  const {outputFiles}=require('esbuild').buildSync({entryPoints:[path.resolve(__dirname,'../src',file)],write:false,platform:'node',format:'cjs',bundle:true,external:Object.keys(mocks)});
  const mod={exports:{}};new Function('module','exports','require',outputFiles[0].text)(mod,mod.exports,id=>id in mocks?mocks[id]:require(id));return mod.exports;
};
const {normalizeSettings,forSlot}=build('core/settings.ts');
test('2.0 设置迁移、不同角色尺寸、预算和预设',()=>{
  const s=normalizeSettings({pet:{size:70,snap:true},roles:{slots:['gemini','default','']},plus:{opacity:0,budget:-1,profiles:{gemini:{size:40}},presets:[null,{name:'晚间',roles:['default','',''],points:[{x:-80,y:90}]}]}});
  assert.equal(s.plus.opacity,20);assert.equal(s.plus.budget,0);assert.equal(s.plus.presets[0].points[0].x,0);
  assert.equal(forSlot(s,0).pet.size,40);assert.equal(forSlot(s,1).pet.size,70);
  assert.deepEqual(normalizeSettings(JSON.parse(JSON.stringify(s))).plus,s.plus);
});
test('热点地址保留并在预算收缩时释放旧素材',()=>{
  const a=build('pages/assets.ts');a.rememberUrl('hot','blob:hot');
  for(let i=0;i<50;i++){assert.ok(a.cachedUrl('hot'));a.rememberUrl(String(i),'blob:'+i);}
  a.limitUrls(3);assert.equal(a.urlCount(),3);assert.equal(a.cachedUrl('hot'),'blob:hot');assert.equal(a.cachedUrl('0'),undefined);
});
test('三窗视频缓存合计受限，周年使用本地日期',()=>{
  const {cacheBudget,greeting,localDay}=build('core/options.ts');
  assert.equal(cacheBudget(8,3,true)+2*cacheBudget(8,3,false),10);
  const t=Date.UTC(2026,3,7,22);assert.match(greeting(localDay(-480,t),1,-480,t+365*86400000),/纪念日/);
});
test('并行工具、重放与错误恢复',()=>{
  const {RunTracker}=build('core/run-tracker.ts'),r=new RunTracker();const update=(kind,id,status)=>r.update(kind,'r','s',id,'readFile',status);
  update('runStarted');update('toolStarted','1');assert.equal(update('toolStarted','1'),null);
  update('toolFinished','1','error');update('toolStarted','2');const x=update('toolFinished','2','success');assert.equal(x.calls,2);assert.equal(x.errors,1);assert.equal(x.recovered,true);
});
test('不同窗口语音等上一句真正结束，固定台词复用',async()=>{
  const s=normalizeSettings({roles:{slots:['default','gemini','']},voice:{tts:{provider:'mcp',mcpTool:'test'}}});const calls=[];let count=0;
  const speech=build('speech/index.ts',{'../assetPack':{roleCatalog:()=>[]},'../host/store':{getSettings:()=>s,bondFor:()=>({points:0}),asleep:()=>false,state:{mutedUntil:0}},'../host/overlay':{currentOverlayId:()=>1,PET_SURFACES:['pet','pet2','pet3'],requestPlayback:async(m,p)=>calls.push([p,m.id])},'./mcp-tts':{synthesizeViaMcp:async()=>{count++;return {durationHintMs:100,url:'mock'}}},'./generate':{},'./tts':{}});
  const first=speech.deliverSpeech('晚安',s.voice.tts,'','pet',true),second=speech.deliverSpeech('晚安',s.voice.tts,'','pet2',true);
  await first;assert.deepEqual(calls,[['pet',1]]);speech.finishSpeech('pet',1);await second;speech.finishSpeech('pet2',2);assert.equal(count,1);assert.equal(calls[1][0],'pet2');
});
test('单宠休眠只取消自己的播放与排队，唤醒后不补播旧台词', async () => {
  const settings = normalizeSettings({ roles:{ slots:['default','gemini','default'] }, voice:{ tts:{ provider:'mcp',mcpTool:'test' } } });
  const calls = [], stops = [];
  const speech = build('speech/index.ts', {
    '../assetPack': {roleCatalog:()=>[]},
    '../host/store': {getSettings:()=>settings, bondFor:()=>({points:0}), asleep:()=>false, state:{mutedUntil:0}},
    '../host/overlay': {currentOverlayId:()=>1, PET_SURFACES:['pet','pet2','pet3'], requestPlayback:async(m,p)=>calls.push(p), postOverlay:async(m,p)=>stops.push(p)},
    './mcp-tts': {synthesizeViaMcp:async()=>({durationHintMs:100,url:'mock'})}, './generate':{cancelLines(){}}, './tts':{}
  });
  await speech.deliverSpeech('主宠');
  const cancelled = assert.rejects(speech.deliverSpeech('同伴',settings.voice.tts,'','pet2'), /取消/);
  const next = speech.deliverSpeech('第三只',settings.voice.tts,'','pet3');
  speech.cancelSpeech('pet2');
  assert.deepEqual(stops,[]);
  speech.finishSpeech('pet',1);
  await Promise.all([cancelled,next]);
  assert.deepEqual(calls,['pet','pet3']);
  speech.cancelSpeech('pet3');
  assert.deepEqual(stops,['pet3']);
});
test('大素材在 512 KiB 读取限制内重组，缺片、截断和写入失败可识别', async () => {
  const storage = new Map();
  const hostCall = async (method, {path,base64}) => {
    if (method==='host.fs.list') {
      const entries = [...storage].filter(([key])=>key.startsWith(path+'/')&&!key.slice(path.length+1).includes('/'))
        .map(([key,value])=>({name:key.slice(path.length+1),size:value.length,isDir:false}));
      if (path==='data://assets') entries.push({name:'parts',isDir:true});
      return {entries};
    }
    if (method==='host.fs.writeBinary') {
      const bytes=Buffer.from(base64,'base64');
      assert.ok(bytes.length<=524288);
      storage.set(path,bytes);
    }
    if (method==='host.fs.readBinary') return {base64:storage.get(path)?.toString('base64')||''};
    if (method==='host.fs.stat') return {exists:storage.has(path)};
    if (method==='host.fs.delete') storage.delete(path);
    return {ok:true};
  };
  const files = build('host/asset-files.ts', {'@jieapi/plugin-sdk':{hostCall}});
  const item = require('../assets/catalog.json').items.find(i=>!i.core&&i.bytes>1048576);
  const bytes = Buffer.alloc(item.bytes, 7);
  bytes.writeUInt32BE(0x1a45dfa3);bytes.write('webm V_VP9',4);bytes[bytes.length-1]=33;
  assert.throws(()=>files.checkWebm(bytes.subarray(0,-1),item.bytes), /长度/);
  files.checkWebm(bytes,item.bytes);
  await files.writeDownload(item.name,bytes);
  assert.equal(storage.size,3);
  assert.equal((await files.assetFiles()).find(f=>!f.isDir).size,item.bytes);
  assert.deepEqual(Buffer.from(await files.readAsset(item.name),'base64'),bytes);
  storage.delete(`data://assets/parts/${item.name}.1`);
  assert.ok((await files.assetFiles()).find(f=>!f.isDir).size<item.bytes);
  await assert.rejects(files.readAsset(item.name),/分片/);
  await files.removeParts(item.name);assert.equal(storage.size,1);
  const failed=build('host/asset-files.ts',{'@jieapi/plugin-sdk':{hostCall:async()=>({ok:false})}});
  await assert.rejects(failed.writeDownload(item.name,bytes),/写入失败/);
});
test('本地 WebM 角色导入、重新加载、扫描与拒绝越界目录',async()=>{
  const data=new Map([['demo/idle.webm',require('fs').readFileSync(path.resolve(__dirname,'../assets/animations/idle-001.webm'))]]);
  const hostCall=async(m,q)=>{
    if(m==='host.fs.list')return {entries:[...data].filter(([p])=>p.startsWith(q.path+'/')).map(([p,v])=>({name:p.split('/').pop(),size:v.length}))};
    if(m==='host.fs.readBinary')return {base64:data.get(q.path).toString('base64')};
    if(m==='host.fs.read')return {content:data.get(q.path)};
    if(m==='host.fs.write')data.set(q.path,q.content);if(m==='host.fs.writeBinary')data.set(q.path,Buffer.from(q.base64,'base64'));return {ok:true};
  };
  const a=build('assetPack.ts',{'@jieapi/plugin-sdk':{hostCall,log:()=>{}},'./host/store':{getSettings:()=>normalizeSettings({})},'./host/overlay':{}});
  await a.loadAssetState();await assert.rejects(a.importLocal('../bad','bad'));
  data.set('oversize/idle.webm',Buffer.alloc(524289));
  await assert.rejects(a.importLocal('oversize','Too big'),/512 KiB/);
  const {id}=await a.importLocal('demo','Demo');await a.loadAssetState();const role=a.roleCatalog().find(r=>r.id===id);assert.ok(a.roleInstalled(role));const result=await a.audit();assert.equal(result.bad.length,0);assert.ok(result.sizes.Demo);
});
