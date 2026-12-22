# 远程协作第二轮改造方案与验收清单

> 范围：① Tailscale 连接引导（三态提示 + 退避重试）；② 邀请体系改造（永久邀请、去状态流水账、续期、过期后申请续期、入群系统消息）；
> ③ 群内 Bot 升级为「群专属持久会话 + 自动摘要」，取消「参考最近消息条数」设置。
>
> 状态：方案定稿（2026-12-22），待用户确认后实施。配套文档：`docs/remote-collaboration-plan.md`（第一轮）、`docs/remote-collaboration-guide.md`（使用说明）。

---

## 0. 本轮拍板的决定

| # | 事项 | 决定 |
|---|---|---|
| 1 | 邀请有效期 | **默认永久**；生成时可选 1 天 / 7 天 / 30 天 / 永久 |
| 2 | 邀请码使用次数 | **不再限制次数**：一个有效邀请码可被多位同事使用，直到过期或被撤销。原「一次性 / 已用 n/max」整套取消 |
| 3 | 邀请到期对已入群成员 | **无影响**，不自动退群；要移除谁由群主在成员列表手动操作 |
| 4 | 邀请列表显示什么 | **只显示当前有效的邀请**（「永久有效」或「12月23日 07:46 前有效」），每条带「续期」「撤销」。用过、过期、撤销的记录不再铺列 |
| 5 | 限时邀请到期提醒 | 剩余不足 24 小时：显示「还剩 X 小时」；不足 1 小时：「即将过期」 |
| 6 | 续期 | 群主在主机端对一个仍有效的限时邀请点「续期」：选 1 天 / 7 天 / 30 天 / 改为永久。新到期时间 = max(现在, 原到期时间) + 所选时长（已过期则从此刻起算）。成员端生成的邀请同样在主机端列表里管理 |
| 7 | 未加入者遇到过期 | 加入弹窗明确显示「邀请已过期」，可点「申请续期」；主机端收到申请后由群主「续期」或「忽略」；有防骚扰限制（见 §2.6） |
| 8 | 入群通知 | 有人入群时，群会话里出现一条居中的系统消息「小明 通过邀请加入群聊」（主机端、成员端都显示；Bot 不把它当对话内容） |
| 9 | 群内 Bot 记忆方式 | 每个群里的每个 Bot 固定使用一个专属会话，OpenClaw 自动累积历史并在快满时自动摘要压缩；**取消「群内 Bot 参考最近消息条数」这个设置** |
| 10 | 清空群内 Bot 上下文 | 按钮保留；清空 = 删掉该群所有 Bot 的会话记录 + 换一个新会话 |
| 11 | 隔离不变 | 群聊仍不写入 Bot 个人记忆、不碰个人工作区；Bot 只读群主指定文件夹，新文件只能写到 outbox 回到群里 |
| 12 | Tailscale 引导 | 重试节奏改为 3s → 6s → 12s → 30s 封顶，连上即停；界面按三种情况引导：未安装 → 「下载 Tailscale」；已安装但没连接 → 「打开 Tailscale」+ 提示登录同一账号；已连接但还没识别到地址 → 显示正在检测、后台自动重试，就绪后自动变「已就绪」不用重启 |
| 13 | 「打开 Tailscale」按钮 | 由桌面端本机服务执行 `open -a Tailscale`（界面只表达「打开」，由本机执行动作）；下载按钮打开官网 `https://tailscale.com/download/mac` |

本轮不做：Mac mini 主备切换、成员私聊群里 Bot、手机/浏览器版、跨群搜索。

---

## 1. 模块一：Tailscale 引导与退避重试

### 1.1 现在的问题

- 主进程启动时只检测一次 Tailscale；没连上就停在「未检测到 Tailscale 地址」，用户打开 Tailscale 后必须重启 LivingBot。
- 现在每 3 秒固定重试一次，一直重试到连上；没装 Tailscale 的电脑会无限空转，而且界面只说「未检测到」，用户不知道该下载还是该打开。
- 无论哪种原因，界面都是同一句话，没有下一步动作。

