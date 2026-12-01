/**
 * 腾讯视频 会员每日签到（V力值）—— Loon 脚本
 * ------------------------------------------------------------------
 * 功能：每日签到领 V力值、领取「观看」任务的 V力值，并回显当前等级/积分
 * 运行环境：Loon（iPhone / iPad / Mac），依赖 $httpClient、$persistentStore、$notification
 *
 * 一个文件两种模式，靠 $request 是否存在自动判断：
 *   1) 抓凭证模式：在腾讯视频 App 里打开「VIP 会员中心 / 签到页」时，
 *      Loon 命中 vip.video.qq.com 的请求，把整串 Cookie 存进 $persistentStore。只需抓一次。
 *   2) 定时签到模式（cron / generic）：读 Cookie → 必要时刷新会话 → 签到 → 领观看奖励 → 通知。
 *
 * 接口（依据抓包）：
 *   GET https://vip.video.qq.com/rpc/trpc.new_task_system.task_system.TaskSystem/CheckIn?rpc_data={}
 *   GET .../TaskSystem/ProvideAward?rpc_data={"task_id":1}
 *   GET https://vip.video.qq.com/fcgi-bin/comm_cgi?name=spp_vscore_user_mashup&type=1
 *   会话刷新：GET https://access.video.qq.com/user/auth_refresh?vappid=..&vsecret=..&g_vstk=..&g_actk=..
 *
 * 配置：$argument 支持 "dry=1&delay=300" 形式的字符串，插件里也可用 [Argument] 对象参数。
 *
 * 免责声明：仅供本人账号自用，接口来自抓包，与腾讯官方无关；
 *           接口与活动规则随时可能变更，自动化签到存在账号风控风险，请自行评估。
 */

/* ============================== 可改默认值 ============================== */
const DEF = {
  // 抓凭证时自动保存的整串 Cookie（一般不用手填）
  cookie: '',
  // 抓到的会话刷新地址（带 vappid/vsecret/g_vstk/g_actk），用于 Cookie 过期时自动续期
  authUrl: '',
  // 只查状态不签到（"1" / true 开启）
  dry: '',
  // 领「观看」任务的 V力值（"0" 关闭）
  claimWatch: '1',
  // 通知开关（"0" 关闭）
  notify: '1',
  // 签到前随机延迟上限（秒），0 = 不延迟
  delay: '0',
  // generic 入口的动作：show / on / off，其余为空表示走签到流程
  action: ''
};

const STORE_KEY = 'tencent_video_sign';
const RPC = 'https://vip.video.qq.com/rpc/trpc.new_task_system.task_system.TaskSystem';

// 与 App 内 WebView 一致的 UA（QQLiveBrowser 标识）
const UA = 'Mozilla/5.0 (Linux; Android 11; M2104K10AC Build/RP1A.200720.011; wv) ' +
  'AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/89.0.4389.72 ' +
  'MQQBrowser/6.2 TBS/046237 Mobile Safari/537.36 QQLiveBrowser/8.7.85.27058';

const REFERER = 'https://film.video.qq.com/x/vip-center/?entry=common&hidetitlebar=1&isDarkMode=0';

/* ============================== 小工具 ============================== */

function log() {
  const args = Array.prototype.slice.call(arguments).map(function (x) {
    return typeof x === 'object' ? JSON.stringify(x) : String(x);
  });
  console.log('[腾讯视频签到] ' + args.join(' '));
}

function readArg() {
  let arg = null;
  try { arg = (typeof $argument === 'undefined' ? null : $argument); } catch (e) { arg = null; }
  if (!arg) return {};
  let out = null;
  if (typeof arg === 'object') {
    out = arg;
  } else {
    const s = String(arg).trim();
    if (!s) return {};
    if (s.charAt(0) === '{') {
      try { out = JSON.parse(s); } catch (e) { out = null; }
    }
    if (!out) {
      out = {};
      s.split('&').forEach(function (kv) {
        const i = kv.indexOf('=');
        if (i > 0) {
          const k = kv.slice(0, i).trim();
          const v = kv.slice(i + 1).trim();
          try { out[k] = decodeURIComponent(v); } catch (e) { out[k] = v; }
        }
      });
    }
  }
  // 插件里留空的 input/select 会传 null 过来，不能让它覆盖默认值
  const clean = {};
  Object.keys(out || {}).forEach(function (k) {
    const v = out[k];
    if (v === null || v === undefined || v === '') return;
    clean[k] = v;
  });
  return clean;
}

