import { randomBytes } from 'crypto';
import { createServer } from 'http';

// WebView 的 invoke 参数上限为 256 KiB，还要容纳转义后的描述和诊断。
const maxImage=224000;
const lifetime=180000;
const page=`<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>选择截图 · AiCode 插件反馈</title>
<style>
:root{color-scheme:light dark;font:16px/1.6 system-ui,sans-serif}main{max-width:28rem;margin:10vh auto;padding:20px}
h1{font-size:1.35rem}p{opacity:.82}button,input{font:inherit;max-width:100%}button,input::file-selector-button{padding:10px 16px;border-radius:12px;border:1px solid #8992ad66;cursor:pointer}input::file-selector-button{background:#485ac6;color:white}input{display:block;margin:20px 0}
</style></head><body><main><h1>选择反馈截图</h1>
<div id="controls"><p>支持 10 MB 以内的 JPG、PNG 或 WebP。请先遮挡隐私。图片仅在本机处理，回到 AiCode 确认发送后才会上传。</p>
<input aria-label="选择截图" type="file" accept="image/png,image/jpeg,image/webp">
<button type="button">取消选择</button></div><p role="status" aria-live="polite">请在 3 分钟内完成选择。</p></main>
<script>
const input=document.querySelector('input'),cancel=document.querySelector('button'),notice=document.querySelector('[role=status]');
async function compress(file){
  if(!['image/jpeg','image/webp','image/png'].includes(file.type)||file.size>10485760)throw Error('请选择 10 MB 以内的 JPG / PNG / WebP 图片');
  const img=new Image();
  const url=URL.createObjectURL(file);
  try{
    await new Promise((resolve,reject)=>{img.onload=resolve;img.onerror=()=>reject(Error('无法读取图片，请重新选择'));img.src=url});
    const canvas=document.createElement('canvas');
    for(const max of [1280,960,720,480]){
      const ratio=Math.min(1,max/Math.max(img.naturalWidth,img.naturalHeight));
      canvas.width=Math.max(1,Math.round(img.naturalWidth*ratio));canvas.height=Math.max(1,Math.round(img.naturalHeight*ratio));
      canvas.getContext('2d').drawImage(img,0,0,canvas.width,canvas.height);
      const encoded=canvas.toDataURL('image/jpeg',0.78);
      if(encoded.length<=${maxImage})return encoded;
    }
    throw Error('图片太大，请先裁剪');
  }finally{URL.revokeObjectURL(url)}
}
async function finish(file){
  input.disabled=cancel.disabled=true;
  notice.textContent=file?'正在本机处理图片…':'正在取消…';
  let body='cancel';
  if(file){
    try{body=await compress(file)}catch(e){
      notice.textContent=e.message||'无法处理图片，请重新选择';
      input.disabled=cancel.disabled=false;return;
    }
  }
  document.getElementById('controls').hidden=true;
  try{
    const result=await fetch(location.pathname,{method:'POST',body,credentials:'omit',redirect:'error'});
    if(!result.ok)throw Error();
    notice.textContent=file?'已选好截图。请返回 AiCode 预览并确认发送。':'已取消，请返回 AiCode。';
  }catch{notice.textContent='未能传回图片，请返回 AiCode 重新选择。'}
}
input.onchange=()=>{const file=input.files[0];input.value='';if(file)void finish(file)};
cancel.onclick=()=>finish(null);
</script></body></html>`;

export function createPicker(){
  let active:{id:string;image?:string;close:()=>void}|undefined;
  async function start(){
    const id=randomBytes(16).toString('hex');
    const path='/'+randomBytes(16).toString('hex');
    let host='';
    const server=createServer((req,res)=>{
      res.setHeader('Connection','close');
      res.setHeader('Cache-Control','no-store');
      res.setHeader('Referrer-Policy','same-origin');
      res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
      if(active?.id!==id||active.image!==undefined||req.headers.host!==host||req.url!==path){res.writeHead(404).end();return}
      if(req.method==='GET'){
        res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end(page);return;
      }
      if(req.method!=='POST'||req.headers.origin!=='http://'+host){res.writeHead(403).end();return}
      const size=Number(req.headers['content-length']);
      if(!Number.isInteger(size)||size<1||size>maxImage){res.writeHead(413).end();return}
      let body='';
      req.setEncoding('utf8');
      req.on('data',chunk=>{body+=chunk});
      req.on('end',()=>{
        if(active?.id!==id||active.image!==undefined){res.writeHead(410).end();return}
        if(body!=='cancel'){
          const prefix='data:image/jpeg;base64,';
          const encoded=body.slice(prefix.length);
          const data=Buffer.from(encoded,'base64');
          if(!body.startsWith(prefix)||data.length<12||data.readUIntBE(0,3)!==0xffd8ff||data.readUInt16BE(data.length-2)!==0xffd9||data.toString('base64')!==encoded){
            res.writeHead(400).end();return;
          }
        }
        active.image=body==='cancel'?'':body;
        res.writeHead(204).end();
        server.close();
      });
    });
    server.setTimeout(10000);
    server.maxConnections=6;
    await new Promise<void>((resolve,reject)=>{
      server.once('error',reject);
      server.listen(0,'127.0.0.1',resolve);
    });
    const address=server.address();
    if(!address||typeof address==='string')throw Error('无法创建本机选图页');
    host='127.0.0.1:'+address.port;
    function close(){
      if(active?.id===id)active=undefined;
      clearTimeout(timer);
      if(server.listening)server.close();
    }
    const timer=setTimeout(close,lifetime);
    timer.unref();
    active?.close();
    active={id,close};
    return {id,url:'http://'+host+path};
  }
  async function result({id,cancel}:{id?:unknown;cancel?:unknown}){
    if(!active||active.id!==id)return {state:'expired'};
    const {image}=active;
    if(!cancel&&image===undefined)return {state:'pending'};
    active.close();
    return !cancel&&image?{state:'ready',image}:{state:'cancelled'};
  }
  return {start,result};
}