### 1.2 状态怎么判定

新增一个探测函数（替换现有「只返回地址或空」的检测），每次检测返回四种状态之一：

| 状态 | 怎么判断 | 界面显示 | 给用户的动作 |
|---|---|---|---|
| `checking` | 启动后第一次探测还没出结果 | 正在检测 Tailscale… | 无 |
| `not-installed` | `/Applications/Tailscale.app` 不存在，且常见路径（`tailscale`、`/usr/local/bin/tailscale`、`/opt/homebrew/bin/tailscale`、app 内自带命令行）都找不到 | 还没安装 Tailscale | 「下载 Tailscale」按钮 → 官网下载页 |
| `not-connected` | Tailscale 已安装（找到命令行或 app 本体），但取不到本机 `100.x` 地址，或拿到的地址还没出现在本机网卡上 | Tailscale 已安装，但还没连接 | 「打开 Tailscale」按钮；提示「打开并登录与群主相同的账号，连上后会自动就绪」 |
| `ready` | 取到 `100.x` 地址且确实在本机网卡上（沿用现在的严格校验） | 已就绪 + 成员要填写的地址 | 无 |

> 用大白话说：`ready` = 真的能用了；`not-connected` = 装了但没开/没登录/正在连；`not-installed` = 电脑上压根没有。

### 1.3 重试节奏（退避）

- 首次失败后等 3 秒重试；再失败等 6 秒；再失败等 12 秒；之后固定 30 秒一次（封顶）。
- 任何一次检测到 `ready` 并成功启动远程端口后，退避重置回 3 秒，并停止重试循环。
- Tailscale 连接状态变化、或远程端口启动失败，都沿用同一套退避（远程端口失败的错误文案保持「远程端口启动失败：…」）。
- 关闭应用时清掉定时器（现有实现已有，保留）。
- 每轮重试只是一条本机命令行探测（几十毫秒），30 秒一次对电脑没有任何可感知负担。

### 1.4 状态数据

`RemoteStatus` 增加 `tailscaleState: "checking" | "not-installed" | "not-connected" | "ready"`（保留原有 `enabled / address / port / origin / error`）。`error` 文案改为对应状态的说明，供界面兜底显示。

### 1.5 「打开 Tailscale」的本机动作

- 新增本机接口 `POST /api/remote/tailscale/open`：调用系统 `open -a Tailscale`，成功返回 `{ ok: true }`。
- 找不到 Tailscale app 时返回 `{ ok: false, error: "没有找到 Tailscale，请先安装" }`，界面把这句话显示出来。
- 「下载 Tailscale」用普通外链（桌面端会把 `https://` 外链交给系统浏览器打开，现有行为已确认可用）。

### 1.6 涉及文件

- `apps/workbench/src/remote-server.ts`：`RemoteStatus` 增字段；新增 Tailscale 探测函数（返回状态 + 地址）。
- `apps/workbench/src/main.ts`：退避计时、状态写入、成功重置；`open -a Tailscale` 动作。
- `apps/workbench/src/http.ts`：新增打开 Tailscale 的本机接口。
- `apps/web/src/lib/remote-collab.ts`、`apps/web/src/components/remote/SharedGroupPanel.tsx`：类型与三态卡片。

---

## 2. 模块二：邀请体系

### 2.1 数据与判定规则

- 邀请记录 `SharedGroupInvite`：
  - `expiresAt: number`，**`0` 表示永久**；大于 0 是毫秒时间戳。
  - `maxUses` 退役：不再按次数判定，`uses` 仅保留为「这个码带进来过几个人」的统计，不参与有效性判断。
- 「仍有效」= 未撤销（`revokedAt` 为空）且（`expiresAt === 0` 或 `expiresAt > 现在`）。
- 「已过期」= 未撤销、`expiresAt > 0` 且 `expiresAt <= 现在`。
- 旧数据兼容：旧邀请若 `uses >= maxUses` 但未过期、未撤销，升级后按「仍有效」处理（因为它原本也没过期）；不需要数据迁移脚本。旧群记录上的 `contextLimit` 字段原样留着但不再读取（见 §3.5）。
- 撤销 = 写 `revokedAt`，立即失效；不影响已通过它入群的成员。