function loadStore() {
  let raw = null;
  try { raw = $persistentStore.read(STORE_KEY); } catch (e) { raw = null; }
  if (!raw) return {};
  try { return JSON.parse(raw) || {}; } catch (e) { return {}; }
}

function saveStore(patch) {
  const merged = Object.assign({}, loadStore(), patch || {});
  merged.updatedAt = Date.now();
  try { $persistentStore.write(JSON.stringify(merged), STORE_KEY); } catch (e) {
    log('写本地存储失败: ' + e);
  }
  return merged;
}

// 合并优先级：默认值 < 已保存凭证 < $argument
function getCfg() {
  const arg = readArg();
  const alias = {
    dry_run: 'dry', dryRun: 'dry', dryrun: 'dry',
    notification: 'notify', watch: 'claimWatch', auth: 'authUrl', getcookie: 'capture'
  };
  Object.keys(arg).forEach(function (k) {
    if (alias[k] && arg[alias[k]] === undefined) arg[alias[k]] = arg[k];
  });
  if (typeof arg.dry === 'boolean') arg.dry = arg.dry ? '1' : '';
  if (typeof arg.notify === 'boolean') arg.notify = arg.notify ? '1' : '0';
  if (typeof arg.claimWatch === 'boolean') arg.claimWatch = arg.claimWatch ? '1' : '0';
  if (typeof arg.capture === 'boolean') arg.capture = arg.capture ? '1' : '';
  return Object.assign({}, DEF, loadStore(), arg);
}

/* ============================== 凭证开关 / 查看 ============================== */

// 获取凭证用「限时窗口」实现：插件 [Argument] 是只读配置，脚本无法把值写回输入框，
// 所以开关状态存在本地存储里，由 generic 按钮打开，默认 30 分钟，抓到后立即自关。
const CAPTURE_TTL = 30 * 60 * 1000;

function captureEnabled(cfg) {
  // 两条路任一成立就抓：
  //   ① 插件里的「获取凭证」开关（长期授权，由你手动开关）
  //   ② generic 按钮打开的 30 分钟临时窗口（方便用，抓完自关）
  if (on((cfg || {}).capture)) return true;
  const st = loadStore();
  if (!on(st.capture)) return false;
  const until = Number(st.captureUntil || 0);
  return until > 0 && Date.now() < until;
}

function setCapture(enable, cfg) {
  if (enable) {
    saveStore({ capture: '1', captureUntil: Date.now() + CAPTURE_TTL });
    notify(cfg, '腾讯视频：获取凭证已开启',
      '请在 30 分钟内打开腾讯视频 App → 我的 → VIP 会员中心。\n抓取成功后会自动关闭，无需手动操作。');
  } else {
    saveStore({ capture: '', captureUntil: 0 });
    notify(cfg, '腾讯视频：获取凭证已关闭', '之后进入 App 不会再覆盖已保存的 Cookie。');
  }
  return $done();
}

function mask(v) {
  const s = String(v || '');
  if (!s) return '(空)';
  if (s.length <= 12) return s.slice(0, 2) + '***';
  return s.slice(0, 6) + '…' + s.slice(-4) + '（共 ' + s.length + ' 字符）';
}

function fmtTime(ts) {
  if (!ts) return '(未知)';
  const d = new Date(Number(ts) + 8 * 3600 * 1000);
  const p = function (n) { return (n < 10 ? '0' : '') + n; };
  return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()) +
    ' ' + p(d.getUTCHours()) + ':' + p(d.getUTCMinutes());
}

function showCred(cfg) {
  const st = loadStore();
  const jar = parseCookie(st.cookie);
  const keys = Object.keys(jar);
  const lines = [];
  if (!keys.length) {
    lines.push('尚未保存任何 Cookie。');
    lines.push('请点「获取凭证（打开30分钟）」，再进 App 打开 VIP 会员中心。');
  } else {
    lines.push('Cookie 字段（' + keys.length + ' 个）：');
    keys.forEach(function (k) {
      const isToken = /token|session|vuserid|openid/i.test(k);
      lines.push('  ' + k + ' = ' + (isToken ? mask(jar[k]) : jar[k]));
    });
    lines.push('');
    lines.push('登录态：' + (looksLoggedIn(jar) ? '正常' : '缺失'));
    lines.push('刷新地址：' + (st.authUrl ? '已保存' : '(无)'));
    lines.push('最近写入：' + fmtTime(st.updatedAt));
  }
  const until = Number(st.captureUntil || 0);
  if (on(st.capture) && until > Date.now()) {
    lines.push('获取凭证：窗口打开中，还剩 ' + Math.ceil((until - Date.now()) / 60000) + ' 分钟');
  } else {
    lines.push('获取凭证：已关闭');
  }
  notify(cfg, '腾讯视频：凭证查看', lines.join('\n'));
  return $done();
}

