/**
 * 腾讯视频会员签到 — Loon 脚本（极简版）
 *
 * 只做三件事：
 *   1. 进 App 时抓 Cookie（自动，无需开关）
 *   2. 每天定时签到
 *   3. 每次请求都把服务端轮换后的 Cookie 存下来 —— 这是 Cookie 长期有效的关键
 */

const KEY = 'tencent_video_sign';
const RPC = 'https://vip.video.qq.com/rpc/trpc.new_task_system.task_system.TaskSystem';
const UA = 'Mozilla/5.0 (Linux; Android 11; M2104K10AC Build/RP1A.200720.011; wv) ' +
  'AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/89.0.4389.72 ' +
  'MQQBrowser/6.2 TBS/046237 Mobile Safari/537.36 QQLiveBrowser/8.7.85.27058';
const REFERER = 'https://film.video.qq.com/x/vip-center/?entry=common&hidetitlebar=1&isDarkMode=0';

/* ---------------- 基础 ---------------- */

function log(s) { console.log('[腾讯签到] ' + s); }

function load() {
  try { return JSON.parse($persistentStore.read(KEY) || '{}') || {}; } catch (e) { return {}; }
}

function save(patch) {
  const m = Object.assign({}, load(), patch || {});
  m.updatedAt = Date.now();
  try { $persistentStore.write(JSON.stringify(m), KEY); } catch (e) { }
  return m;
}

function arg() {
  let a = null;
  try { a = (typeof $argument === 'undefined' ? null : $argument); } catch (e) { }
  if (!a) return {};
  if (typeof a === 'object') return a;
  const out = {};
  String(a).split('&').forEach(function (kv) {
    const i = kv.indexOf('=');
    if (i > 0) out[kv.slice(0, i).trim()] = kv.slice(i + 1).trim();
  });
  return out;
}

function cfg() {
  const a = arg();
  const st = load();
  return {
    cookie: a.cookie || st.cookie || '',
    authUrl: a.authUrl || st.authUrl || '',
    notify: !(a.notify === false || /^(0|false|off)$/i.test(String(a.notify || ''))),
  };
}

function post(title, body) {
  log(title + ' | ' + body);
  if (!cfg().notify) return;
  try { $notification.post(title, '腾讯视频', body); } catch (e) { }
}

/* ---------------- Cookie ---------------- */

function parse(s) {
  const j = {};
  String(s || '').split(';').forEach(function (p) {
    const i = p.indexOf('=');
    if (i > 0) {
      const k = p.slice(0, i).trim(), v = p.slice(i + 1).trim();
      if (k && v) j[k] = v;
    }
  });
  return j;
}

function str(j) {
  return Object.keys(j).map(function (k) { return k + '=' + j[k]; }).join('; ');
}

function hget(h, n) {
  if (!h) return '';
  const w = n.toLowerCase();
  for (const k in h) if (k.toLowerCase() === w) return String(h[k]);
  return '';
}

// 收 Set-Cookie。服务端每次都会轮换 vqq_vusession，必须收下，否则第二天就失效
function absorb(headers, jar) {
  const raw = hget(headers, 'set-cookie');
  if (!raw) return jar;
  String(raw).split(/,(?=\s*[A-Za-z0-9_\-]+=)/).forEach(function (item) {
    const m = /^\s*([A-Za-z0-9_\-]+)=([^;]*)/.exec(item);
    if (m && m[2] !== '') jar[m[1]] = m[2];
  });
  return jar;
}

function loggedIn(jar) { return !!(jar['vqq_access_token'] || jar['vqq_vusession']); }

/* ---------------- HTTP ---------------- */

function req(o) {
  return new Promise(function (res, rej) {
    const r = {
      url: o.url,
      headers: Object.assign({
        'user-agent': UA,
        'content-type': 'application/json',
        'referer': REFERER
      }, o.headers || {}),
      timeout: 15000,
      'auto-cookie': false
    };
    if (o.jar) {
      r.headers.cookie = str(o.jar);
      // 关键：响应里的 Set-Cookie 立刻并入并落盘，保证下次用最新会话
      const cb = function (err, resp, data) {
        if (!err) {
          const before = str(o.jar);
          absorb((resp && resp.headers) || {}, o.jar);
          if (str(o.jar) !== before) save({ cookie: str(o.jar) });
        }
        done(err, resp, data);
      };
      return $httpClient.get(r, cb);
    }
    $httpClient.get(r, done);
    function done(err, resp, data) {
      if (err) return rej(new Error(typeof err === 'string' ? err : (err.error || err.message || 'network')));
      res({
        status: (resp && resp.status) || 0,
        headers: (resp && resp.headers) || {},
        body: data == null ? '' : String(data)
      });
    }
  });
}

