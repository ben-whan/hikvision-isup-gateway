# Hikvision ISUP 媒体网关

把一台通过 ISUP 5.0 主动注册的海康摄像头接到 Laravel。浏览器可看实时画面、取 JPEG 截图，并用麦克风和设备双向对讲。[配套 Laravel 插件](https://github.com/ben-whan/laravel-hikvision-isup)

| 模式 | 视频来源 | 对讲另一端 | 运行环境 |
| --- | --- | --- | --- |
| 本地演示 | FFmpeg 动态测试图 | 网关经过 G.711 编解码后回送 | Windows、macOS 或 Linux，Node.js 22.9+ 和 FFmpeg |
| 真机 | 注册设备的主码流或子码流 | 摄像头麦克风和扬声器 | Linux x86-64、同版海康 ISUP SDK 头文件和运行库、C++17、Node.js 和 FFmpeg |

本项目提供 HTTP、WebSocket 服务、浏览器示例及调用厂商 SDK 的 C++ 源码。每个进程服务一个设备标识和一个选定视频通道，可配置独立的语音通道。当前视频输出为每秒 6 帧、最大宽度 960 像素的无声 MJPEG，适合在浏览器中用 `<img>` 播放。截图取同一条流的新鲜帧。对讲支持单声道 G.711 A-law 8 kHz。海康 SDK 由部署者自行从厂商获取。

## 1. 五分钟本地演示

**通过 Laravel 体验完整链路**。准备 PHP 8.2+（ext-curl）、Composer、Node.js 22.9+ 和 FFmpeg，从同一父目录执行：

```sh
git clone https://github.com/ben-whan/laravel-hikvision-isup.git
git clone https://github.com/ben-whan/hikvision-isup-gateway.git
cd hikvision-isup-gateway
npm ci
composer install --working-dir=examples/laravel
npm run demo:laravel
```

打开 [Laravel 联调页](http://127.0.0.1:8080)。页面通过 Laravel 插件向网关请求预览地址、JPEG 和对讲会话；实时画面与语音通过网关签发的地址传输。默认使用 FFmpeg 测试图和 G.711 音频回声，无需摄像头或 SDK。启动器为本次运行生成服务端令牌，并在退出时关闭两个进程。8080、9080 应为空闲端口，可分别设置 `LARAVEL_DEMO_PORT`、`PORT`。用 `npm run test:laravel` 可在临时端口自动检查预览、截图及对讲音频往返。

**单独运行网关演示**。

先确认 `node --version`、`npm --version` 和 `ffmpeg -version` 可执行。FFmpeg 需要包含 lavfi、testsrc2 和 MJPEG 编解码器。

```sh
git clone https://github.com/ben-whan/hikvision-isup-gateway.git
cd hikvision-isup-gateway
npm ci
npm test
npm run demo
```

打开 **http://127.0.0.1:9080**。首次启动后等一秒，点击「预览」，应看到变化的测试图；点击「截图」，应看到独立静止的一帧。戴上耳机，点击「开始对讲」并允许麦克风，讲话应能听到回声；点击「结束对讲」后可以再次开启。停止服务用 Ctrl+C。

这个入口固定绑定回环地址。联调页的操作权限属于能使用该本机端口的人；请保留在个人开发机或 SSH 隧道内。演示模式用于验证浏览器、媒体处理和插件的接口契约。

## 2. 接入真实设备

**准备 SDK。** 从海康开放平台取得适用于 Linux x86-64 的 **ISUP SDK**，在独立目录解压并保留原目录结构。需要 `HCISUPCMS.h`、`HCISUPPublic.h`、`HCISUPStream.h`、对应的 `libHCISUPCMS.so`、`libHCISUPStream.so` 和同包附带的依赖。本项目使用带语音流媒体监听、推流及数据回调接口的 SDK。下方示例将头文件放在 `/opt/hik-isup/incCn`，库放在 `/opt/hik-isup/lib`。不同版本的目录和 OpenSSL 文件名请以实际包为准。[海康开放平台](https://open.hikvision.com/osp) · [ISUP SDK 接口目录](https://open.hikvision.com/hardware/v2/%E6%8E%A5%E5%8F%A3%E5%AE%9A%E4%B9%89/index.html)

在已安装 Node、FFmpeg、g++ 的 Linux 主机上，从本仓库根目录执行：

```sh
npm ci
export ISUP_INCLUDE=/opt/hik-isup/incCn
export ISUP_LIB_DIR=/opt/hik-isup/lib
sh native/build.sh
LD_LIBRARY_PATH="$ISUP_LIB_DIR" ldd build/isup-bridge
cp -n .env.example .env
chmod 600 .env
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

将最后生成的随机值保存在本机 `.env` 的 `GATEWAY_TOKEN` 中。这是 Laravel 调用网关的凭证。在同一个文件中设置以下值：

| 配置 | 填写内容 |
| --- | --- |
| `ISUP_DEVICE_ID`、`ISUP_KEY` | 与设备「平台接入」完全一致的设备 ID 和 ISUP 5.0 加密密码 |
| `ISUP_BIND`、`ISUP_PUBLIC_IP` | 本机监听 IPv4、摄像头实际可达的服务器 IPv4。专网/VPN 可使用其内网地址 |
| `ISUP_LIB_DIR`、`ISUP_COM_PATH` | 本机 SDK 库目录和组件目录的绝对路径 |
| `ISUP_CRYPTO_LIB`、`ISUP_SSL_LIB` | SDK 同包提供的两个 OpenSSL 库的绝对路径，核对实际文件名 |
| `ISUP_CHANNEL`、`ISUP_STREAM` | 视频通道（默认 1）、`main` 或 `sub`。通道 1 分别映射到 `101`、`102` |
| `ISUP_VOICE_CHANNEL` | 设备的对讲通道，默认跟随视频通道；示例配置为 1 |
| `CAMERA_NAME`、`PUBLIC_ORIGIN` | 应用使用的设备别名，以及浏览器可达的网关 HTTP(S) 源地址 |
| `ISUP_CMS_PORT`、`ISUP_VIDEO_PORT`、`ISUP_VOICE_PORT` | 默认 TCP 7660、7661、7662。摄像头需要能连到三个端口；使用 NAT 时内外端口保持一致 |

**设备设置。** 打开设备配置中的「网络 → 高级配置 → 平台接入」（名称随固件变化），启用 ISUP 5.0，将服务器地址和注册端口指向上述 IPv4 和 CMS 端口，填写一致的设备 ID、加密密码并保存。选择设备支持的 H.264/H.265 视频流，设备音频设置为 G.711 A-law、单声道、8 kHz，确认有音频输入、扬声器或外接音频输出。首版使用 TCP 媒体链路，应部署于受控专网或 VPN，限制三个 SDK 监听端口仅对设备网段开放。[海康设备 ISUP 配置说明](https://enpinfo.hikvision.com/hkwsen/unzip/20230410194813_20373_doc/GUID-486047D9-64D6-4E5E-B816-442AEFEFD8FD.html)

**先用浏览器验机。** 在 Linux 服务器执行：

```sh
npm start -- --local-ui
```

本机打开 http://127.0.0.1:9080 。远程服务器可在自己电脑执行 `ssh -L 9080:127.0.0.1:9080 user@server` 后打开同一地址。等设备显示在线并出现首帧，点击「预览」「截图」。点击「开始对讲」，让设备旁的人确认能听见你的声音，再请对方讲话确认浏览器也能听见。点击「结束对讲」并重新打开一次。`--local-ui` 始终绑定回环地址，请勿将这个联调页面反向代理至公网。

**供 Laravel 使用。** 结束本地联调进程，再执行 `npm start`。设置 `PUBLIC_ORIGIN` 为浏览器可达的 HTTPS 域名。反向代理转发 HTTP 和 WebSocket Upgrade，关闭实时预览响应缓冲；API、预览和语音路径都转发到网关。应用和网关分机部署时，Laravel 的服务端地址可使用私网域名。默认 HTTP 服务绑定 `127.0.0.1:9080`，正式模式只提供 API 与短时媒体链接。

## 3. 配套 Laravel 配置

按插件 README 安装 Composer 包。将示例地址换成 Laravel 服务器可达的网关根地址，并把 `CAMERA_GATEWAY_TOKEN` 设置为网关端的 `GATEWAY_TOKEN`。当网关的 `CAMERA_NAME` 不是 `front` 时，在 Laravel 配置中将 `CAMERA_GATEWAY_DEVICE` 设为该别名。

```dotenv
CAMERA_GATEWAY_URL=https://gateway.example
CAMERA_GATEWAY_TOKEN=
```

```php
$camera = app(\BenWhan\Camera\Cameras::class)->device('front');
$url = $camera->preview(channel: 1);     // 给已授权页面的 <img src> 使用
$jpeg = $camera->snapshot(channel: 1);   // 以 image/jpeg 返回
$session = $camera->openTalk(channel: 1);
// 将 websocket_url 返回给已获准操作此设备的浏览器。
$camera->closeTalk($session['session_id'], channel: 1); // 在结束操作时调用
```

子码流配置用 `substream: true` 调用预览和截图。Laravel 路由负责用户身份、设备权限和会话归属；浏览器只接收短时媒体链接。浏览器对讲示例见 `web/intercom.mjs` 和 `web/pcm-capture.js`。

也可在已导出 `GATEWAY_TOKEN` 的终端运行 `php examples/plugin-check.php /path/to/laravel/vendor/autoload.php`。默认请求本机 9080、front、通道 1；可用 `GATEWAY_URL`、`CAMERA_NAME`、`ISUP_CHANNEL`、`ISUP_STREAM` 覆盖。该检查会临时占用语音通道。

## 4. 接口与故障定位

| 方法和路径 | 成功结果 |
| --- | --- |
| GET /cameras/front/101/playback | JSON 的 `playback_url`，签名链接有效 5 分钟，到期重新获取 |
| GET /cameras/front/101/frame | 一张 JPEG；超过 3 秒没有新帧则返回 503 |
| POST /cameras/front/1/talk | 201，返回 `session_id` 和一次性 `websocket_url` |
| POST /cameras/front/1/talk/close | 提交 JSON `{"session_id":"…"}`，返回 204；重复关闭同一个会话安全 |

控制接口使用 Bearer 令牌。WebSocket 上行每帧为 640 字节 PCM（20 ms、16 kHz、单声道、有符号小端 16 位），下行使用同样编码。网关按设备回调包长发送下行音频。一次允许一个对讲会话，15 秒内未连接、连接断开或达到 5 分钟上限时自动释放。

| 现象 | 检查顺序 |
| --- | --- |
| 进程提示 media source disconnected | 查看桥接器阶段错误；用 ldd 核对依赖，核对 SDK 版本、组件目录和端口占用 |
| 预览或截图 503 | 检查设备注册状态、视频通道、设备到视频端口的连通性、FFmpeg 解码能力；等待一个关键帧 |
| 对讲 503 或无声 | 检查语音端口、语音通道、G.711 A-law、设备音频输入输出及浏览器麦克风权限 |
| 401 / 404 / 409 | 分别核对 Bearer 令牌、别名与通道、是否已有用户在对讲 |
| 浏览器没有麦克风或 WebSocket 连不上 | 使用 HTTPS 或本机回环，核对 HTTPS 证书、WSS 地址和代理的 Upgrade 配置 |

## 验证范围和许可

`npm test` 启动临时回环服务，实际解码 JPEG、读取 MJPEG、建立 WebSocket，并检查 G.711 回声、重复占用、一次性票据和会话关闭。模拟回声测试不能代替设备旁的双向听音验收。各型号与固件的注册、音视频能力需要真机验证。

项目源码按 [MIT](LICENSE) 发布。SDK、设备固件及 FFmpeg 按各自许可证单独获取。浏览器音频示例沿用配套 MIT Laravel 插件。