/**
 * 「复制 Cookie」：把完整 Cookie 放进剪贴板，方便手动填进插件输入框。
 *
 * 为什么需要这个按钮：Loon 的插件 [Argument] 是只读配置，脚本只有读权限，
 * 没有任何 API 能把值写回输入框 —— 这是 Loon 的设计，改不了。
 * 所以只能退一步：把值放到剪贴板，你手动粘贴一次。
 */
function copyCred(cfg) {
  const st = loadStore();
  const cookie = String(st.cookie || '');
  if (!cookie) {
    notify(cfg, '腾讯视频：没有可复制的 Cookie',
      '尚未保存任何 Cookie。\n请先点「获取凭证（打开30分钟）」，再进 App 打开 VIP 会员中心。');
    return $done({});
  }
  const jar = parseCookie(cookie);
  const brief = '已复制到剪贴板（' + Object.keys(jar).length + ' 个字段，' + cookie.length + ' 字符）。\n' +
    '要填到插件里就长按输入框粘贴。\n登录态：' + (looksLoggedIn(jar) ? '正常' : '缺失');
  log('复制 Cookie：' + cookie.length + ' 字符');
  try {
    $notification.post('腾讯视频：Cookie 已复制', '腾讯视频', brief, { clipboard: cookie });
  } catch (e) {
    // 老版本 Loon 不支持 clipboard，退回把完整内容写进通知
    notify(cfg, '腾讯视频：Cookie（手动复制）', cookie);
    return $done({});
  }
  return $done({});
}

/**
 * 「诊断」：签到失败时用来定位到底断在哪一步。
 * 依次探测 Cookie 里的关键字段、签到接口、刷新接口，把每一步的真实返回报出来。
 */
async function diagnose(cfg) {
  const st = loadStore();
  const jar = parseCookie(st.cookie);
  const lines = [];

  const keys = Object.keys(jar);
  lines.push('【Cookie】' + keys.length + ' 个字段');
  const need = ['vqq_vusession', 'vqq_access_token', 'vqq_refresh_token',
    'vqq_vuserid', 'vqq_openid', 'main_login'];
  need.forEach(function (k) {
    lines.push('  ' + (jar[k] ? '✓ ' : '✗ ') + k +
      (jar[k] ? ' = ' + mask(jar[k]) : ' 缺失'));
  });

  const authUrl = cfg.authUrl || st.authUrl || '';
  if (authUrl) {
    const p = parseAuthParams(authUrl);
    lines.push('【刷新地址】vappid=' + (p.vappid || '?') +
      ' vsecret=' + (p.vsecret ? '有' : '无') +
      ' type=' + (p.type || '?') +
      ' g_vstk=' + (p.g_vstk ? '有(一次性)' : '无') +
      ' g_actk=' + (p.g_actk ? '有(一次性)' : '无'));
  } else {
    lines.push('【刷新地址】未保存 → 无法自动续期');
  }
  lines.push('【写入时间】' + fmtTime(st.updatedAt));

  // 实际打一次签到接口（用副本，避免它的 Set-Cookie 污染后面的刷新基准）
  lines.push('');
  lines.push('【签到接口】');
  try {
    const probeJar = Object.assign({}, jar);
    const p = await checkIn(cfg, probeJar);
    lines.push('  ok=' + p.ok + ' ret=' + p.ret + ' msg=' + (p.msg || '(空)'));
    if (p.ok) {
      const v = Number(p.data.check_in_score);
      lines.push('  check_in_score=' + (isNaN(v) ? '?' : v) +
        (v === 0 ? '（今天已签过）' : ''));
    }
  } catch (e) {
    lines.push('  请求异常: ' + e.message);
  }

  // 实际打一次刷新接口
  lines.push('');
  lines.push('【刷新接口】');
  if (!authUrl) {
    lines.push('  跳过（没有刷新地址）');
  } else {
    const testJar = Object.assign({}, jar);
    try {
      const got = await refreshCookie(cfg, testJar);
      lines.push(got ? '  刷新成功，新会话已保存' : '  刷新失败（详见 Loon 日志）');
    } catch (e) {
      lines.push('  刷新异常: ' + e.message);
    }
  }

  notify(cfg, '腾讯视频签到：诊断结果', lines.join('\n'));
  return $done();
}

