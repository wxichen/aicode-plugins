'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const path=require('node:path');
function build(file,mocks={}){
  const esbuild=require(path.join(__dirname,'..','node_modules','esbuild'));
  const out=esbuild.buildSync({entryPoints:[path.join(__dirname,'..','src',file)],bundle:true,write:false,platform:'node',format:'cjs',external:Object.keys(mocks)}).outputFiles[0].text;
  const mod={exports:{}};new Function('module','exports','require',out)(mod,mod.exports,id=>id in mocks?mocks[id]:require(id));return mod.exports;
}
test('3.0 智能决策不重复、按精力与性格选择动作',()=>{
 const s=build('core/studio.ts');
 assert.equal(s.toolGroup('readFile'),'read');assert.equal(s.toolGroup('browser.navigate'),'browser');assert.equal(s.toolGroup('terminal.exec'),'terminal');
 const low=s.smartChoice([{name:'原地小憩',cat:'random'},{name:'工作状态-思考冒泡',cat:'random'}],[],'活泼',10,80,23,.01);
 assert.equal(low.name,'原地小憩');
 const high=s.smartChoice([{name:'工作状态-雀跃庆祝',cat:'random'},{name:'工作状态-思考冒泡',cat:'random'}],['工作状态-雀跃庆祝'],'活泼',80,90,12,.01);
 assert.equal(high.name,'工作状态-思考冒泡');
});
test('3.0 设置迁移限制规则、菜单与角色映射',()=>{
 const s=build('core/studio.ts');
 const x=s.studio({team:[{duty:'model',zone:'right',bed:'22:30',rise:'07:00',schedule:true}],rules:[{on:'clock',do:'mini',target:2,time:'09:00',enabled:true},{on:'bad',do:'shell'}],menu:['chat','chat','bad'],moves:{default:{speed:999,steps:[{name:'a',loops:20,delay:-1}]}}});
 assert.equal(x.team[0].duty,'model');assert.equal(x.team[0].zone,'right');assert.equal(x.team[0].bed,'22:30');
 assert.equal(x.rules.length,1);assert.equal(x.rules[0].target,2);assert.deepEqual(x.menu,['chat']);assert.equal(x.moves.default.speed,200);assert.equal(x.moves.default.steps[0].loops,5);assert.equal(x.moves.default.steps[0].delay,0);
});
test('迷你尺寸区分旧窗口与可见图案，重复读取不会再缩小',()=>{
 const {studio,miniBadge}=build('core/studio.ts');
 for(const [value,want] of [[undefined,28],[48,26],[52,28],[88,40],[16,16],[32,32],[40,40]]){
  const s=studio({miniSize:value});assert.equal(s.miniSize,want);assert.equal(studio(s).miniSize,want);
 }
 assert.deepEqual(miniBadge('capsule',28),{width:84,height:28});
 assert.equal(miniBadge('capsule',16).height,24);
 for(const form of ['dot','avatar'])assert.deepEqual(miniBadge(form,16),{width:16,height:16});
});
test('放大菜单时按原窗口居中，关闭时不沿用被宿主挤到边缘后的坐标',()=>{
 const {centeredPosition}=build('core/geometry.ts');
 const box={width:166,height:118,x:77,y:301};
 assert.deepEqual(centeredPosition(box,312,396),{x:4,y:162});
 assert.deepEqual(centeredPosition(box,166,118),{x:77,y:301});
 assert.deepEqual(centeredPosition(box,48,48),{x:136,y:336});
 const mini=centeredPosition({...box,height:117},48,48);
 assert.deepEqual(centeredPosition({x:mini.x+30,y:mini.y-26,width:48,height:48},166,117),{x:107,y:275});
});
test('3.0 时间作息跨午夜判断',()=>{
 const s=build('core/studio.ts');
 assert.equal(s.scheduled({schedule:true,bed:'23:00',rise:'07:00'},'23:30'),true);assert.equal(s.scheduled({schedule:true,bed:'23:00',rise:'07:00'},'06:59'),true);assert.equal(s.scheduled({schedule:true,bed:'23:00',rise:'07:00'},'08:00'),false);
});
test('3.0 角色 ZIP 严格拒绝路径、加密与错误 CRC',()=>{
 const z=build('host/role-zip.ts',{'@jieapi/plugin-sdk':{hostCall:async()=>({})}});
 const fs=require('node:fs'),cp=require('node:child_process'),tmp=require('node:os').tmpdir()+'/dsh-role-'+Date.now();fs.mkdirSync(tmp);fs.writeFileSync(tmp+'/idle.webm',Buffer.concat([Buffer.from([0x1a,0x45,0xdf,0xa3]),Buffer.alloc(60),Buffer.from('webm V_VP9')]));fs.writeFileSync(tmp+'/role.json','{"name":"测试","persona":"温柔"}');cp.execFileSync('zip',['-q','-j',tmp+'.zip',tmp+'/idle.webm',tmp+'/role.json']);
 const raw=fs.readFileSync(tmp+'.zip');const good=z.parseRoleZip(raw);assert.equal(good.name,'测试');assert.ok(good.files.has('idle.webm'));
 const central=raw.readUInt32LE(raw.length-6);
 for(const pos of [raw.length-1,central+16,central+8,6]){
   const bad=Buffer.from(raw);bad[pos]^=1;assert.throws(()=>z.parseRoleZip(bad),/角色 ZIP|格式/);
 }
 const invalid=Buffer.from(raw);invalid.write('../a.webm',30);invalid.write('../a.webm',central+46);assert.throws(()=>z.parseRoleZip(invalid),/根目录/);
 fs.rmSync(tmp,{recursive:true,force:true});fs.rmSync(tmp+'.zip',{force:true});
});
test('3.0 按角色串行保存、仅保留六轮，清除后拒绝迟到结果',async()=>{
 const data=new Map();
 const m=build('speech/memory.ts',{'@jieapi/plugin-sdk':{hostCall:async(method,{path,content})=>{
   if(method==='host.fs.write'){data.set(path,content);return {ok:true};}
   if(!data.has(path))throw Object.assign(new Error('missing'),{code:'FILE_NOT_FOUND'});
   return {content:data.get(path)};
 }}});
 const id='default';assert.equal((await m.memory(id)).turns.length,0);
 await m.changeMemory(id,'note','这是一条偏好');const rev=(await m.memory(id)).revision;
 await Promise.all(Array.from({length:8},(_,i)=>m.changeMemory(id,{question:String(i),answer:'回复'},'',rev)));
 const saved=await m.memory(id);assert.deepEqual(saved.turns.map(t=>t.question),['2','3','4','5','6','7']);assert.equal(saved.note,'这是一条偏好');
 assert.equal((await m.memory('gemini')).turns.length,0);
 await Promise.all([m.changeMemory(id,'clear'),m.changeMemory(id,{question:'旧消息',answer:'过期'},'',rev)]);
 const cleared=await m.memory(id);assert.equal(cleared.note,'');assert.deepEqual(cleared.turns,[]);
 await assert.rejects(m.memory('../test'),/角色无效/);
});
test('3.0 工具标签和角色身份校验',()=>{
 const s=build('core/studio.ts');assert.equal(s.onDuty('files',['read','write']),true);assert.equal(s.onDuty('files',['terminal']),false);assert.equal(s.onDuty('model',[]),true);assert.equal(s.onDuty('model',['read']),false);
});
