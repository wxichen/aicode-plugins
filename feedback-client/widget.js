import {defineCustomElement} from 'vue';
import Panel from './page.vue';

const standalone=document.currentScript.hasAttribute('data-standalone');
const send=(check,ok)=>{
  if(window.aicode?.invoke)void window.aicode.invoke('ui.feedback.page',{check,ok}).catch(()=>{});
};
window.addEventListener('error',()=>send('runtime',false));
window.addEventListener('unhandledrejection',()=>send('runtime',false));
customElements.define('wx-feedback',defineCustomElement(Panel));

function show(){
  if(document.querySelector('wx-feedback'))return;
  const app=document.getElementById('app');
  const previous=document.activeElement,wasInert=app.inert;
  const panel=document.createElement('wx-feedback');
  app.inert=true;
  document.body.appendChild(panel);
  panel.shadowRoot.querySelector('button')?.focus();
  let off;
  if(window.aicode?.ui?.onBack){
    void window.aicode.ui.onBack(()=>{panel.dispatchEvent(new Event('dismiss'));return true}).then(stop=>{
      if(panel.isConnected)off=stop;else stop();
    }).catch(()=>{});
  }
  panel.addEventListener('dismiss',()=>{
    off?.();
    app.inert=wasInert;
    panel.remove();
    previous?.focus();
  },{once:true});
}
function mount(){
  const app=document.getElementById('app');
  const button=document.createElement('button');
  const head=app.querySelector('header');
  button.type='button';button.className='wx-feedback-button';button.title='帮助与反馈';
  button.setAttribute('aria-label',button.title);
  button.setAttribute('aria-haspopup','dialog');
  button.textContent=head?'?':button.title;
  button.style.cssText='display:grid;place-items:center;flex:none;margin:0;box-sizing:border-box;min-height:40px;padding:0 12px;border:1px solid #8896bc55;border-radius:20px;background:var(--aicode-surface,#fff);color:var(--aicode-primary,#4454b9);font:500 14px/1 system-ui;cursor:pointer;white-space:nowrap';
  button.addEventListener('click',show);
  const rendered=!!app.firstElementChild;
  if(head){
    Object.assign(button.style,{width:'40px',height:'40px',padding:'0',fontSize:'20px',fontWeight:'600'});
    const action=head.querySelector(':scope > :is(.sp-badge,.badge,.gz-icon)');
    if(action){
      const actions=document.createElement('div');
      actions.className='wx-feedback-actions';
      actions.style.cssText='grid-area:1 / 3;display:flex;align-items:center;justify-content:flex-end;gap:6px;white-space:nowrap';
      head.replaceChild(actions,action);
      if(action.classList.contains('gz-icon'))actions.append(button,action);
      else actions.append(action,button);
    }else{
      head.append(button);
    }
  }else app.before(button);
  send('page',standalone||rendered);
  requestAnimationFrame(()=>send('layout',document.documentElement.scrollWidth<=window.innerWidth+1));
  if(standalone)show();
}
window.addEventListener('DOMContentLoaded',mount,{once:true});