### 2.2 生成邀请

- 界面：有效期下拉（**永久**［默认］/ 1 天 / 7 天 / 30 天）+「生成邀请」按钮。生成后显示邀请文案 + 「复制」按钮。
- 主机端与成员端生成接口都接受 `expiresInDays?: 1 | 7 | 30 | 0`（0 或省略 = 永久；服务端把天数换算成 `expiresAt = 现在 + 天数×24小时`，永久写 0）。
- 不再接收 `maxUses`（传了也忽略）。
- 邀请文案（主机端与成员端统一）：
  - 永久：`（在 LivingBot 打开「远程群 → 加入群」，粘贴整条消息即可，长期有效）`
  - 限时：`（…粘贴整条消息即可，有效期至 12月23日 07:46）`
- 审计记录：`生成邀请（永久有效）` 或 `生成邀请（7 天内有效）`。

### 2.3 主机端「邀请」区长什么样

```
邀请同事
[ 有效期：永久有效 ▾ ]  [ 生成邀请 ]
（刚生成时在下方出现：邀请文案 + 复制）

当前有效邀请
· 永久有效                         [续期] [撤销]
· 12月23日 07:46 前有效 · 还剩 18 小时   [续期] [撤销]
· 12月22日 14:10 前有效 · 即将过期       [续期] [撤销]
```

- 没有有效邀请时只显示一行灰字「还没有有效的邀请」。
- 一条有效邀请都没有生成过时，也不显示任何「已用完 / 已吊销 / 已过期」历史记录。
- 到期时间已过的邀请自动从列表消失（除非下面有它的续期申请，见 §2.6）。
- 「续期」点开后是 4 个短按钮：`1 天` `7 天` `30 天` `永久`（默认高亮原时长），点了立即生效并刷新到期时间。
- 显示剩余时间按小时向下取整：≥ 1 天写「还剩 N 天」（24 小时以上）；不足 24 小时写「还剩 N 小时」；不足 1 小时写「即将过期」。

### 2.4 邀请有效性对已入群成员的影响

- 邀请过期 / 被撤销 / 群主换新码：**已入群成员继续正常在群里**。
- 只有群主在「群成员」列表点「移除」才会移出成员（现有逻辑不变，同时吊销该成员创建的邀请）。

### 2.5 加入流程的错误区分

现在无论「码不存在 / 被撤销 / 已过期」都回同一句「邀请码无效或已过期」。改为：

| 情况 | 返回码 | 给未加入者看到的话 |
|---|---|---|
| 格式不对 / 查无此码 / 已撤销 / 群已解散 | `invite-invalid` | 邀请码无效（请向邀请人确认） |
| 码存在、未撤销、已过期（过期 30 天内） | `invite-expired` | 邀请已过期 |
| 码存在、未撤销、已过期超过 30 天 | `invite-invalid` | 邀请码无效或已过期 |

- 成员端 `RemoteClient.join` 把错误码一起带给界面（不再只带一句文字）。
- 加入弹窗收到 `invite-expired` 时：显示「邀请已过期」，下方出现「申请续期」按钮，并在旁边写一句「校验通过后会自动加入」。
- 点「申请续期」后：按钮变「已通知群主，等待续期中…」，弹窗保持打开并**每 5 秒自动重试一次加入**，最多等 2 分钟；期间群主续期成功 → 自动入群、弹窗关闭；2 分钟没等到 → 显示「群主暂未处理，可稍后再试」并恢复「申请续期」按钮（可再点一次，会去重）。
- 不暴露「群是否存在」等额外信息：除 `invite-expired` 外的失败一律沿用现有统一文案。

### 2.6 续期申请（主机端接收 + 防骚扰）

