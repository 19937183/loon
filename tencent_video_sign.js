/**
 * 腾讯视频会员签到 — Loon 脚本
 *
 * 抓 Cookie / 自动签到 / Cookie 自动续期
 */

const KEY = 'tencent_video_sign';
const RPC = 'https://vip.video.qq.com/rpc/trpc.new_task_system.task_system.TaskSystem';
const UA = 'Mozilla/5.0 (Linux; Android 11; M2104K10AC Build/RP1A.200720.011; wv) ' +
  'AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/89.0.4389.72 ' +
  'MQQBrowser/6.2 TBS/046237 Mobile Safari/537.36 QQLiveBrowser/8.7.85.27058';
const REFERER = 'https://film.video.qq.com/x/vip-center/?entry=common&hidetitlebar=1&isDarkMode=0';

/* ==================== 存储 ==================== */

function log(s) {
  try { console.log('[腾讯签到] ' + s); } catch (e) { }
}

function load() {
  try {
    const raw = $persistentStore.read(KEY);
    if (!raw) return {};
    const o = JSON.parse(raw);
    return (o && typeof o === 'object') ? o : {};
  } catch (e) {
    return {};
  }
}

function save(patch) {
  let m = {};
  try {
    m = Object.assign({}, load(), patch || {});
    m.updatedAt = Date.now();
    $persistentStore.write(JSON.stringify(m), KEY);
  } catch (e) {
    log('写存储失败: ' + e);
  }
  return m;
}

/* ==================== 参数 ==================== */

function readArg() {
  let a = null;
  try { a = (typeof $argument === 'undefined' ? null : $argument); } catch (e) { }
  if (!a) return {};
  if (typeof a === 'object') return a;
  const out = {};
  String(a).split('&').forEach(function (kv) {
    const i = kv.indexOf('=');
    if (i > 0) {
      const k = kv.slice(0, i).trim();
      const v = kv.slice(i + 1).trim();
      if (k && v) out[k] = v;
    }
  });
  return out;
}

function getCfg() {
  const a = readArg();
  const st = load();
  let notify = true;
  if (a.notify === false) notify = false;
  else if (typeof a.notify === 'string' && /^(0|false|off)$/i.test(a.notify)) notify = false;
  return {
    cookie: String(a.cookie || st.cookie || ''),
    authUrl: String(a.authUrl || st.authUrl || ''),
    notify: notify
  };
}

function post(title, body) {
  log(title + ' | ' + String(body).replace(/\n/g, ' / '));
  try {
    if (!getCfg().notify) return;
    $notification.post(title, '腾讯视频', body);
  } catch (e) { }
}

/* ==================== Cookie 工具 ==================== */

function parseCookie(s) {
  const j = {};
  String(s || '').split(';').forEach(function (p) {
    const i = p.indexOf('=');
    if (i <= 0) return;
    const k = p.slice(0, i).trim();
    const v = p.slice(i + 1).trim();
    if (k && v) j[k] = v;
  });
  return j;
}

function cookieStr(j) {
  return Object.keys(j).map(function (k) { return k + '=' + j[k]; }).join('; ');
}

function hget(h, name) {
  if (!h) return '';
  const want = String(name).toLowerCase();
  try {
    for (const k in h) {
      if (String(k).toLowerCase() === want) {
        const v = h[k];
        return v == null ? '' : String(v);
      }
    }
  } catch (e) { }
  return '';
}

function absorb(headers, jar) {
  const raw = hget(headers, 'set-cookie');
  if (!raw) return jar;
  const list = String(raw).split(/,(?=\s*[A-Za-z0-9_\-]+=)/);
  list.forEach(function (item) {
    const m = /^\s*([A-Za-z0-9_\-]+)=([^;]*)/.exec(item);
    if (m && m[1] && m[2] !== '') jar[m[1]] = m[2];
  });
  return jar;
}

function isLogin(jar) {
  return !!(jar['vqq_access_token'] || jar['vqq_vusession']);
}

/* ==================== HTTP ==================== */