function rpc(res) {
  let b = String(res.body || '').trim();
  const m = /^[A-Za-z0-9_]*OutputJson\s*=\s*\(([\s\S]*)\)\s*;?\s*$/.exec(b);
  if (m) b = m[1];
  let d = {};
  try { d = JSON.parse(b) || {}; } catch (e) { }
  const fr = hget(res.headers, 'trpc-func-ret');
  const fm = hget(res.headers, 'trpc-error-msg');
  const has = Object.prototype.hasOwnProperty.call(d, 'ret');
  return {
    ok: has ? Number(d.ret) === 0 : fr === '0',
    ret: has ? d.ret : (fr || '?'),
    msg: d.err_msg || d.msg || fm || '',
    data: d
  };
}

/* ---------------- 抓 Cookie ---------------- */

function capture(request, response) {
  const url = String(request.url || '');
  const patch = {};
  let got = false;

  if (/^https:\/\/(vip|access)\.video\.qq\.com\//.test(url)) {
    const ck = hget(request.headers, 'cookie');
    if (ck && /vqq_/.test(ck)) { patch.cookie = ck; got = true; }
    if (/access\.video\.qq\.com\/user\/auth_refresh/.test(url)) patch.authUrl = url;

    if (response) {
      const jar = absorb(response.headers || {}, {});
      if (Object.keys(jar).length) {
        patch.cookie = str(Object.assign(parse(patch.cookie || ''), jar));
        got = true;
      }
    }
  }

  if (got && patch.cookie) {
    const prev = load();
    const merged = str(Object.assign(parse(prev.cookie || ''), parse(patch.cookie)));
    const changed = merged !== (prev.cookie || '');
    save(Object.assign(patch, { cookie: merged }));
    log('凭证' + (changed ? '已更新' : '无变化') + '，' + Object.keys(parse(merged)).length + ' 字段');
    if (changed && !loggedIn(parse(merged))) log('警告：抓到的不是登录态');
  }
  return $done({});
}

/* ---------------- 签到 ---------------- */

async function checkIn(jar) {
  return rpc(await req({ url: RPC + '/CheckIn?rpc_data=%7B%7D', jar: jar }));
}

async function claimWatch(jar) {
  return rpc(await req({ url: RPC + '/ProvideAward?rpc_data=%7B%22task_id%22%3A1%7D', jar: jar }));
}

// 会话过期时用 refresh_token 换新的
async function refresh(c, jar) {
  if (!c.authUrl) return false;
  if (!/^https:\/\/access\.video\.qq\.com\//.test(c.authUrl)) return false;
  const p = {};
  c.authUrl.replace(/[?&]([^=&]+)=([^&]*)/g, function (_, k, v) {
    p[decodeURIComponent(k)] = decodeURIComponent(v); return _;
  });
  // 只保留固定参数，g_vstk/g_actk 是一次性的，带上必然失败
  const u = 'https://access.video.qq.com/user/auth_refresh?vappid=' +
    encodeURIComponent(p.vappid || '') + '&vsecret=' + encodeURIComponent(p.vsecret || '') +
    '&type=' + encodeURIComponent(p.type || 'qq') + '&g_tk=' + (Date.now() % 2147483647) +
    '&_=' + Date.now();
  const before = str(jar);
  try {
    await req({ url: u, jar: jar, headers: { referer: 'https://v.qq.com' } });
  } catch (e) {
    return false;
  }
  const ok = str(jar) !== before && !!jar['vqq_vusession'];
  if (ok) save({ cookie: str(jar) });
  return ok;
}

async function run() {
  const c = cfg();
  const jar = parse(c.cookie);
  if (!loggedIn(jar)) {
    post('腾讯视频签到失败', '没有 Cookie。请打开腾讯视频 App → 我的 → VIP 会员中心 一次。');
    return $done();
  }

  let r = await checkIn(jar);
  if (!r.ok && /token|auth|过期/i.test(r.msg || '')) {
    log('会话过期，尝试续期');
    if (await refresh(c, jar)) r = await checkIn(jar);
  }

  if (!r.ok) {
    post('腾讯视频签到失败', 'ret=' + r.ret + ' ' + (r.msg || '') +
      '\n请打开腾讯视频 App → VIP 会员中心 一次。');
    return $done();
  }

  const score = Number(r.data.check_in_score);
  const lines = [score > 0 ? '签到成功，V力值 +' + score : '今日已签到'];

  try {
    const w = await claimWatch(jar);
    if (w.ok) {
      const v = Number(w.data.provide_value);
      if (v > 0) lines.push('观看奖励 +' + v);
    }
  } catch (e) { }

  post('腾讯视频签到', lines.join('\n'));
  return $done();
}

/* ---------------- 入口 ---------------- */

(function main() {
  try {
    if (typeof $request !== 'undefined' && $request && $request.url) {
      const resp = (typeof $response !== 'undefined' && $response) ? $response : null;
      return capture($request, resp);
    }
  } catch (e) { }

  Promise.resolve().then(run).catch(function (e) {
    post('腾讯视频签到异常', String((e && e.message) || e));
    try { $done(); } catch (err) { }
  });
})();
