const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');
const root = path.resolve(process.argv[2] || '.');
(async () => {
  const browser = await chromium.launch();
  try {
    for (const size of [20, 48, 100]) {
      const page = await browser.newPage({viewport:{width:320,height:660},isMobile:true,hasTouch:true});
      page.setDefaultTimeout(4500);
      await page.route('**/*',route=>{
        const url = new URL(route.request().url()).pathname;
        if (url === '/') return route.fulfill({contentType:'text/html',body:'<iframe style="border:0;width:80px;height:80px" src="/pages/pet.html"></iframe>'});
        if (url.startsWith('/__aicode/')) return route.fulfill({body:'',contentType:url.endsWith('.js')?'application/javascript':'text/css'});
        return route.fulfill({path:path.join(root,decodeURIComponent(url))});
      });
      await page.addInitScript(size => {
        if (self === top) return;
        const box = {width:80,height:80,x:0,y:0,foreground:true};
        window.aicode = {overlay:{self:async()=>({...box}),onMessage:f=>{window.msg=f;return ()=>{}},setVisibilityPolicy:async()=>{},setDragRegion:async()=>{},
          resize:async(width,height)=>{ Object.assign(box,{width,height});Object.assign(frameElement.style,{width:width+'px',height:height+'px'});msg({type:'resize',...box});return box; },
          postMessage:async m=>{if(m.type==='pet.ready')msg({type:'pet.init',surface:'pet',settings:{pet:{enabled:true,size},plus:{bubbleSize:22},roles:{slots:['default','','']}},state:{sleeping:false},role:{roleId:'',downloaded:[]}})}
        }};
      },size);
      await page.goto('http://127.0.0.1/');
      const f = page.frames()[1];
      await f.locator('.pet-root:visible').waitFor();
      await f.evaluate(()=>{msg({type:'click'});msg({type:'click'})});
      await f.getByText('播放连招',{exact:true}).tap();
      const note = f.locator('.combo-hint, .notice').first();
      await note.waitFor();
      const info = await note.evaluate(el=>({text:el.textContent,width:el.clientWidth,h:el.clientHeight,total:el.scrollHeight,visible:el.getBoundingClientRect().bottom<=innerHeight && el.getBoundingClientRect().top>=0}));
      console.log(size,info);
      assert.match(info.text,/编排.*添加动作/);
      assert.ok(info.visible && info.total <= info.h+1);
      await f.getByText('收起',{exact:true}).tap();
      await f.locator('.quick-menu').waitFor({state:'hidden'});
      await f.evaluate(()=>msg({type:'pet.feedback',text:'这是很长的操作提示，包含具体的步骤和位置。请打开设置完成操作。最后一行。'}));
      await f.locator('.notice').waitFor();
      await f.waitForFunction(()=>{const el=document.querySelector('.notice');return el && el.scrollTop+el.clientHeight>=el.scrollHeight-2;},null,{timeout:15000});
      await page.close();
    }
  } finally {await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