function request(opts) {
  return new Promise(function (resolve, reject) {
    const r = {
      url: opts.url,
      headers: Object.assign({
        'user-agent': UA,
        'content-type': 'application/json',
        'referer': REFERER
      }, opts.headers || {}),
      timeout: opts.timeout || 15000,
      'auto-cookie': false
    };
    if (opts.jar) r.headers.cookie = cookieStr(opts.jar);

    const cb = function (err, resp, data) {
      if (err) {
        const msg = (typeof err === 'string') ? err : (err.error || err.message || 'network');
        return reject(new Error(msg));
      }
      const headers = (resp && resp.headers) || {};
      if (opts.jar) {
        const before = cookieStr(opts.jar);
        absorb(headers, opts.jar);
        if (cookieStr(opts.jar) !== before) save({ cookie: cookieStr(opts.jar) });
      }
      resolve({
        status: (resp && resp.status) || 0,
        headers: headers,
        body: (data == null) ? '' : String(data)
      });
    };

    try {
      $httpClient.get(r, cb);
    } catch (e) {
      reject(e);
    }
  });
}

function parseRpc(res) {
  let b = String(res.body || '').trim();
  const m = /^[A-Za-z0-9_]*OutputJson\s*=\s*\(([\s\S]*)\)\s*;?\s*$/.exec(b);
  if (m) b = m[1];
  let d = {};
  try { d = JSON.parse(b) || {}; } catch (e) { }
  const fr = hget(res.headers, 'trpc-func-ret');
  const fm = hget(res.headers, 'trpc-error-msg');
  const has = Object.prototype.hasOwnProperty.call(d, 'ret');
  return {
    ok: has ? Number(d.ret) === 0 : (fr === '0'),
    ret: has ? d.ret : (fr || '?'),
    msg: d.err_msg || d.msg || fm || '',
    data: d
  };
}

/* ==================== 抓 Cookie ==================== */

function capture(req, resp) {
  try {
    const url = String((req && req.url) || '');

    // 记录脚本被调用的次数和最后命中的 URL —— 用于判断脚本到底有没有在跑
    const st0 = load();
    save({
      hits: (Number(st0.hits) || 0) + 1,
      lastUrl: url.slice(0, 160),
      lastAt: Date.now()
    });

    if (!/^https?:\/\/[^/]*video\.qq\.com\//i.test(url)) {
      return $done({});
    }

    // 从请求头里找 Cookie（名字大小写不定）
    let cookie = '';
    const h = (req && req.headers) || {};
    try {
      for (const k in h) {
        if (/^cookie$/i.test(k) && h[k]) { cookie = String(h[k]); break; }
      }
    } catch (e) { }

    // 响应侧：服务端轮换会话
    let rotated = {};
    if (resp) rotated = absorb(resp.headers || {}, {});

    const cookieOk = cookie && cookie.indexOf('=') > 0;
    const rotOk = Object.keys(rotated).length > 0;
    const authUrl = /access\.video\.qq\.com\/user\/auth_refresh/.test(url) ? url : '';

    if (!cookieOk && !rotOk && !authUrl) {
      return $done({});
    }

    const prev = load();
    const patch = {};
    let next = String(prev.cookie || '');

    if (cookieOk) next = cookieStr(Object.assign(parseCookie(next), parseCookie(cookie)));
    if (rotOk) next = cookieStr(Object.assign(parseCookie(next), rotated));
    if (next) patch.cookie = next;
    if (authUrl) patch.authUrl = authUrl;

    const merged = save(patch);
    const changed = (patch.cookie && patch.cookie !== prev.cookie) ||
      (authUrl && authUrl !== prev.authUrl);
    const n = Object.keys(parseCookie(merged.cookie || '')).length;

    log('抓取' + (changed ? '更新' : '命中') + '：' + n + ' 个字段' +
      (merged.authUrl ? '，含刷新地址' : '') +
      (isLogin(parseCookie(merged.cookie || '')) ? '，登录态正常' : '，登录态缺失'));
  } catch (e) {
    log('抓取异常: ' + ((e && e.message) || e));
  }
  return $done({});
}

/* ==================== 签到 ==================== */

async function checkIn(jar) {
  return parseRpc(await request({ url: RPC + '/CheckIn?rpc_data=%7B%7D', jar: jar }));
}

async function claimWatch(jar) {
  return parseRpc(await request({ url: RPC + '/ProvideAward?rpc_data=%7B%22task_id%22%3A1%7D', jar: jar }));
}

