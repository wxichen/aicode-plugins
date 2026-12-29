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
  button.innerHTML='<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M9.65 9.35a2.45 2.45 0 1 1 4.32 1.59c-.58.7-1.97 1.14-1.97 2.5M12 16.5h.01"/></svg>';
  button.style.cssText='display:grid;place-items:center;flex:none;margin:0;box-sizing:border-box;width:32px;height:32px;min-height:32px;padding:0;border:1px solid #8896bc55;border-radius:10px;background:var(--aicode-surface,#fff);color:var(--aicode-primary,#4454b9);font:inherit;cursor:pointer;transition:background .16s ease,border-color .16s ease,color .16s ease,transform .16s ease;white-space:nowrap';
  if(!document.getElementById('wx-feedback-widget-style')){
    const style=document.createElement('style');
    style.id='wx-feedback-widget-style';
    style.textContent='.wx-feedback-button:hover{background:var(--aicode-surface-variant,#eef0ff);border-color:var(--aicode-primary,#4454b9);transform:translateY(-1px)}.wx-feedback-button:focus-visible{outline:2px solid var(--aicode-primary,#4454b9);outline-offset:2px}.wx-feedback-button:active{transform:translateY(0)}';
    document.head.append(style);
  }
  button.addEventListener('click',show);
  const rendered=!!app.firstElementChild;
  if(head){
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