function notify(cfg, title, body) {
  const v = cfg.notify;
  // 注意：这里不能把变量命名为 on，会遮蔽全局的 on() 判断函数
  const enabled = !(v === false || v === 0 || /^(0|false|no|off)$/i.test(String(v)));
  log(title + ' | ' + body);
  if (!enabled) return;
  try { $notification.post(title, '腾讯视频', body); } catch (e) { }
}

function json(text) {
  try { return JSON.parse(text); } catch (e) { return {}; }
}

// 有些老接口会把 JSON 包成 QZOutputJson=({...});
function unwrap(text) {
  let s = String(text || '').trim();
  if (!s) return '';
  const m = /^[A-Za-z0-9_]*OutputJson\s*=\s*\(([\s\S]*)\)\s*;?\s*$/.exec(s);
  if (m) s = m[1];
  return s;
}

// Header 名大小写不统一，统一按小写取
function hget(headers, name) {
  if (!headers) return '';
  const want = String(name).toLowerCase();
  const keys = Object.keys(headers);
  for (let i = 0; i < keys.length; i++) {
    if (keys[i].toLowerCase() === want) return String(headers[keys[i]]);
  }
  return '';
}

/* ============================== Cookie ============================== */

function parseCookie(str) {
  const jar = {};
  String(str || '').split(';').forEach(function (part) {
    const i = part.indexOf('=');
    if (i <= 0) return;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k && v) jar[k] = v;
  });
  return jar;
}

function absorbCookies(headers, jar) {
  let raw = hget(headers, 'set-cookie');
  if (!raw) return jar;
  const list = raw.split(/,(?=\s*[A-Za-z0-9_\-]+=)/);
  list.forEach(function (item) {
    const m = /^\s*([A-Za-z0-9_\-]+)=([^;]*)/.exec(String(item));
    if (m && m[2] !== '') jar[m[1]] = m[2];
  });
  return jar;
}

function cookieHeader(jar) {
  return Object.keys(jar).map(function (k) { return k + '=' + jar[k]; }).join('; ');
}

// Cookie 里必须有这串，缺了说明抓的不是登录态
function looksLoggedIn(jar) {
  return !!(jar['vqq_access_token'] || jar['vqq_vusession']);
}

/* ============================== HTTP ============================== */

function http(opts) {
  return new Promise(function (resolve, reject) {
    const method = (opts.method || 'GET').toUpperCase();
    const req = {
      url: opts.url,
      headers: Object.assign({
        'user-agent': UA,
        'content-type': 'application/json',
        'referer': REFERER
      }, opts.headers || {}),
      timeout: opts.timeout || 15000,
      // 自己管理 Cookie（absorbCookies），关掉运行时的隐式复用
      'auto-cookie': false
    };
    if (opts.body !== undefined) req.body = opts.body;
    if (opts.noRedirect) req['auto-redirect'] = false;

    const cb = function (err, resp, data) {
      if (err) {
        const msg = typeof err === 'string' ? err
          : (err.error || err.message || JSON.stringify(err));
        return reject(new Error('网络错误: ' + msg));
      }
      const out = {
        status: (resp && resp.status) || 0,
        headers: (resp && resp.headers) || {},
        body: data === undefined || data === null ? '' : String(data)
      };
      // 服务端会在任意响应里轮换 vqq_vusession，把新值收进调用方传的 jar 并落盘。
      // 之前不收，等于永远用第一次抓到的会话，隔天就失效。
      if (opts.jar) {
        const before = cookieHeader(opts.jar);
        absorbCookies(out.headers, opts.jar);
        if (cookieHeader(opts.jar) !== before) {
          saveStore({ cookie: cookieHeader(opts.jar), cookieAt: Date.now() });
          log('会话已轮换并保存');
        }
      }
      resolve(out);
    };
    try {
      if (method === 'GET') $httpClient.get(req, cb);
      else $httpClient.post(req, cb);
    } catch (e) {
      reject(e);
    }
  });
}

/* ============================== 模式一：抓凭证 ============================== */

