# 腾讯视频签到

## 安装

```
https://raw.githubusercontent.com/19937183/loon/main/tencent_video_sign.remote.plugin
```

Loon → 配置 → 插件 → `+` → 粘贴 → 保存。

## 使用

1. 打开腾讯视频 App → 我的 → VIP 会员中心（一次即可）
2. 之后每天 08:40 自动签到

不需要开关、不需要手动填 Cookie。

## 文件

| 文件 | 说明 |
| --- | --- |
| `tencent_video_sign.js` | 脚本 |
| `tencent_video_sign.remote.plugin` | 插件（装这个） |
| `tencent_video_sign.plugin` | 插件（本地版，需把 js 放 Loon/Script/） |

## Cookie 长期有效

脚本会在每次请求时把服务端轮换的新 Cookie 存下来，所以不会隔天失效。
会话过期时用 refresh_token 自动续期。

## 免责

仅供本人账号自用。