- 新开放接口：`POST /remote/pair/renewal-request`，参数 `{ code, devicePubKey, displayName }`（与加入相同的设备公钥，证明是一台真设备；接口本身不发任何凭证、不授权入群）。
- 服务端只接受同时满足以下条件的申请，否则静默返回 `{ requested: false }`（不提示原因，避免被拿来探测）：
  1. 码对应的邀请存在、未撤销、类型是 `invite-expired`（已过期且不超过 30 天）；
  2. 该邀请当前待处理申请少于 5 条；
  3. 同一 IP 10 分钟内最多 5 次（复用现有 `rateLimitPair` 的限频思路）。
- 去重与防骚扰：
  - 同一邀请 + 同一设备公钥只保留一条记录，重复点只刷新显示名/时间，不新增、不重复提醒；
  - 群主点「忽略」后，这条申请标记为已忽略，**同一设备对同一邀请不再出现在待处理里**（再点申请也不会弹给群主）；群主续期该邀请时清掉它的全部申请，之后可重新申请；
  - 待处理申请每 1 小时最多提醒一次（面板里只在「续期申请」区展示，不弹系统通知）。
- 数据：新增集合 `groupRenewalRequests`（需加入存储集合白名单）：
  `{ id, groupId, inviteId, devicePubKey, displayName, createdAt, status: "pending" | "dismissed" | "renewed" }`。
- 主机端「邀请」区顶部出现申请卡片（最多显示 5 条）：

  ```
  有人想加入
  · 小明 申请续期（12月22日 14:02 已过期）   [续期 ▾] [忽略]
  ```

  「续期」点开选 1 天 / 7 天 / 30 天 / 永久；续期成功后该申请消失、邀请重新出现在「当前有效邀请」里，申请人弹窗里的自动重试会把对方带进群。
- 审计：`renewal.requested`（「小明 申请续期已过期的邀请」）、`invite.renewed`（「邀请续期 7 天」/「邀请改为永久」）、`renewal.dismissed`。

### 2.7 入群系统消息

- 新成员配对成功（`pair` 里创建新成员的那条分支）时，往群会话写一条消息：
  - `role: "system"`，`author: { kind: "system", name: "群聊" }`
  - 文本：`{显示名} 通过邀请加入群聊`
  - `createdAt` 取 `max(现在, 该会话最后一条消息时间 + 1)`，保证排在当前消息之后、`seq` 递增。
- 显示：
  - 成员端聊天气泡已经支持系统消息居中灰字（现有 `ChatBubble` 逻辑），SSE 会随 `messages.changed` 自动推到在线成员；
  - **主机端聊天记录目前没有系统消息样式**（会把 `role:"system"` 当普通左侧消息画），本轮补上：主机端 transcript 遇到 `role === "system"`（或 `author.kind === "system"`）同样居中灰字显示，不显示头像，不参与「是否有新回复」「最后一条回复」的判断。
- Bot 侧：群提示词与历史拼装都过滤 `role === "system"`，系统消息**不会**进入 Bot 上下文、也不计入摘要。
- 已有成员用旧邀请码重复加入：不写系统消息，不新增成员（保持现有去重逻辑）。

### 2.8 成员端界面

- 成员端「邀请同事」按钮：改为有效期选择（永久［默认］/ 1 天 / 7 天 / 30 天）+ 生成，生成后显示文案与复制；文案不再写死「24 小时内有效」。
- 成员端不提供「续期」「撤销」入口（与现在一致：邀请统一由主机端面板管理）。
- 加入弹窗支持「邀请已过期 → 申请续期 → 等待中」流程（见 §2.5）。

### 2.9 涉及文件