/**
 * 抓取凭证。既支持 Request 脚本（拿请求头 Cookie、刷新地址），
 * 也支持 Response 脚本（拿 Set-Cookie 里轮换出来的新会话）。
 *
 * 之前只读请求侧，导致服务端轮换出来的 vqq_vusession 永远没被保存 ——
 * 存下来的还是当天那份，第二天自然失效。
 */
function captureMode(req, resp) {
  const cfg = getCfg();

  // 获取凭证开关：关闭时完全不碰已保存的凭证。
  if (!captureEnabled(cfg)) {
    log('获取凭证未开启，跳过抓取');
    return $done({});
  }

  const url = String(req.url || '');
  const patch = {};
  let hit = '';
  let reqCookie = '';   // 请求侧完整 Cookie
  let respCookie = '';  // 响应侧轮换出来的增量子集

  // ① 请求侧：App 打开会员中心时，接口请求头带着完整登录 Cookie
  if (/^https:\/\/vip\.video\.qq\.com\//.test(url)) {
    const ck = hget(req.headers, 'cookie');
    if (ck && /vqq_/.test(ck)) {
      reqCookie = ck;
      if (/new_task_system|comm_cgi/.test(url)) patch.lastApi = url.slice(0, 120);
      hit = '请求侧 Cookie ' + ck.length + ' 字节';
    }
  }

  // ② 会话刷新地址：带 vappid/vsecret/g_vstk/g_actk，Cookie 过期时用它续期
  if (/^https:\/\/access\.video\.qq\.com\/user\/auth_refresh/.test(url)) {
    patch.authUrl = url;
    const ck2 = hget(req.headers, 'cookie');
    if (ck2) reqCookie = reqCookie || ck2;
    hit = '刷新地址 + Cookie';
  }

  // ③ 响应侧：这里才是第二天能用的关键。
  // 服务端每次请求都可能 Set-Cookie 轮换 vqq_vusession / vqq_access_token，
  // 只存请求里的那份，等于一直用旧会话，隔天必失效。
  // 注意：响应里的轮换值是「子集」，不能覆盖请求侧那份，两者要合并。
  if (resp && /^https:\/\/(vip|access)\.video\.qq\.com\//.test(url)) {
    if (hget(resp.headers, 'set-cookie')) {
      const rotated = absorbCookies(resp.headers, {});
      const names = Object.keys(rotated);
      if (names.length) {
        respCookie = cookieHeader(rotated);
        hit += ' | 响应侧轮换: ' + names.join(',');
      }
    }
  }

  if (Object.keys(patch).length || reqCookie || respCookie) {
    const prev = loadStore();
    // 三方并集：已保存的 + 请求侧完整 Cookie + 响应侧轮换值。
    // 顺序很重要，响应侧最后合并，保证轮换出的新会话覆盖旧值。
    const merged = Object.assign(
      {},
      parseCookie(prev.cookie),
      parseCookie(reqCookie),
      parseCookie(respCookie)
    );
    if (Object.keys(merged).length) patch.cookie = cookieHeader(merged);
    const cookieChanged = patch.cookie && patch.cookie !== prev.cookie;
    const authChanged = !!(patch.authUrl && patch.authUrl !== prev.authUrl);
    const ok = looksLoggedIn(parseCookie(patch.cookie || prev.cookie || ''));
    // 抓到登录态就关掉临时窗口，避免忘记关导致反复覆盖。
    // 插件里的「获取凭证」开关存在 $argument 里，这里改不到，也不该改。
    if (ok && (cookieChanged || authChanged)) {
      patch.capture = '';
      patch.captureUntil = 0;
    }
    const saved = saveStore(patch);
    log('凭证已' + ((cookieChanged || authChanged) ? '更新' : '命中') + '，' +
      (saved.authUrl ? '含刷新地址' : '无刷新地址') +
      '，Cookie ' + String(saved.cookie || '').length + ' 字节');
    if (!cookieChanged && !authChanged) return $done({});
    const tail = on(getCfg().capture)
      ? '插件里的「获取凭证」开关仍开着，下次进 App 会再抓一次；不想这样就把它关掉。'
      : '获取凭证窗口已自动关闭。';
    notify(getCfg(), ok ? '腾讯视频：凭证已保存' : '腾讯视频：凭证不完整',
      (hit ? hit + '\n\n' : '') +
      (ok ? '点「查看凭证」可核对。\n' + tail
        : '没抓到登录态 Cookie，请在 App 里进入 VIP 会员中心后再试一次'));
  } else {
    log('命中规则但没解析出 Cookie: ' + url.slice(0, 100));
  }
  return $done({});
}

