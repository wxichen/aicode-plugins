import { inflateRawSync } from 'node:zlib';
import { hostCall } from '@jieapi/plugin-sdk';
import { BINARY_LIMIT, checkWebm } from './asset-files';

const allowed=/^(?:(?:idle|click|random|sleep|work|turn|drag)\.webm|role\.json)$/;
const max=4*1024*1024;
const crcTable=Array.from({length:256},(_,n)=>{
  for(let bit=0;bit<8;bit++)n=(n&1)?0xedb88320^(n>>>1):n>>>1;
  return n;
});
function crc32(data:Buffer){
  let crc=0xffffffff;
  for(const byte of data)crc=(crc>>>8)^crcTable[(crc^byte)&255];
  return (crc^0xffffffff)>>>0;
}
function check(ok:unknown):asserts ok {if(!ok)throw new Error('角色 ZIP 格式不支持或文件损坏');}
export function parseRoleZip(data:Buffer){
  check(data.length>=22 && data.length<=max);
  let end=data.length-22;
  while(end>=Math.max(0,data.length-65557) && data.readUInt32LE(end)!==0x06054b50)end--;
  check(end>=0 && data.readUInt32LE(end)===0x06054b50 && end+22+data.readUInt16LE(end+20)===data.length && !data.readUInt32LE(end+4));
  const count=data.readUInt16LE(end+10), start=data.readUInt32LE(end+16);
  check(count>=1 && count<=8 && count===data.readUInt16LE(end+8) && start+data.readUInt32LE(end+12)===end);
  const files=new Map<string,Buffer>();
  let offset=start;
  for(let i=0;i<count;i++){
    check(offset+46<=end && data.readUInt32LE(offset)===0x02014b50);
    const method=data.readUInt16LE(offset+10),flags=data.readUInt16LE(offset+8);
    const len=data.readUInt32LE(offset+20),size=data.readUInt32LE(offset+24),l=data.readUInt16LE(offset+28);
    const name=data.toString('utf8',offset+46,offset+46+l);
    if(!allowed.test(name)||files.has(name))throw new Error('ZIP 根目录只允许规范的角色素材和 role.json，不可重复');
    check((method===0||method===8) && !(flags&1) && size>0 && size<=(name==='role.json'?4096:BINARY_LIMIT));
    const local=data.readUInt32LE(offset+42);
    check(local+30<=start && data.readUInt32LE(local)===0x04034b50 && data.readUInt16LE(local+6)===flags && data.readUInt16LE(local+8)===method && data.readUInt16LE(local+26)===l);
    check(data.toString('utf8',local+30,local+30+l)===name);
    const from=local+30+l+data.readUInt16LE(local+28);
    check(from+len<=start);
    const part=data.subarray(from,from+len);
    const decoded=method===8?inflateRawSync(part,{maxOutputLength:size}):part;
    check(decoded.length===size && crc32(decoded)===data.readUInt32LE(offset+16));
    if(name.endsWith('.webm'))checkWebm(decoded,size);
    files.set(name,decoded);
    offset+=46+l+data.readUInt16LE(offset+30)+data.readUInt16LE(offset+32);
  }
  check(offset===end);
  if(!files.has('idle.webm'))throw new Error('缺少 idle.webm');
  const meta=JSON.parse(files.get('role.json')?.toString('utf8')||'{}');
  files.delete('role.json');
  const name=typeof meta?.name==='string'?meta.name.trim().slice(0,24):'';
  const persona=typeof meta?.persona==='string'?meta.persona.trim().slice(0,500):'';
  const voice=typeof meta?.voice==='string'?meta.voice.trim().slice(0,100):'';
  return {name,persona,voice,files};
}
let upload: {id:string;parts:Buffer[];size:number;expires:number;role?:ReturnType<typeof parseRoleZip>}|undefined;
let cleanup:ReturnType<typeof setTimeout>|undefined;
export function forgetZip(){upload=undefined;clearTimeout(cleanup);}
export async function zipPart(id:string,index:number,base64:string,path:string,last:boolean){
  if(!id || id.length>64 || base64.length>720000)throw new Error('无效的上传');
  if(index===0){forgetZip();upload={id,parts:[],size:0,expires:Date.now()+180000};}
  const u=upload;
  if(!u || u.role || u.id!==id || u.parts.length!==index || index>32)throw new Error('请重新选择文件');
  clearTimeout(cleanup);cleanup=setTimeout(forgetZip,180000);cleanup.unref?.();
  if(path){
    if(index!==0 || !last || !/\.zip$/i.test(path) || path.includes('..') || path.includes('://'))throw new Error('请选择工作区 ZIP');
    base64=(await hostCall<{base64:string}>('host.fs.readBinary',{path})).base64;
  }
  const part=Buffer.from(base64,'base64');u.size+=part.length;
  if(u.size>max || !part.length){forgetZip();throw new Error('角色 ZIP 需在 4 MiB 以内');}
  u.parts.push(part);
  if(!last)return {ok:true};
  const role=parseRoleZip(Buffer.concat(u.parts));u.parts=[];u.role=role;
  return {ok:true,id,name:role.name,persona:role.persona,voice:role.voice,files:[...role.files].map(([name,b])=>({name,size:b.length}))};
}
export function preparedZip(id:string){
  if(!upload?.role || upload.id!==id || Date.now()>upload.expires)throw new Error('预览已过期，请重新检查 ZIP');
  return upload.role;
}