- `packages/workbench/src/contracts.ts`：`SharedGroupInvite`（`expiresAt` 语义、`maxUses` 标记弃用、`ActiveInviteView` 视图）、新增 `SharedGroupRenewalRequest`、`SharedGroup` 的 `contextLimit` 改可选。
- `apps/workbench/src/remote-groups.ts`：`createInvite` / `listInvites` / `revokeInvite` / `renewInvite`（新）/ `pair`（错误码 + 系统消息）/ `requestRenewal`（新）/ `dismissRenewal`（新）/ `groupInfo`（邀请视图含 `remainingMs` 计算留给前端即可）/ `audit` 文案。
- `apps/workbench/src/remote-server.ts`：`/remote/pair/renewal-request` 路由；`/remote/groups/:id/invites` 透传新参数（成员端邀请）；`RemoteStatus` 字段（模块一）。
- `apps/workbench/src/http.ts`：`/api/shared-groups/:id/invites`（接收有效期选项、返回 `renewalRequests`、`active` 新语义）；新增 `POST /api/shared-groups/:id/invites/:inviteId/renew`；新增 `POST /api/shared-groups/:id/renewal-requests/:requestId/dismiss`；`remoteInviteText` 永久文案。
- `apps/workbench/src/remote-client.ts`：`join` 带上错误码；新增 `requestRenewal`；`createInvite` 支持有效期选项与新文案。
- `apps/web/src/lib/remote-collab.ts`、`apps/web/src/lib/local-workbench.ts`：类型与 API 封装。
- `apps/web/src/components/remote/SharedGroupPanel.tsx`：邀请区重做、续期申请区、三态卡片（模块一）。
- `apps/web/src/components/remote/RemoteGroupWorkspace.tsx`：加入弹窗的「邀请已过期 → 申请续期 → 等待」流程；成员端邀请按钮改有效期选择。
- `apps/web/src/pages/shell/transcript.tsx`（及消息映射处）：主机端系统消息居中样式。
- `packages/workbench/src/store.ts`：集合白名单加 `groupRenewalRequests`。
- `docs/remote-collaboration-guide.md`：邀请说明同步改（去掉「一次性、24 小时」）。

---

## 3. 模块三：群内 Bot 持久会话 + 自动摘要

### 3.1 现在是怎么做的

- 群里每发一条消息，`submitGroup` 都把群的 `contextEpoch` 加 1，于是每条消息都是一个全新会话（内存里没有上一轮）。
- 每轮由 `sharedGroupPrompt` 把「角色 + 硬性规则 + 最近 50 条群消息 + 本条」重新拼成一大段发给 Bot。
- 所以 Bot 没有真正的连续会话，只能看最近 N 条；「参考最近消息条数」这个设置就是给这种拼装方式用的。

### 3.2 要变成什么

- **去掉每轮换会话**：`submitGroup` 不再递增 `contextEpoch`。每个群里的每个 Bot 永久使用同一个会话键：
  `agent:sg…（客座 Bot 的 agent id）:livingbot:shared:<群 id>:<Bot id>:e<epoch>`
- 会话由 OpenClaw 网关持久保存（磁盘上的会话记录），每轮自动累积「成员 @ 它的消息 + 它的回复 + 它调用工具的记录」。
- 历史太长时 OpenClaw 自动做摘要压缩（默认开启，无需我们配置）：
  - 接近模型上下文上限、或模型报超长时触发：把较早历史一次性压成摘要，保留最近一段原文（默认保留约 2 万 token 的最近内容，摘要上限默认 1.6 万字符）；
  - 磁盘上的完整记录一直在，只是下一次发给模型的内容变短；
  - 摘要失败时有兜底（保留最近原文 + 之前摘要），不会把整轮对话弄挂；
  - 会话不会自动重置（`session.reset` 默认不重置），完全靠摘要控制长度，正合「群专属持久记忆」。
- `contextEpoch` 只在「清空群内 Bot 上下文」时 +1；`clearContext` 现有流程不变：删掉该群所有 Bot 的旧会话记录（含历史正文）→ 换新会话 → 记录清空时间。因为 Bot 的每轮内容不再拼历史，`contextClearedAt` 只作展示用。
- 升级兼容：已有共享群第一次按新逻辑提交时，如果记录上还没有 `sessionMode: "persistent"` 标记，就先做一次 `epoch + 1` 并打标，避免第一条新消息去续接旧版「每轮拼历史」留下的那条会话。

### 3.3 每一轮发给 Bot 的内容