// 开关型参数统一判定
function on(v) {
  if (v === true || v === 1) return true;
  return /^(1|true|yes|on)$/i.test(String(v === undefined || v === null ? '' : v));
}

/* ============================== 业务 ============================== */

/**
 * trpc 接口的返回有两种形态：
 *  - 成功：body 是 JSON，如 {"ret":0,"err_msg":"OK","check_in_score":5}
 *  - 失败：body 为空，错误码在响应头 trpc-func-ret / trpc-error-msg 里
 */
function parseRpc(res) {
  const body = unwrap(res.body);
  const data = body ? json(body) : {};
  const funcRet = hget(res.headers, 'trpc-func-ret');
  const funcMsg = hget(res.headers, 'trpc-error-msg');
  const hasRet = data && Object.prototype.hasOwnProperty.call(data, 'ret');
  let ok;
  if (hasRet) ok = Number(data.ret) === 0;
  else if (funcRet !== '') ok = funcRet === '0';
  else ok = false; // 既没有 body 也没有错误头，按失败处理，别误报成功
  return {
    ok: ok,
    ret: hasRet ? data.ret : (funcRet || '?'),
    msg: data.err_msg || data.msg || funcMsg || (body ? '' : '空响应'),
    data: data
  };
}

function isTokenExpired(p) {
  const msg = String(p.msg || '').toLowerCase();
  return /token|authorize|登录|auth|expire|过期/.test(msg) && !p.ok;
}

/**
 * 从存下来的 auth_refresh 地址里取出 vappid / vsecret / type。
 * 这三个是固定参数，可以长期复用。
 */
function parseAuthParams(authUrl) {
  const out = {};
  String(authUrl || '').replace(/[?&]([^=&]+)=([^&]*)/g, function (_, k, v) {
    out[decodeURIComponent(k)] = decodeURIComponent(v);
    return _;
  });
  return out;
}

/**
 * 重新拼一个刷新地址。
 *
 * 关键点：抓包里那条地址上的 g_vstk / g_actk 是**一次性令牌**，用过一次就失效，
 * 所以存下来原样重放，隔天必然失败 —— 这是「第二天必挂」的主因。
 * 真正能长期续期的是 Cookie 里的 vqq_refresh_token，配合固定的
 * vappid / vsecret / type 就能换新会话，不需要 g_vstk / g_actk。
 */
function buildAuthUrl(authUrl, variant) {
  const p = parseAuthParams(authUrl);
  const parts = [];
  if (p.vappid) parts.push('vappid=' + encodeURIComponent(p.vappid));
  if (p.vsecret) parts.push('vsecret=' + encodeURIComponent(p.vsecret));
  parts.push('type=' + encodeURIComponent(p.type || 'qq'));
  parts.push('g_tk=' + (Date.now() % 2147483647));
  if (variant === 'full') {
    // 原样带上一遍（万一服务端还认）
    if (p.g_vstk) parts.push('g_vstk=' + encodeURIComponent(p.g_vstk));
    if (p.g_actk) parts.push('g_actk=' + encodeURIComponent(p.g_actk));
  }
  parts.push('_=' + Date.now());
  return 'https://access.video.qq.com/user/auth_refresh?' + parts.join('&');
}

/**
 * 刷新会话。多路尝试，任一成功即可：
 *   ① 用 vqq_refresh_token 重新拼地址（不带一次性令牌）—— 长期有效的主路径
 *   ② 原样重放存下来的地址（带 g_vstk/g_actk，偶尔仍有效）
 * 每路都跟随重定向，把所有 Set-Cookie 都收下来。
 */
