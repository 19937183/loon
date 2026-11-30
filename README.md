# 腾讯视频签到 — Loon 脚本

仓库：<https://github.com/19937183/loon>

## 插件安装地址（推荐）

```
https://raw.githubusercontent.com/19937183/loon/main/tencent_video_sign.remote.plugin
```

Loon → 配置 → 插件 → `+` → 粘贴 → 保存 → 确认开关开启。

插件里 9 条 `script(...)` 已全部指向本仓库的 raw 地址，**装完即用，不需要手动放 js**。

## 其他文件

| 文件 | 用途 |
| --- | --- |
| `tencent_video_sign.js` | 主脚本 |
| `tencent_video_sign.plugin` | 插件（脚本路径为相对路径，需把 js 放 Loon/Script/） |
| `tencent_video_sign.remote.plugin` | 插件（脚本路径为绝对 raw，装完即用） |
| `README.md` | 本说明 |

直接下载脚本：
```
https://raw.githubusercontent.com/19937183/loon/main/tencent_video_sign.js
```

## 安装前提

- Loon 版本 ≥ 3.5.1(983)（插件用了新版 `script(...)` 语法）
- MitM 域名：`vip.video.qq.com, access.video.qq.com, film.video.qq.com`
- 已安装并信任 Loon 的 CA 证书

## 抓 Cookie

**方式 A（插件开关）**
1. 插件设置 → 打开「获取凭证」
2. 进 App 打开 VIP 会员中心
3. 看到「凭证已保存」→ **回插件把开关关掉**

**方式 B（临时窗口，推荐）**
1. 点插件里的「获取凭证（打开30分钟）」
2. 进 App → 抓到后窗口自动关闭

抓完点「查看凭证」核对保存的内容。

## 签到

默认每天 08:40（`cron = 40 8 * * *`），也可点「立即签到一次」手动跑。

脚本行为：
1. `CheckIn` 签到领 V力值
2. `ProvideAward` 领「观看」任务奖励
3. `spp_vscore_user_mashup` 回显等级 / V力值 / 积分
4. 返回 `token authorize failed` 时，用记下的 `auth_refresh` 地址刷新会话后再试一次

## 常见说明

- **插件设置里的 `cookie` 框永远是空的** —— Loon 的 `[Argument]` 是只读配置，脚本无法把抓到的值写回输入框。核对请用「查看凭证」按钮。
- **「今日已签到（本次 +0）」** 属正常，服务端幂等。
- **V力值每月有上限**，签满后接口仍返回成功但不再加分，这是活动规则。

## 免责

仅供本人账号自用。接口依据抓包分析，与腾讯官方无关；自动化签到存在账号风控风险，请自行评估。