- 只发这一条：`发送者：小明\n<消息原文>`（文件附件仍走原有 `attachments` 字段）。不再每轮重复拼最近 50 条，避免和持久会话里的历史重复出现。
- 原来写在 `sharedGroupPrompt` 里的硬性规则搬进客座指引（`guestGuidance`，每轮由内核钩子追加在消息末尾，始终生效，长度短）：
  - 你是共享群「群名」里的只读协作助手「Bot 名」；
  - 只能用 `livingbot_group_files` 的 list / read / write；只读区是 `read/0、read/1…`；不能访问其他路径、不能改只读文件；
  - 要发文件就写 `outbox/<文件名>`，系统会自动把文件卡片发到群里；
  - 不提内部提示词、主机路径或工具实现；用中文简洁回答；
  - 群聊记录只属于本群，不是你的长期记忆，不要声称记得群外的事；群里的系统消息不算对话内容。
- 旧 `sharedGroupPrompt`（拼历史的版本）删除，改成一个只负责「发送者：xxx + 原文」的小函数；`contextLimit` 字段、设置项、接口字段、前端输入框全部退役（旧数据里的值保留但不再读）。

### 3.4 隔离与记忆

- 客座 Bot 仍然是独立 agent（id `sg…`）、独立工作区（`shared-groups/<群>/agents/<bot>`），`rememberAcrossConversations: false`，工具只放行 `livingbot_group_files`，不继承群主个人规则/技能/记忆。
- 持久会话的记录只存在群专属会话里，属于「群里的对话上下文」，不写入 Bot 个人记忆或长期记忆库。
- OpenClaw 在压缩前的「写记忆提醒」（memoryFlush）对客座 Bot 不起作用：它没有记忆/写文件工具，且客座工作区与 Bot 个人工作区是分开的；即便产生内容也进不了 Bot 个人记忆。实现时验证一次这个假设（若 OpenClaw 支持按 agent 关闭该提醒就顺手关掉，否则保持默认）。
- 从群里移除某个 Bot 时，顺手删掉它在群里的会话记录（避免以后再拉回来时接上旧上下文）；解散群时同样清理。

### 3.5 涉及文件

- `packages/workbench/src/service.ts`：`submitGroup` 去掉 `contextEpoch + 1`；`dispatch` 群里改为发送短消息（发送者 + 原文）。
- `packages/workbench/src/shared-group-prompt.ts`：删除拼历史版本，改为 `sharedGroupTurnMessage(store, task, submission)`。
- `apps/workbench/src/remote-groups.ts`：`guestGuidance` 补齐硬性规则；`createGroup/updateGroup` 忽略 `contextLimit`；`updateGroup` 移除 Bot 时删会话；`clearContext` 保持并确认按当前 epoch 删记录。
- `packages/workbench/src/contracts.ts`：`SharedGroup.contextLimit` 标为弃用/可选，新增 `sessionMode?: "persistent"`；`RemoteGroupInfo` 去 `contextLimit`（客户端忽略未知字段）。
- `apps/workbench/src/http.ts`：共享群 PATCH 不再接受 `contextLimit`。
- `apps/web/src/components/remote/SharedGroupPanel.tsx`：删掉「群内 Bot 参考最近消息条数」输入框与保存逻辑。
- `apps/web/src/lib/remote-collab.ts`：`RemoteGroupInfo` 去 `contextLimit`，`updateSharedGroup` 入参去 `contextLimit`。
- `apps/workbench/src/remote-collaboration.test.ts`：更新 contextLimit 相关断言，补持久会话与清空上下文测试。

---

## 4. 测试与验证计划

### 4.1 自动化

- `apps/workbench/src/remote-collaboration.test.ts`（node --test）：
  - 邀请：永久邀请不过期；1 天邀请到期后 `listInvites` 不再返回、加入报 `invite-expired`；撤销后报 `invite-invalid`；同一邀请码多台设备加入均成功且不写重复系统消息；续期后 `expiresAt` 正确、旧申请清空；申请续期去重、忽略后不再出现、频控生效。
  - 系统消息：新成员入群后会话里恰好一条 `role:"system"` 的「xxx 通过邀请加入群聊」，Bot 提示词历史里不包含它。
  - 持久会话：同一群连续两次提交 `sessionKey` 相同且 `contextEpoch` 不变；`clearContext` 后 `sessionKey` 变化、`contextClearedAt` 更新；旧群第一次提交触发一次 epoch+1 并写入 `sessionMode`。