async function refreshCookie(cfg, jar) {
  const st = loadStore();
  const authUrl = cfg.authUrl || st.authUrl || '';
  if (!authUrl) {
    log('没有刷新地址，无法续期');
    return null;
  }
  if (!/^https:\/\/access\.video\.qq\.com\//.test(String(authUrl))) {
    log('刷新地址不在 access.video.qq.com 域内，已跳过');
    return null;
  }
  // 没有 refresh_token 就基本没法自动续期
  const hasRefresh = !!jar['vqq_refresh_token'];
  log('刷新会话：refresh_token=' + (hasRefresh ? '有' : '无') +
    '，vuserid=' + (jar['vqq_vuserid'] ? '有' : '无'));

  const candidates = [];
  // ① 主路径：重新拼地址，不带一次性令牌
  candidates.push({ name: 'refresh_token 重建', url: buildAuthUrl(authUrl, 'clean') });
  // ② 兜底：原样重放
  candidates.push({ name: '原地址重放', url: buildAuthUrl(authUrl, 'full') });

  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    // 基准 = 这次请求实际发出去的那串 Cookie。
    // 不能拿「存储里的值」当基准：http() 回调里会把 Set-Cookie 落盘，
    // 前面的请求（比如签到）也可能已经刷新过一次，拿存储比会误判成"没变化"。
    const sent = cookieHeader(jar);
    let res;
    try {
      res = await http({
        url: c.url,
        headers: {
          cookie: sent,
          referer: 'https://v.qq.com',
          // 这个接口会 302，跟随重定向才能拿到落在后续跳转上的 Set-Cookie
          'auto-redirect': true
        },
        jar: jar
      });
    } catch (e) {
      log(c.name + ' 请求失败: ' + e.message);
      continue;
    }
    absorbCookies(res.headers, jar);
    const now = cookieHeader(jar);
    const changed = now !== sent;
    const after = jar['vqq_vusession'] || '';
    log(c.name + ' → HTTP ' + res.status +
      '，Cookie 变化=' + (changed ? '有' : '无') +
      '，vusession=' + (after ? '有' : '无'));
    // 拿到 session 且这次响应确实换了新值，才算刷新成功
    if (after && changed) {
      saveStore({ cookie: now, cookieAt: Date.now() });
      log('会话已刷新（' + c.name + '）');
      return jar;
    }
    // 没换到就试下一条
  }
  log('两条刷新路径都没换到新会话');
  return null;
}

async function checkIn(cfg, jar) {
  const res = await http({
    url: RPC + '/CheckIn?rpc_data=%7B%7D',
    headers: { cookie: cookieHeader(jar) },
    jar: jar
  });
  return parseRpc(res);
}

async function claimWatch(cfg, jar) {
  const res = await http({
    url: RPC + '/ProvideAward?rpc_data=%7B%22task_id%22%3A1%7D',
    headers: { cookie: cookieHeader(jar) },
    jar: jar
  });
  return parseRpc(res);
}

async function queryScore(jar) {
  const res = await http({
    url: 'https://vip.video.qq.com/fcgi-bin/comm_cgi?name=spp_vscore_user_mashup&cmd=&otype=xjson&type=1',
    headers: { cookie: cookieHeader(jar) },
    jar: jar
  });
  const d = json(unwrap(res.body));
  if (!d || Number(d.ret) !== 0) return null;
  return {
    level: (d.lscore_info && d.lscore_info.level) || '',
    vscore: (d.lscore_info && d.lscore_info.score) || '',
    points: (d.cscore_info && d.cscore_info.vip_score_total) || ''
  };
}

