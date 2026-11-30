# 腾讯视频 会员签到 — Loon 脚本

> 仅用于本人账号自用。接口依据抓包分析，与腾讯官方无关；接口和活动规则随时可能变化，自动化签到有账号风控风险，请自行判断是否使用。

## 文件

| 文件 | 说明 |
| --- | --- |
| `tencent_video_sign.js` | 主脚本，一份文件兼顾「抓 Cookie」和「定时签到」两种模式 |
| `tencent_video_sign.plugin` | Loon 插件，含参数界面 + 4 条规则 + MitM 域名 |

## 安装

### 0. 前提

- Loon 已购买并能正常连接；
- Loon → 更多 → iCloud Drive → 打开「自动同步」；
- 做好 MitM：Loon 设置 → MitM → 生成 CA → 安装描述文件 → iOS 设置 → 通用 → 关于本机 → 证书信任设置里打开完全信任。

### 1. 放脚本

把 `tencent_video_sign.js` 放进 iCloud Drive 的 `Loon/Script/`。

### 2. 加规则（方案 A：UI 手动）

Loon → 脚本 → 右上 `+`，脚本位置都选「本地」并挑到 `tencent_video_sign.js`，超时 300：

| 类型 | 填什么 | 别名 |
| --- | --- | --- |
| Cron | `40 8 * * *` | 腾讯视频签到 |
| Generic | 不用填 | 立即签到一次 |
| HTTP Request | `^https://vip\.video\.qq\.com/` | 抓取凭证 |
| HTTP Request | `^https://access\.video\.qq\.com/user/auth_refresh` | 抓取刷新地址 |

`[MitM]` 的 `hostname` 里加上：`vip.video.qq.com, access.video.qq.com, film.video.qq.com`

### 3. 抓 Cookie（只需一次）

打开腾讯视频 App → 我的 → VIP 会员中心（签到那个页面），加载完成后会收到通知「凭证已保存」。
脚本会从 `vip.video.qq.com` 的请求里取整串 Cookie，并顺手记下 `access.video.qq.com/user/auth_refresh` 那条带 `vappid/vsecret` 的地址——Cookie 过期时用它自动续期。

### 4. 验证

点「立即签到一次」，看通知；日志在 Loon → 脚本 → 日志。

### 方案 B：插件

`tencent_video_sign.plugin` 打包了参数界面和全部规则，但它必须走 **URL 安装**（Loon 的插件只能填地址，不能选本地文件）：放到 GitHub raw / Gist 等可直链的位置，然后 配置 → 插件 → `+` → 粘贴 URL。要求 **Loon ≥ 3.5.1(983)**。

## 脚本做了什么

1. `GET /rpc/trpc.new_task_system.task_system.TaskSystem/CheckIn?rpc_data={}` — 签到领 V力值；
2. `GET .../TaskSystem/ProvideAward?rpc_data={"task_id":1}` — 领「观看」任务的 V力值；
3. `GET /fcgi-bin/comm_cgi?name=spp_vscore_user_mashup&type=1` — 回显等级 / V力值 / 积分；
4. 返回 `trpc-func-ret: -11 token authorize failed` 时，先用记下的 `auth_refresh` 地址刷新 `vqq_vusession`，再重试一次签到。

## 参数

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| `cookie` | 空 | 抓凭证时自动并集保存，一般不用手填 |
| `authUrl` | 空 | 抓到的会话刷新地址，用于自动续期 |
| `dry` | false | 只查状态，不签到、不领奖 |
| `claimWatch` | true | 顺带领「观看」任务奖励 |
| `notify` | true | 关闭后不推送 |
| `delay` | 0 | 启动前随机等待 0~N 秒（脚本内上限 240，避免撞 Loon 300 秒超时） |
| `cron` | 40 8 * * * | 定时表达式（仅插件用） |

不用插件也行，参数用字符串形式：
`cron "40 8 * * *" then script("tencent_video_sign.js", "delay=300") with tag="腾讯视频签到", timeout=300`

## 关于返回值

这个接口有两种返回形态，脚本都处理了：

- **成功**：body 是 JSON，`{"ret":0,"err_msg":"OK","check_in_score":5}`；`check_in_score` 为 0 表示今天已经签过（服务端幂等，不会重复扣次数）；
- **失败**：body 是**空的**，错误码在响应头 `trpc-func-ret` / `trpc-error-msg` 里（例如 `-11 token authorize failed`）。所以只看 body 会误判成功，脚本是两处一起读的。

## 常见情况

- **「今日已签到过（本次 +0）」**：正常，重复跑幂等。
- **「token authorize failed」且刷新也没救回来**：Cookie 彻底过期，在 App 里重新进一次 VIP 会员中心重抓。
- **观看奖励领不到**：每天只能领一次，`already provided` 属正常。
- 已知限制：V力值每月有上限，签满后接口仍返回成功但不再加分，这是活动规则不是脚本问题。

## 免责

自动化签到可能违反活动规则，存在奖励清零或账号受限的风险。请只对自己的账号低频运行，不要多开或商用。
