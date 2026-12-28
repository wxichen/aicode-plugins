import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

export async function addFeedbackPage(dir,manifest){
  const resolve=createRequire(manifest.id==='wxichen.remote-exec'?new URL('../feedback-center/package.json',import.meta.url):path.join(dir,'package.json')).resolve;
  const file=path.join(dir,manifest.configPage || manifest.contributes.configPage || manifest.contributes.uiEntries[0].page);
  const standalone=manifest.id==='wxichen.remote-exec';
  const html=standalone?`<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>远程执行 · 帮助与反馈</title><link rel="stylesheet" href="/__aicode/theme.css"></head><body><div id="app"></div><script src="/__aicode/aicode.js"></script></body></html>`:await readFile(file,'utf8');
  const {build}=await import(pathToFileURL(path.join(path.dirname(resolve('vite/package.json')),'dist/node/index.js')));
  const {default:vue}=await import(pathToFileURL(path.join(path.dirname(resolve('@vitejs/plugin-vue')),'index.mjs')));
  const [bundle]=await build({configFile:false,root:import.meta.dirname,logLevel:'error',publicDir:false,
    plugins:[vue({customElement:true})],resolve:{alias:{vue:resolve('vue/dist/vue.runtime.esm-bundler.js')}},
    define:{'process.env.NODE_ENV':JSON.stringify('production')},
    build:{target:'es2018',write:false,lib:{entry:path.join(import.meta.dirname,'widget.js'),formats:['iife'],name:'WxFeedback'}}});
  const code=bundle.output.find(item=>item.type==='chunk').code;
  await mkdir(path.dirname(file),{recursive:true});
  await writeFile(path.join(path.dirname(file),'feedback.js'),code);
  await writeFile(file,html.replace('</body>',`<script ${standalone?'data-standalone ':''}src="./feedback.js"></script></body>`));
}