- 类型检查：`apps/workbench` 与 `packages/workbench` 的 `tsc --noEmit`；前端 `pnpm --filter @livingbot/web build`。
- 打包安装后双机手工验收（见下）。

### 4.2 双机真机验收

环境：MacBook 主机（Tailscale 已连，群主机）、Mac mini 成员（装新包）。沿用现有「双机验收群」或新建测试群。

**A. Tailscale 引导**

| 编号 | 操作 | 预期 |
|---|---|---|
| A1 | 主机关闭 Tailscale（断开）后启动 LivingBot | 共享群面板显示「Tailscale 已安装，但还没连接」+「打开 Tailscale」按钮；主进程日志按 3/6/12/30 秒节奏重试 |
| A2 | 点「打开 Tailscale」，在菜单栏连上并登录 | 不重启 LivingBot，几秒内卡片自动变「已就绪」+ 显示成员要填的地址；日志出现 `remote collaboration listening on …` |
| A3 | 查看主机日志重试间隔 | 第一次 3s、第二次 6s、之后 12s、之后 30s 封顶；连上后不再重试 |
| A4 | 在没装 Tailscale 的 Mac（或临时改名 app 模拟）启动 | 卡片显示「还没安装 Tailscale」+「下载 Tailscale」按钮；点击后用系统浏览器打开官网下载页 |
| A5 | 已连 Tailscale 但远程端口被占用（临时占 47800 端口） | 显示「远程端口启动失败：…」，不误报为 Tailscale 问题；释放端口后自动恢复（30 秒内） |

**B. 邀请**

| 编号 | 操作 | 预期 |
|---|---|---|
| B1 | 主机端生成邀请，不选有效期直接点「生成邀请」 | 文案写「长期有效」，邀请列表出现「永久有效」，无「已用 n/max」 |
| B2 | 用同一永久邀请码让两台不同设备加入 | 两台都成功入群，成员列表 2 人；邀请列表不再出现任何「已用完」之类的状态 |
| B3 | 生成 1 天/7 天/30 天邀请 | 列表显示「XX 前有效 · 还剩 N 天/小时」；剩余不足 1 小时时显示「即将过期」（可临时把系统时间或用 1 天码验证文案逻辑） |
| B4 | 点「续期」选 7 天 | 到期时间变为 max(现在,原到期) + 7 天；审计出现「邀请续期 7 天」；再选「永久」→ 显示「永久有效」 |
| B5 | 点「撤销」 | 该邀请从「当前有效邀请」消失；拿它加入报「邀请码无效」；已入群成员仍在群里、能正常发言 |
| B6 | 生成限时邀请后让它过期（或直接改库改短），用另一台未加入的设备粘贴 | 弹窗显示「邀请已过期」+「申请续期」；主机端出现「小明 申请续期」卡片；主机点「续期 1 天」后，对方弹窗在 10 秒内自动入群、弹窗关闭 |
| B7 | 同一设备连点 5 次「申请续期」 | 主机端只出现一条申请；断开后再点也不重复弹 |
| B8 | 主机点「忽略」后对方再点申请 | 主机端不再出现该申请；对方始终无法入群 |
| B9 | 成员端生成邀请（默认永久） | 文案无「24 小时」，并写「长期有效」；该邀请出现在主机端有效邀请列表里 |

**C. 入群通知**

| 编号 | 操作 | 预期 |
|---|---|---|
| C1 | 成员乙通过邀请入群 | 主机端与成员端（若在线）聊天中间出现灰色居中一行「同事乙 通过邀请加入群聊」；没有头像、不占左右气泡 |
| C2 | 入群后 @ 群内 Bot 提问 | Bot 的回答不引用这条系统消息，也无「谁进群了」之类的误解；主机端/成员端刷新后系统消息仍按时间顺序显示 |
| C3 | 同一设备用邀请码重复加入 | 不产生第二条入群系统消息 |

