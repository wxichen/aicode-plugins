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
body { margin: 0; background: #f4f6fb; color: #1c2330; font-family: system-ui, -apple-system, 'Segoe UI', 'PingFang SC', sans-serif; -webkit-font-smoothing: antialiased; }
.wrap { max-width: 460px; margin: 0 auto; padding: 22px 16px 40px; }
h1 { margin: 0 0 8px; font-size: 22px; }
h2 { margin: 0 0 8px; font-size: 18px; }
.hint { margin: 0 0 12px; color: #5d6877; font-size: 13px; line-height: 1.6; }
.notice { margin: 0 0 14px; padding: 10px 12px; border-radius: 12px; background: #fff7e6; border: 1px solid #f5d49a; color: #8a5a00; font-size: 12.5px; line-height: 1.55; }
.card { background: #fff; border-radius: 16px; padding: 16px; box-shadow: 0 2px 10px rgba(20, 30, 60, 0.06); }
.tabs { display: flex; gap: 6px; background: #eef2f9; padding: 4px; border-radius: 12px; margin-bottom: 14px; }
.tabs button { flex: 1; border: 0; background: transparent; padding: 9px 6px; border-radius: 9px; font-size: 13px; color: #5d6877; cursor: pointer; }
.tabs button.active { background: #fff; color: #1c2330; font-weight: 650; box-shadow: 0 1px 3px rgba(0, 0, 0, 0.08); }
label { display: block; margin: 10px 0 5px; font-size: 12.5px; color: #5d6877; }
input { width: 100%; border: 1px solid #d6dce8; border-radius: 10px; padding: 11px 12px; font-size: 15px; background: #fff; color: #1c2330; outline: none; }
input:focus { border-color: #2f6fed; box-shadow: 0 0 0 3px rgba(47, 111, 237, 0.12); }
.row { display: flex; gap: 8px; margin-top: 10px; align-items: center; }
.row input { flex: 1; min-width: 0; }
button.primary, button.secondary, .row button { border: 0; border-radius: 10px; padding: 11px 14px; font-size: 14px; cursor: pointer; white-space: nowrap; }
button.primary { width: 100%; margin-top: 14px; background: #2f6fed; color: #fff; font-weight: 600; }
button.secondary, .row button { background: #eef2f9; color: #1c2330; }
button:disabled { opacity: 0.55; cursor: default; }
.msg { min-height: 20px; margin-top: 12px; font-size: 13px; line-height: 1.5; color: #2457c5; }
.msg.err { color: #c0392b; }
.done { text-align: center; padding: 18px 4px 6px; }
.done p { color: #5d6877; font-size: 13px; line-height: 1.6; }
</style>
</head>
<body>
<main class="wrap">
  <h1>Bohrium 登录</h1>
  <p class="hint">登录成功后会自动同步到 AiCode 的「Bohrium 网关」插件，并自动领取客户端 10000 光子、执行每日任务。</p>
  <div class="notice">官方当前暂时关闭邀请活动和 7 项新手任务活动，需等待后续开放；本登录不使用邀请码。</div>
  <div class="card">
    <div class="tabs" id="tabs">
      <button type="button" data-tab="phone" class="active">手机号验证码</button>
      <button type="button" data-tab="email">邮箱验证码</button>
      <button type="button" data-tab="password">账号密码</button>
    </div>

    <section data-pane="phone">
      <label for="phone">手机号</label>
      <input id="phone" inputmode="tel" autocomplete="tel" placeholder="11 位手机号，或 +国家码手机号" />
      <div class="row">
        <input id="phoneCode" inputmode="numeric" maxlength="6" autocomplete="one-time-code" placeholder="短信验证码" />
        <button type="button" id="phoneSend">获取验证码</button>
      </div>
      <button type="button" class="primary" id="phoneLogin">登录</button>
    </section>

    <section data-pane="email" hidden>
      <label for="email">邮箱</label>
      <input id="email" type="email" autocomplete="email" placeholder="name@example.com" />
      <div class="row">
        <input id="emailCode" inputmode="numeric" maxlength="8" autocomplete="one-time-code" placeholder="邮箱验证码" />
        <button type="button" id="emailSend">获取验证码</button>
      </div>
      <button type="button" class="primary" id="emailLogin">登录</button>
    </section>

    <section data-pane="password" hidden>
      <label for="account">账号</label>
      <input id="account" autocomplete="username" placeholder="手机号 / 邮箱 / 账号" />
      <label for="password">密码</label>
      <input id="password" type="password" autocomplete="current-password" placeholder="密码" />
      <button type="button" class="primary" id="passwordLogin">登录</button>
    </section>

    <div id="msg" class="msg" role="status"></div>
    <div id="done" class="done" hidden>
      <h2>登录成功</h2>
      <p id="doneText"></p>
      <p>请返回 AiCode 的「Bohrium 网关」插件页面，账号会自动出现并开始执行任务。</p>
    </div>
  </div>
</main>
<script>
(function () {
  var SID = ${sidJson};
  var msgEl = document.getElementById('msg');
  var doneEl = document.getElementById('done');
  var tabButtons = Array.prototype.slice.call(document.querySelectorAll('#tabs button'));
  var panes = Array.prototype.slice.call(document.querySelectorAll('section[data-pane]'));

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

  var PLATFORM_API = 'https://platform.bohrium.com/api';

  function errorFromOfficial(json, fallback) {
    if (!json) return fallback;
    var err = json.error || {};
    return err.msg || err.message || err.title || json.message || json.msg ||
      (json.code !== undefined && json.code !== null && String(json.code) !== '0' ? 'code=' + json.code : fallback);
  }

  function makeDevice() {
    try {
      return btoa(JSON.stringify({
        userAgent: navigator.userAgent,
        screenInfo: { with: window.screen.width, height: window.screen.height },
        memory: navigator.deviceMemory || 8
      }));
    } catch (e) {
      return '';
    }
  }

  function officialPost(path, body) {
    return fetch(PLATFORM_API + path, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {})
    }).then(function (r) {
      return r.text().then(function (text) {
        var data = null;
        try { data = JSON.parse(text); } catch (e) { data = null; }
        return { status: r.status, data: data, text: text };
      });
    });
  }

  function extractTokenFromOfficial(json) {
    if (!json) return '';
    var candidates = [];
    if (json.data) {
      candidates.push(json.data.token, json.data.accessToken, json.data.access_token);
      if (json.data.data) {
        candidates.push(json.data.data.token, json.data.data.accessToken, json.data.data.access_token);
      }
    }
    candidates.push(json.token, json.accessToken, json.access_token);
    for (var i = 0; i < candidates.length; i += 1) {
      var v = candidates[i];
      if (typeof v === 'string' && v.split('.').length === 3) return v;
    }
    return '';
  }

  function loadCaptchaSdk() {
    if (window.TencentCaptcha) return Promise.resolve(window.TencentCaptcha);
    if (!window.__tcPromise) {
      window.__tcPromise = new Promise(function (resolve, reject) {
        var script = document.createElement('script');
        script.src = 'https://turing.captcha.qcloud.com/TJCaptcha.js';
        script.onload = function () {
          var tries = 0;
          var timer = setInterval(function () {
            if (window.TencentCaptcha) {
              clearInterval(timer);
              resolve(window.TencentCaptcha);
            } else if (++tries > 50) {
              clearInterval(timer);
              reject(new Error('验证码组件未就绪'));
            }
          }, 100);
        };
        script.onerror = function () {
          reject(new Error('加载腾讯验证码失败，请检查网络'));
        };
        document.head.appendChild(script);
      });
    }
    return window.__tcPromise;
  }

  function runCaptcha() {
    return post('/api/auth/' + SID + '/captcha', {}).then(function (info) {
      if (!info.ok) throw new Error(info.error || '获取验证码配置失败');
      return loadCaptchaSdk().then(function (TC) {
        return new Promise(function (resolve, reject) {
          var settled = false;
          var callback = function (res) {
            if (settled) return;
            if (res && res.ret === 0) {
              if (res.errorCode) {
                settled = true;
                reject(new Error('验证码错误：' + (res.errorMessage || res.errorCode)));
              } else if (res.ticket) {
                settled = true;
                resolve({ ticket: res.ticket, randstr: res.randstr || '' });
              } else {
                settled = true;
                reject(new Error('验证码未完成'));
              }
            } else {
              settled = true;
              reject(new Error(res && res.errorMessage ? res.errorMessage : '已取消验证'));
            }
          };
          try {
            var captcha = new TC(String(info.appId), callback, {
              userLanguage: 'zh-cn',
              aidEncrypted: info.aidEncrypted
            });
            captcha.show();
          } catch (e) {
            settled = true;
            reject(e);
          }
        });
      });
    });
  }

  function startCooldown(btn, seconds) {
    var left = seconds;
    var original = btn.getAttribute('data-label') || btn.textContent;
    btn.setAttribute('data-label', original);
    btn.disabled = true;
    btn.textContent = left + 's';
    var timer = setInterval(function () {
      left -= 1;
      if (left <= 0) {
        clearInterval(timer);
        btn.disabled = false;
        btn.textContent = original;
      } else {
        btn.textContent = left + 's';
      }
    }, 1000);
  }

  function showDone(res) {
    panes.forEach(function (p) { p.hidden = true; });
    tabButtons.forEach(function (b) { b.disabled = true; });
    doneEl.hidden = false;
    document.getElementById('doneText').textContent = res.nickname
      ? '账号 ' + res.nickname + ' 已登录'
      : '账号已登录';
    setMsg('');
  }

  function bindSend(buttonId, sendPath, collectBody) {
    var btn = document.getElementById(buttonId);
    btn.addEventListener('click', function () {
      if (btn.disabled) return;
      var payload;
      try { payload = collectBody(); } catch (e) { setMsg(e.message, true); return; }
      if (!payload) return;
      btn.disabled = true;
      setMsg('请完成安全验证…');
      runCaptcha().then(function (cap) {
        setMsg('正在发送验证码…');
        var body = Object.assign({}, payload, { ticket: cap.ticket, randstr: cap.randstr });
        return post('/api/auth/' + SID + '/' + sendPath, body);
      }).then(function (r) {
        if (!r.ok) {
          setMsg(r.error || '发送失败', true);
          btn.disabled = false;
          return;
        }
        setMsg(r.message || '验证码已发送');
        startCooldown(btn, 60);
      }).catch(function (e) {
        setMsg(e && e.message ? e.message : String(e), true);
        btn.disabled = false;
      });
    });
  }

  function bindLogin(buttonId, loginPath, collectBody) {
    var btn = document.getElementById(buttonId);
    btn.addEventListener('click', function () {
      if (btn.disabled) return;
      var payload;
      try { payload = collectBody(); } catch (e) { setMsg(e.message, true); return; }
      if (!payload) return;
      btn.disabled = true;
      setMsg('正在登录…');
      post('/api/auth/' + SID + '/' + loginPath, payload).then(function (r) {
        if (!r.ok) {
          setMsg(r.error || '登录失败', true);
          btn.disabled = false;
          return;
        }
        showDone(r);
      }).catch(function (e) {
        setMsg(e && e.message ? e.message : String(e), true);
        btn.disabled = false;
      });
    });
  }

  tabButtons.forEach(function (btn) {
    btn.addEventListener('click', function () {
      var tab = btn.getAttribute('data-tab');
      tabButtons.forEach(function (b) { b.classList.toggle('active', b === btn); });
      panes.forEach(function (p) { p.hidden = p.getAttribute('data-pane') !== tab; });
      setMsg('');
    });
  });

  bindSend('phoneSend', 'phone/send', function () {
    var phone = document.getElementById('phone').value.trim();
    if (!phone) throw new Error('请输入手机号');
    return { phone: phone };
  });
  bindLogin('phoneLogin', 'phone/login', function () {
    var phone = document.getElementById('phone').value.trim();
    var code = document.getElementById('phoneCode').value.trim();
    if (!phone) throw new Error('请输入手机号');
    if (!code) throw new Error('请输入短信验证码');
    return { phone: phone, code: code };
  });

  // 邮箱发码/登录改为浏览器端直连官方接口（服务器出口会被官方 WAF 拦截）
  (function () {
    var emailTokenKey = '';
    var sendBtn = document.getElementById('emailSend');
    sendBtn.addEventListener('click', function () {
      if (sendBtn.disabled) return;
      var email = document.getElementById('email').value.trim();
      if (!email || email.indexOf('@') < 0) { setMsg('请输入正确的邮箱', true); return; }
      sendBtn.disabled = true;
      setMsg('请完成安全验证…');
      runCaptcha().then(function (cap) {
        setMsg('正在发送验证码…');
        return officialPost('/account/code/send_by_email_v3', {
          email: email,
          channel: 'scix-desktop',
          sceneType: 2,
          tokenKey: emailTokenKey,
          businessLine: 'bohrium',
          isOversea: false,
          ticket: cap.ticket,
          randStr: cap.randstr,
          captchaAppId: 194611140
        });
      }).then(function (res) {
        var data = res.data || {};
        if (data.code !== 0) {
          setMsg(errorFromOfficial(data, '发送验证码失败（HTTP ' + res.status + '）'), true);
          sendBtn.disabled = false;
          return;
        }
        if (data.data && typeof data.data.tokenKey === 'string') emailTokenKey = data.data.tokenKey;
        setMsg('邮箱验证码已发送');
        startCooldown(sendBtn, 60);
      }).catch(function (e) {
        setMsg('发送失败：' + (e && e.message ? e.message : String(e)), true);
        sendBtn.disabled = false;
      });
    });

    var loginBtn = document.getElementById('emailLogin');
    loginBtn.addEventListener('click', function () {
      if (loginBtn.disabled) return;
      var email = document.getElementById('email').value.trim();
      var code = document.getElementById('emailCode').value.trim();
      if (!email) { setMsg('请输入邮箱', true); return; }
      if (!code) { setMsg('请输入邮箱验证码', true); return; }
      loginBtn.disabled = true;
      setMsg('正在登录…');
      officialPost('/account/v2/login/email_code', {
        email: email,
        code: code,
        device: makeDevice(),
        channel: 'scix-desktop',
        sceneType: 2,
        autoRegist: true,
        isOversea: false,
        businessLine: 'bohrium',
        tokenKey: emailTokenKey,
        refer: {},
        bizCode: ''
      }).then(function (res) {
        var data = res.data || {};
        if (data.code !== 0) {
          setMsg(errorFromOfficial(data, '登录失败（HTTP ' + res.status + '）'), true);
          loginBtn.disabled = false;
          return;
        }
        var token = extractTokenFromOfficial(data);
        if (!token) {
          setMsg('登录成功但未返回凭证，请尝试其他登录方式', true);
          loginBtn.disabled = false;
          return;
        }
        return post('/api/auth/' + SID + '/accept-token', { token: token }).then(function (r) {
          if (!r.ok) {
            setMsg(r.error || '保存登录状态失败', true);
            loginBtn.disabled = false;
            return;
          }
          showDone(r);
        });
      }).catch(function (e) {
        setMsg('登录失败：' + (e && e.message ? e.message : String(e)), true);
        loginBtn.disabled = false;
      });
    });
  })();

  document.getElementById('passwordLogin').addEventListener('click', function () {
    var btn = document.getElementById('passwordLogin');
    if (btn.disabled) return;
    var account = document.getElementById('account').value.trim();
    var password = document.getElementById('password').value;
    if (!account) { setMsg('请输入账号', true); return; }
    if (!password) { setMsg('请输入密码', true); return; }
    btn.disabled = true;
    setMsg('请完成安全验证…');
    runCaptcha().then(function (cap) {
      setMsg('正在登录…');
      return post('/api/auth/' + SID + '/password/login', {
        account: account,
        password: password,
        ticket: cap.ticket,
        randstr: cap.randstr
      });
    }).then(function (r) {
      if (!r.ok) {
        setMsg(r.error || '登录失败', true);
        btn.disabled = false;
        return;
      }
      showDone(r);
    }).catch(function (e) {
      setMsg(e && e.message ? e.message : String(e), true);
      btn.disabled = false;
    });
  });
})();
</script>
</body>
</html>`;
}

export function renderLoginErrorPage(message: string): string {
  const safe = message.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Bohrium 登录</title><style>body{margin:0;background:#f4f6fb;color:#1c2330;font-family:system-ui,-apple-system,'PingFang SC',sans-serif}.box{max-width:420px;margin:40px auto;padding:20px;background:#fff;border-radius:16px;box-shadow:0 2px 10px rgba(20,30,60,.06)}h1{font-size:20px;margin:0 0 10px}p{color:#5d6877;font-size:14px;line-height:1.6}</style></head><body><div class="box"><h1>无法打开登录页</h1><p>${safe}</p><p>请返回 AiCode 的「Bohrium 网关」插件页面重新发起登录。</p></div></body></html>`;
}
