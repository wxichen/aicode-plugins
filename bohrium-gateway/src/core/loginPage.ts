const OFFICIAL_LOGIN_URL =
  'https://platform.bohrium.com/login?business=Bohrium&channel=scix-desktop&lang=zh-cn';

/** 本地登录页：内嵌官方登录页，登录成功后由官方页 postMessage 回传 token。 */
export function renderLoginPage(sessionId: string): string {
  const sidJson = JSON.stringify(sessionId).replace(/</g, '\\u003c');
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Bohrium 登录</title>
<style>
:root { color-scheme: light; }
* { box-sizing: border-box; }
html, body { height: 100%; }
body { margin: 0; background: #f4f6fb; color: #1c2330; font-family: system-ui, -apple-system, 'Segoe UI', 'PingFang SC', sans-serif; -webkit-font-smoothing: antialiased; }
.wrap { max-width: 520px; margin: 0 auto; padding: 14px 12px 20px; display: flex; flex-direction: column; min-height: 100%; }
h1 { margin: 0 0 6px; font-size: 20px; }
.hint { margin: 0 0 8px; color: #5d6877; font-size: 12.5px; line-height: 1.55; }
.notice { margin: 0 0 10px; padding: 9px 11px; border-radius: 12px; background: #fff7e6; border: 1px solid #f5d49a; color: #8a5a00; font-size: 12px; line-height: 1.5; }
.login-frame-card { background: #fff; border-radius: 16px; padding: 6px; box-shadow: 0 2px 10px rgba(20, 30, 60, 0.06); flex: 1; display: flex; }
iframe#officialLogin { width: 100%; min-height: 560px; border: 0; border-radius: 12px; flex: 1; background: #fff; }
.msg { min-height: 20px; margin-top: 10px; font-size: 13px; line-height: 1.5; color: #2457c5; }
.msg.err { color: #c0392b; }
.fallback { margin-top: 8px; font-size: 12px; }
.fallback a { color: #2457c5; }
.done { text-align: center; padding: 18px 4px 6px; }
.done p { color: #5d6877; font-size: 13px; line-height: 1.6; }
</style>
</head>
<body>
<main class="wrap">
  <h1>Bohrium 登录</h1>
  <p class="hint">在下方官方登录页完成登录（手机号验证码 / 邮箱验证码 / 账号密码 / 微信扫码均可），成功后会自动同步到 AiCode 的「Bohrium 网关」插件，并自动领取客户端 10000 光子、执行每日任务。</p>
  <div class="notice">官方当前只保留新人赠送额度，每日任务、Windows 客户端 10000 光子、7 项新手任务与邀请活动均已关闭；本登录不使用邀请码。</div>
  <div id="loginBox" class="login-frame-card">
    <iframe id="officialLogin" title="Bohrium 官方登录" src="${OFFICIAL_LOGIN_URL}" allow="clipboard-write"></iframe>
  </div>
  <div id="msg" class="msg" role="status"></div>
  <p id="fallback" class="fallback">登录页无法显示？<a href="${OFFICIAL_LOGIN_URL}" target="_blank" rel="noopener">在新窗口打开官方登录页</a>（需用同一插件会话，建议直接在本页重试）。</p>
  <div id="done" class="done" hidden>
    <h2>登录成功</h2>
    <p id="doneText"></p>
    <p>请返回 AiCode 的「Bohrium 网关」插件页面，账号会自动出现并开始执行任务。</p>
  </div>
</main>
<script>
(function () {
  var SID = ${sidJson};
  var ALLOWED_ORIGIN = 'https://platform.bohrium.com';
  var msgEl = document.getElementById('msg');
  var doneEl = document.getElementById('done');
  var loginBox = document.getElementById('loginBox');
  var fallback = document.getElementById('fallback');
  var frame = document.getElementById('officialLogin');
  var submitting = false;

  function setMsg(text, isErr) {
    msgEl.textContent = text || '';
    msgEl.className = 'msg' + (isErr ? ' err' : '');
  }

  function post(path, body) {
    return fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {})
    }).then(function (r) {
      return r.text().then(function (text) {
        var data = null;
        try { data = JSON.parse(text); } catch (e) { data = null; }
        if (!data) data = { ok: false, error: 'HTTP ' + r.status };
        if (!r.ok && data.ok === undefined) data = { ok: false, error: 'HTTP ' + r.status };
        return data;
      });
    }).catch(function (e) {
      return { ok: false, error: '网络请求失败：' + (e && e.message ? e.message : String(e)) };
    });
  }

  function showDone(res) {
    loginBox.hidden = true;
    fallback.hidden = true;
    doneEl.hidden = false;
    document.getElementById('doneText').textContent = res.nickname
      ? '账号 ' + res.nickname + ' 已登录'
      : '账号已登录';
    setMsg('');
  }

  function extractToken(data) {
    if (!data || typeof data !== 'object') return '';
    var candidates = [data.token];
    if (data.tokenObject && typeof data.tokenObject === 'object') candidates.push(data.tokenObject.token);
    if (data.data && typeof data.data === 'object') {
      candidates.push(data.data.token);
      if (data.data.tokenObject) candidates.push(data.data.tokenObject.token);
    }
    for (var i = 0; i < candidates.length; i += 1) {
      var v = candidates[i];
      if (typeof v === 'string' && v.split('.').length === 3) return v;
    }
    return '';
  }

  window.addEventListener('message', function (ev) {
    if (ev.origin !== ALLOWED_ORIGIN) return;
    if (frame && ev.source !== frame.contentWindow) return;
    var data = ev.data;
    if (typeof data === 'string') {
      try { data = JSON.parse(data); } catch (e) { return; }
    }
    var token = extractToken(data);
    if (!token) return;
    if (submitting) return;
    submitting = true;
    setMsg('登录成功，正在保存账号…');
    post('/api/auth/' + SID + '/accept-token', { token: token }).then(function (r) {
      if (!r.ok) {
        setMsg(r.error || '保存登录状态失败', true);
        submitting = false;
        return;
      }
      showDone(r);
    });
  });

  // 若 iframe 长时间未完成登录，提示可改用新窗口打开官方页
  setTimeout(function () {
    if (doneEl.hidden && !msgEl.textContent) {
      setMsg('如果页面一直空白或无法操作，请点下方链接在新窗口打开官方登录页。');
    }
  }, 8000);
})();
</script>
</body>
</html>`;
}

export function renderLoginErrorPage(message: string): string {
  const safe = message.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Bohrium 登录</title><style>body{margin:0;background:#f4f6fb;color:#1c2330;font-family:system-ui,-apple-system,'PingFang SC',sans-serif}.box{max-width:420px;margin:40px auto;padding:20px;background:#fff;border-radius:16px;box-shadow:0 2px 10px rgba(20,30,60,.06)}h1{font-size:20px;margin:0 0 10px}p{color:#5d6877;font-size:14px;line-height:1.6}</style></head><body><div class="box"><h1>无法打开登录页</h1><p>${safe}</p><p>请返回 AiCode 的「Bohrium 网关」插件页面重新发起登录。</p></div></body></html>`;
}
