# LivingBot 随身（Android）

LivingBot 2.0 的原生 Android 客户端：出门时连回自己 Mac 上的 LivingBot，看会话、发消息、点审批、看/取消任务。

- 语言与框架：Kotlin + Jetpack Compose（Material 3），单模块 `app`。
- 最低系统：Android 8.0（API 26）；目标 API 34。
- 数据来源：Mac 上 workbench 的 HTTP API（与 `apps/web` 共用同一套 `/api/snapshot`、`/api/submissions`、`/api/tasks/...`）。
  默认每 2 秒拉一次快照，聊天页每 1.5 秒拉一次消息；没有 WebSocket/SSE。

## 构建

需要 JDK 17+（本机用 JDK 21）和 Android SDK（platform 36、build-tools 35/36）。

```bash
cd apps/android
gradle :app:assembleDebug        # Gradle 8.14.6 + JDK 21
# 产物：app/build/outputs/apk/debug/app-debug.apk
```

本机没有全局 `gradle` 命令时，可以直接用缓存里的可执行文件：
`~/.gradle/wrapper/dists/gradle-8.14.6-bin/*/gradle-8.14.6/bin/gradle :app:assembleDebug`。

`local.properties` 里的 `sdk.dir` 是本机路径，换机器时改一下即可。

## 第一次连接

1. 在 Mac 上打开 LivingBot 2.0，确保 workbench 在跑。
2. 找到 `~/Library/Application Support/LivingBot 2/data/workbench-endpoint.json`，里面有两样东西：
   - `origin`：服务地址（如 `http://127.0.0.1:52426`）
   - `token`：连接令牌
3. 打开 App，把地址和令牌粘进去，点「连接」。连上一次后会记住，下次直接进会话列表。
   想换服务器：会话页右上角「更换服务器」。

> 后端只监听 Mac 的本机回环地址。真机要连回去需要一条通道（方案里的 Cloudflare Tunnel，
> 或局域网端口转发）；用 USB 调试时也可以 `adb reverse tcp:52426 tcp:52426` 后填 `http://127.0.0.1:52426`。

调试/自动化可以直接带参数启动，跳过手输：

```bash
adb shell am start -n dev.livingbot.companion/.MainActivity \
  --es url "http://127.0.0.1:52426" --es token "<token>"
```

## 页面

- **会话**：最近会话列表；顶部有等待审批时的琥珀色提示条；行内三态预览（等你决定 / 正在 · 某任务 / 最后一条消息），未读蓝点。
- **聊天**：左右气泡、乐观发送（失败可点重发）、顶栏显示对方是否正在干活。
- **审批**：`plugin-approval` / `approval` 显示说明与命令，带倒计时和进度条，支持允许一次 / 始终允许 / 拒绝；
  选择题点选项即提交；允许自填时提供输入框。
- **任务**：正在运行（running 绿色呼吸点、waiting 琥珀点、queued 灰点）+ 最近 12 条历史；运行中的任务可取消（带确认弹窗）。

## 目录

```
app/src/main/java/dev/livingbot/companion/
├── LivingBotApp.kt / MainActivity.kt   Application 与入口
├── data/Models.kt                      数据模型（Bot / Conversation / Task / Interaction …）
├── net/WorkbenchApi.kt                 HTTP 客户端（HttpURLConnection + org.json）
├── state/Store.kt                      连接状态、定时轮询、所有写操作
└── ui/                                 Compose 界面与设计令牌
```