async function run() {
  const cfg = getCfg();
  const dry = /^(1|true|yes)$/i.test(String(cfg.dry));

  let delay = parseInt(String(cfg.delay || 0), 10);
  if (isNaN(delay) || delay < 0) delay = 0;
  if (delay > 240) delay = 240; // Loon cron 默认 300 秒超时，别把自己拖死
  if (delay > 0) {
    const wait = Math.floor(Math.random() * delay * 1000);
    log('随机延迟 ' + Math.round(wait / 1000) + ' 秒后开始');
    await new Promise(function (r) { setTimeout(r, wait); });
  }

  const jar = parseCookie(cfg.cookie);
  if (!looksLoggedIn(jar)) {
    notify(cfg, '腾讯视频签到：缺少凭证',
      '在腾讯视频 App 里打开「VIP 会员中心」，并确认插件里的「获取凭证」开关是打开的');
    return $done();
  }
  log('凭证已载入（' + Object.keys(jar).length + ' 个 cookie 字段）');

  const lines = [];

  if (dry) {
    const p = await checkIn(cfg, jar);
    lines.push('[试运行] 未实际签到，接口返回 ret=' + p.ret +
      (p.msg ? ' msg=' + p.msg : ''));
    const s = await queryScore(jar).catch(function () { return null; });
    if (s) lines.push('当前等级 ' + (s.level || '?') + '，V力值 ' + (s.vscore || '?') +
      '，积分 ' + (s.points || '?'));
    notify(cfg, '腾讯视频签到（试运行）', lines.join('\n'));
    return $done();
  }

  // ① 签到；遇到 token 失效先刷新会话再重试一次
  let p = await checkIn(cfg, jar);
  if (isTokenExpired(p)) {
    log('会话失效（' + p.msg + '），尝试刷新');
    const refreshed = await refreshCookie(cfg, jar).catch(function (e) {
      log('刷新失败: ' + e.message);
      return null;
    });
    if (refreshed) p = await checkIn(cfg, jar);
    else log('刷新没成功，用原 Cookie 再试一次');
  }

  if (!p.ok) {
    // 失败时把诊断信息一起报出来，省得你再点一次诊断
    const st = loadStore();
    const j2 = parseCookie(st.cookie);
    const missing = [];
    ['vqq_access_token', 'vqq_refresh_token', 'vqq_vuserid'].forEach(function (k) {
      if (!j2[k]) missing.push(k);
    });
    const why = [];
    why.push('签到失败: ret=' + p.ret + (p.msg ? ' / ' + p.msg : ''));
    if (missing.length) why.push('Cookie 缺关键字段: ' + missing.join(', '));
    if (!cfg.authUrl && !st.authUrl) why.push('没有刷新地址，无法自动续期');
    if (!j2['vqq_refresh_token']) why.push('没有 refresh_token，隔天必失效');
    why.push('');
    why.push('点「诊断」可看每一步的真实返回。');
    why.push('要恢复：打开「获取凭证」→ 进 App 打开 VIP 会员中心 → 回插件关掉');
    notify(cfg, '腾讯视频签到失败', why.join('\n'));
    return $done();
  }

  const score = Number(p.data.check_in_score);
  if (isNaN(score)) {
    lines.push('签到接口返回成功，但没读到分数：' + JSON.stringify(p.data).slice(0, 120));
  } else if (score > 0) {
    lines.push('签到成功，获得 V力值 +' + score);
  } else {
    lines.push('今日已签到过（服务端幂等，本次 +0）');
  }

  // ② 领「观看」任务的 V力值（每日一次，失败不影响主流程）
  if (/^(1|true|yes)$/i.test(String(cfg.claimWatch))) {
    try {
      const w = await claimWatch(cfg, jar);
      if (w.ok) {
        const v = Number(w.data.provide_value);
        lines.push(isNaN(v) ? '观看任务奖励已领取'
          : (v > 0 ? '观看任务奖励 +' + v + ' V力值' : '观看任务今日已领过'));
      } else {
        lines.push('观看任务未领到: ret=' + w.ret + (w.msg ? ' ' + w.msg : ''));
      }
    } catch (e) {
      lines.push('观看任务异常: ' + e.message);
    }
  }

  // ③ 回显等级/积分（只读，失败就跳过）
  try {
    const s = await queryScore(jar);
    if (s) {
      lines.push('当前等级 ' + (s.level || '?') + '，V力值 ' +
        (s.vscore || '?') + '，积分 ' + (s.points || '?'));
    }
  } catch (e) { }

  notify(cfg, '腾讯视频签到', lines.join('\n'));
  return $done();
}

/* ============================== 入口 ============================== */

(function main() {
  const cfg = getCfg();

  // generic 入口靠 $argument 里的 action 区分动作
  const action = String(cfg.action || '').toLowerCase();
  if (action === 'show' || action === 'cred') return showCred(cfg);
  if (action === 'copy') return copyCred(cfg);
  if (action === 'diag' || action === 'diagnose') return diagnose(cfg);
  if (action === 'on' || action === 'capture') return setCapture(true, cfg);
  if (action === 'off') return setCapture(false, cfg);

  try {
    if (typeof $request !== 'undefined' && $request && $request.url) {
      // 同时支持 Request / Response 两种脚本：Response 脚本里能读到服务端轮换的新 Cookie
      const resp = (typeof $response !== 'undefined' && $response) ? $response : null;
      captureMode($request, resp);
      return;
    }
  } catch (e) { /* 忽略，走签到流程 */ }

  Promise.resolve()
    .then(run)
    .catch(function (e) {
      const cfg = getCfg();
      notify(cfg, '腾讯视频签到异常', String((e && (e.stack || e.message)) || e));
      try { $done(); } catch (err) { }
    });
})();