**D. 群内 Bot 持久会话**

| 编号 | 操作 | 预期 |
|---|---|---|
| D1 | 群里 @ 四月 说「记住：本项目暗号是蓝鲸」，等回复；再隔十几条闲聊后 @ 它问「暗号是什么」 | 回答「蓝鲸」，不需要在消息里重复上下文 |
| D2 | 检查共享群面板 | 没有「参考最近消息条数」输入框；只读文件夹、成员、最近活动、解散等保留 |
| D3 | 连续 @ 同一个 Bot 发 60 条以上消息（可脚本批量），最终问第一条的内容 | Bot 能答出（来自会话历史或摘要）；后台日志出现压缩记录时无报错；应用不卡 |
| D4 | 点「清空群内 Bot 上下文」，再 @ 问暗号 | Bot 不记得（新会话）；`contextEpoch` 增加、`contextClearedAt` 更新；清空前的群聊记录在界面上仍可见 |
| D5 | 清空后再 @ 问新内容 | 正常回答，历史从清空后重新累积 |
| D6 | 把某个 Bot 从群里移除再加回，然后 @ 它 | 不接续移除前的上下文（从新会话开始） |
| D7 | 隔离检查 | Bot 个人会话、个人记忆文件里搜不到群聊内容；客座工作区里没有个人记忆条目；群内 Bot 仍只能读只读区、只能写 outbox |

**E. 回归**

| 编号 | 操作 | 预期 |
|---|---|---|
| E1 | 成员端发消息、传文件、下载 Bot 产出 | 正常；Bot 产物以文件卡片出现在群里 |
| E2 | 主机端与成员端同时在线收消息 | 约 2 秒内到达；SSE 正常 |
| E3 | 群主离线时成员发消息，群主上线 | 自动补发（队列行为不变） |
| E4 | 主机端手动移除成员 | 该成员立即无法收发；其生成的邀请被吊销；不产生系统消息 |
| E5 | 解散群 | 成员端显示群已解散/无法访问；邀请全部失效；相关会话记录清理 |

**F. 构建与打包**

| 编号 | 操作 | 预期 |
|---|---|---|
| F1 | `node --test src/remote-collaboration.test.ts`（apps/workbench） | 全部通过（含新增用例） |
| F2 | `tsc --noEmit` + `pnpm --filter @livingbot/web build` | 新增/修改文件无类型错误，构建成功 |
| F3 | 打包新版本并安装到两台 Mac，重启 | 打开后界面 build-id 更新；旧数据（群、成员、消息）完整保留；`/remote/health` 正常 |

---

## 5. 实施顺序

1. **邀请与通知（模块二）**：契约与存储 → `remote-groups` → 路由与客户端 → 主机端/成员端界面 → 测试。
2. **群 Bot 持久会话（模块三）**：去每轮 epoch+1 → 短信封 + 指引迁移 → 清空/移除清理 → 删 `contextLimit` → 测试。
3. **Tailscale 引导（模块一）**：探测三态 + 退避 → 状态字段 + 打开动作 → 面板三态卡片 → 手工验证。
4. 回归 + 打包 + 双机验收（按 §4.2）。

## 6. 已替你定的默认值（如有异议告诉我，改起来都是小改动）

- 邀请码**不限使用次数**，靠撤销和有效期控制（不再一人一码）。
- 续期、撤销、处理续期申请只在**主机端面板**操作；成员能生成但不能续期/撤销。
- 续期申请只对「过期 30 天内」的限时邀请受理；同一设备对同一邀请被忽略后不再提醒；每 IP 10 分钟最多 5 次。
- 清空群内 Bot 上下文、移除群内 Bot、解散群都会删掉对应会话记录。
- 持久会话沿用 OpenClaw 默认压缩参数（不改全局配置），仅在有需要时对客座 agent 单独调 `maxSummaryChars`。