async function refresh(cfg, jar) {
  const authUrl = cfg.authUrl;
  if (!authUrl) return false;
  if (!/^https:\/\/access\.video\.qq\.com\//.test(authUrl)) return false;

  const p = {};
  authUrl.replace(/[?&]([^=&]+)=([^&]*)/g, function (_, k, v) {
    p[decodeURIComponent(k)] = decodeURIComponent(v);
    return _;
  });
  if (!p.vappid || !p.vsecret) return false;

  const url = 'https://access.video.qq.com/user/auth_refresh?vappid=' +
    encodeURIComponent(p.vappid) + '&vsecret=' + encodeURIComponent(p.vsecret) +
    '&type=' + encodeURIComponent(p.type || 'qq') +
    '&g_tk=' + (Date.now() % 2147483647) + '&_=' + Date.now();

  const before = cookieStr(jar);
  try {
    await request({ url: url, jar: jar, headers: { referer: 'https://v.qq.com' } });
  } catch (e) {
    log('续期请求失败: ' + e.message);
    return false;
  }
  const ok = cookieStr(jar) !== before && !!jar['vqq_vusession'];
  if (ok) save({ cookie: cookieStr(jar) });
  log('续期' + (ok ? '成功' : '未拿到新会话'));
  return ok;
}

async function run() {
  const cfg = getCfg();
  const jar = parseCookie(cfg.cookie);

  if (!isLogin(jar)) {
    post('腾讯视频签到失败', '还没有 Cookie。\n请打开腾讯视频 App → 我的 → VIP 会员中心 一次。');
    return $done();
  }

  let r = await checkIn(jar);
  if (!r.ok && /token|auth|过期|expire/i.test(String(r.msg))) {
    if (await refresh(cfg, jar)) r = await checkIn(jar);
  }

  if (!r.ok) {
    post('腾讯视频签到失败', 'ret=' + r.ret + (r.msg ? ' ' + r.msg : '') +
      '\n请打开腾讯视频 App → 我的 → VIP 会员中心 一次。');
    return $done();
  }

  const score = Number(r.data.check_in_score);
  const lines = [(!isNaN(score) && score > 0) ? '签到成功，V力值 +' + score : '今日已签到'];

  try {
    const w = await claimWatch(jar);
    if (w.ok) {
      const v = Number(w.data.provide_value);
      if (!isNaN(v) && v > 0) lines.push('观看奖励 +' + v);
    }
  } catch (e) { }

  post('腾讯视频签到', lines.join('\n'));
  return $done();
}

/* ==================== 状态检查 ==================== */

function showStatus(cfg) {
  const st = load();
  const jar = parseCookie(st.cookie || '');
  const keys = Object.keys(jar);
  const lines = [];

  lines.push('脚本运行次数：' + (Number(st.hits) || 0));
  if (st.lastAt) {
    lines.push('最后运行：' + new Date(Number(st.lastAt)).toLocaleString());
    lines.push('最后 URL：' + String(st.lastUrl || '').slice(0, 80));
  } else {
    lines.push('脚本从未被调用 → 检查插件是否启用、MitM 是否开启');
  }

  lines.push('');
  if (!keys.length) {
    lines.push('Cookie：无');
  } else {
    lines.push('Cookie：' + keys.length + ' 个字段，登录态' + (isLogin(jar) ? '正常' : '缺失'));
    keys.forEach(function (k) {
      const v = String(jar[k]);
      const secret = /token|session|vuserid|openid/i.test(k);
      lines.push('  ' + k + ' = ' + (secret ? v.slice(0, 6) + '…(' + v.length + ')' : v));
    });
    lines.push('刷新地址：' + (st.authUrl ? '有' : '无'));
  }

  post('腾讯视频：状态', lines.join('\n'));
  return $done();
}

/* ==================== 入口 ==================== */

(function main() {
  let isHttp = false;
  try {
    isHttp = !!(typeof $request !== 'undefined' && $request && $request.url);
  } catch (e) { }

  if (isHttp) {
    let resp = null;
    try {
      resp = (typeof $response !== 'undefined' && $response) ? $response : null;
    } catch (e) { }
    return capture($request, resp);
  }

  try {
    const a = readArg();
    if (a.action === 'show') return showStatus(getCfg());
  } catch (e) { }

  Promise.resolve()
    .then(run)
    .catch(function (e) {
      post('腾讯视频签到异常', String((e && e.message) || e));
      try { $done(); } catch (err) { }
    });
})();
