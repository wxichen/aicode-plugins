export const FEEDBACK_ENDPOINT = 'https://ydm123.online:8443/feedback';
export const LEGACY_FEEDBACK_ENDPOINT = 'https://ydm123.online/feedback';

export function address(raw:unknown):string{
  if(!raw)return '';
  try{
    const u=new URL(String(raw));
    const base=u.origin+u.pathname.replace(/\/$/,'');
    if((u.protocol==='https:' || (u.protocol==='http:' && ['127.0.0.1','localhost'].includes(u.hostname)))
      && !u.username && !u.password && !u.search && !u.hash && /^\/(?:feedback\/?)?$/.test(u.pathname) && base.length<=240)return base;
  }catch{}
  throw Error('请填写 HTTPS 站点根地址或 /feedback 地址，不要带账号、参数或密钥');
}

export function sameFeedbackService(a:string,b:string){
  return a===b || (a===FEEDBACK_ENDPOINT && b===LEGACY_FEEDBACK_ENDPOINT)
    || (a===LEGACY_FEEDBACK_ENDPOINT && b===FEEDBACK_ENDPOINT);
}
