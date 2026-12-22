# 远程协作第三轮改造方案与验收清单

> 范围：① **同步层重做**（稳定序号 + 增量补齐 + 历史分页 + 成员本地只增不删 + 去掉 2 秒全量轮询 + 消息查询索引）；
> ② **「清空聊天记录」取代「清空群内 Bot 上下文」**（仅在界面隐藏 / 永久删除，各清各的）；
> ③ **成员端聊天体验补齐**（发送中/失败/重试、未读与 @、搜索、桌面通知、窗口化渲染、本机事件订阅替代轮询）；
> ④ 少量 P2：群状态系统消息、最后在线文案。
>
> 状态：方案定稿（2026-12-22），待用户确认后实施。
> 参考：Matrix 的同步模型（`~/Desktop/Vibe Resarch/chat-refs/` 下的 `matrix-js-sdk` 与 `synapse`）。
> 配套文档：`docs/remote-collaboration-plan.md`（第一轮）、`docs/remote-collaboration-round2-plan.md`（第二轮）、`docs/remote-collaboration-guide.md`（使用说明）。

---

## 0. 本轮拍板的决定

| # | 事项 | 决定 |
|---|---|---|
| 1 | 成员端怎么同步 | **SSE 实时推送 + 断线重连后按游标增量补齐**。取消「每 2 秒拉最近 200 条」的定时全量轮询；空闲时链路上只有 SSE 心跳 |
| 2 | 消息序号 | 每条群消息有一个**只增不减的整数 `seq`**（存在消息记录上，由群上的发号器发放）。删消息、清空记录都不回退、不复用号；Bot 流式更新同一条消息不改号。之后的对齐、分页、未读、@ 都以它为准 |
| 3 | 成员本地缓存 | **只增不删**（只做「有就更新、没有就插入」）。主机删了记录，不追回成员已经收到的副本 —— 各清各的 |
| 4 | 重连怎么补 | 成员带着「我拿到第几号」（`since=最大 seq`）重连：主机补发比它新的消息 + 再刷新最近 50 条（覆盖断线期间 Bot 回复从「半截」变成「完整」的情况） |
| 5 | 历史消息怎么给 | 首次进群只拿**最近 50 条**；往上翻一次再取 **50 条**（`before`）；没有上限，翻到第一条为止 |
| 6 | 旧版成员端 | **兼容**：主机保留 `?tail=` 参数与 `snapshot` 帧的旧语义，没升级的成员端照常收发；升级后的成员端自动走增量模式（不再发 `tail=200`） |
| 7 | 「清空群内 Bot 上下文」按钮 | **删除**（消息还在、只是 Bot 失忆，反直觉）；其「重置群内所有 Bot 会话」的作用并入下方「永久删除」 |
| 8 | 主机端「清空聊天记录」 | 两个选项，跟个人 Bot 对话一致：**仅在界面隐藏**（只收起我这台电脑上的显示，不动数据、不动 Bot、不影响成员和以后新进群的人，可恢复）；**永久删除**（真从主机删掉本群当前的全部聊天记录 + 重置群内所有 Bot 会话 + 写审计；成员已收到的副本不追回；以后新加入的成员看不到被删记录；不可恢复） |
| 9 | 有 Bot 正在回复时永久删除 | **拒绝**并提示「群里有 Bot 正在回复，等它说完再清空」；稍后再点即可 |
| 10 | 成员端「清空本机聊天记录」 | 成员只能清**自己这一侧**：本机隐藏当前看到的记录，可从「显示已隐藏的消息」找回；不动主机、不影响其他成员。不提供成员删主机数据的入口 |
| 11 | 未读与 @ | **只在本机记**（`lastReadSeq`）：侧栏未读数、「以下是新消息」分隔线、@我 标记。**不上报群主、不做已读回执** |
| 12 | 成员端界面刷新 | 群聊页与侧栏改用本机事件订阅（`/api/events`），**去掉 500ms / 3s 两个轮询定时器** |
| 13 | 成员端消息渲染 | 只渲染最近 **80 条**；上翻时本地每次追加 40 条，本地不够了再向主机取 50 条；滚动位置不跳 |
| 14 | 群状态留痕（P2） | 成员退出 / 被移出 / 群改名 / 增删 Bot 写成居中灰色系统消息（加入已有）。Bot 不读系统消息 |
| 15 | 正在输入 / 附件上传 | **本轮不做**；「最后在线 X 分钟前」用已有 `lastSeenAt` 在界面补上 |
| 16 | 个人 Bot 对话 | 不加同步层、不加已读回执/在线状态（本机直连 SQLite，本来就不需要）。只做第 ⑨ 项：消息查询走索引和范围查询 |
| 17 | 不抄 Matrix 的部分 | 端到端加密（Tailscale 已加密链路，主机上的 Bot 本来就要读明文）、多服务器/联邦、Sliding Sync 订阅协议、服务器端已读回执 |

---

## 1. 模块一：同步层重做（稳定序号 + 增量补齐 + 历史分页）

### 1.1 现在的问题

- 成员端 `RemoteClient.start()` 每 **2 秒**把每个群都拉一遍 `GET /messages?tail=200` + `GET /remote/groups/:id`，顺手再删本地快照里没有的消息。消息越多越浪费；超过 200 条的更早消息永远进不了本地；主机删记录还会连带删成员的副本——「各清各的」根本做不到。
- `seq` 是**位置索引**（`visibleForGroup` 里 `index + 1`），每次全量重算：删消息、清空记录后所有号码平移，没法拿来做游标、分页或未读。
- 主机每次拼一条消息（含 SSE 推流）都调用 `visibleMessages` 把整段会话读出来排序过滤一遍，消息多了每次 O(n)。
- 群信息也已经由 SSE 的 `group` 事件实时推送，定时再拉 `GET /remote/groups/:id` 是重复的。

### 1.2 要变成什么

大白话先讲三句：

1. **每条消息有一个固定座号（`seq`）**，像取号机一样只增不减。成员记住「我拿到第几号了」，重连时报个号，主机只补它后面的。
2. **成员本地是自己的笔记本，只写不擦**。主机那边删了记录，不会追过来擦你的笔记本。
3. **SSE 负责「现在正在发生的事」，游标补齐负责「你没在线时发生的事」**。

对照表：

| 场景 | 现在 | 变成 |
|---|---|---|
| 新成员第一次进群 | 拉最近 200 条（每 2 秒一次） | 只拉最近 50 条；往上翻再每次拉 50 条 |
| 在线收消息 | SSE 推 `message` + 每 2 秒全量拉一遍 | 只靠 SSE 推 |
| 断线重连 | 下一次 2 秒轮询全量拉 200 条、按快照删缺的 | 带上 `since=最大 seq`，主机补发其后新消息 + 刷新最近 50 条；**只增不删** |
| 主机永久删除记录 | 成员旧消息也被删（镜像） | 成员已收到的不动；新成员只看到删除后的 |
| 历史超过 200 条 | 看不到 | 上翻按页取，一直能翻到第一条 |
| 空闲时的请求 | 每 2 秒 2 个请求 | 只有 SSE 心跳，无额外请求 |

### 1.3 数据规则：稳定序号

- **`SharedGroup.messageSeq?: number`**（群上的发号器，只增）：
  - 新消息（群主发言、成员发言、Bot 回复、群文件卡片、系统消息）第一次变得可见时，取 `messageSeq + 1` 写回消息、并写回群的 `messageSeq`。
  - 旧数据兼容：旧群第一次读到时，按 `(createdAt, id)` 从小到大给已有消息依次补号（1..N），`messageSeq` 记为 N；不需要手工迁移脚本。补号只在消息还没有 `seq` 时发生。
  - **永久删除消息不动发号器**；成员端游标永远只增。
  - 号码允许出现不连续（被删的消息号就空着），成员只用「大于我的游标」来取，不假设连续。
- **`Message.seq?: number`**：只给共享群会话里的消息写；Bot 流式更新（同一条消息反复写入）不改号；个人对话消息不写。
- `visibleForGroup` 返回 `{ message, seq }`，`seq` 取消息上的 `seq`，不再用数组下标。
- `serializeMessage` 仍按原规则产出 `RemoteMessageView`（`seq` 字段的含义从「位置」变成「稳定序号」；字段名不变）。

### 1.4 主机 `/remote` 接口

| 接口 | 变化 | 返回 |
|---|---|---|
| `GET /remote/groups/:id/events?since=<seq>` | SSE 地址带 `since`。**不带 `since`**（首次或旧版成员端）：行为照旧，推 `hello` + `snapshot`（最近 100 条）；**带 `since`**：推 `hello` 后再推一帧 `sync`，不再推 `snapshot` | `sync` 帧 = `{ messages, cursor, hasMore }`。`messages` = `seq > since` 的可见消息，按 `seq` 升序，最多 200 条（不掺旧消息刷新，避免翻页缺口）；`cursor` = 本帧最大 `seq`（没有新消息时等于 `since`）；超过 200 条时 `hasMore=true`，由成员端继续用 `after` 翻页 |
| `GET /remote/groups/:id/messages?tail=<n>` | 首次/刷新入口（同时保留旧成员端兼容），`cursor` 改为最大 `seq` | `{ messages: 最近 n 条（升序）, cursor: 最大 seq, hasOlder }`，前两个字段结构与原样一致 |
| `GET /remote/groups/:id/messages?after=<seq>&limit=200` | 增量：取 `seq > after` 升序、最多 `limit` 条 | `{ messages, cursor: 本页最大 seq 或 after, hasMore: 还有更新的 }` |
| `GET /remote/groups/:id/messages?before=<seq>&limit=50` | 历史：取 `seq < before` 的**最近** `limit` 条，按升序返回 | `{ messages, hasMore: 还有更早的 }` |
| `GET /remote/groups/:id` | 不变，`cursor` 改为最大 `seq` | `{ group, cursor }` |
| `POST /remote/groups/:id/messages` | 不变；返回的 `message` 带稳定 `seq` | `{ message, notice? }` |

- SSE 心跳保持 15 秒 `: ping`；`guard` 保持 5 秒检查成员/群状态。
- 成员的连接地址带 `since` 时，主机在签名校验里按「带 query 的路径」验签（现有 `authenticate` 已把 `pathWithQuery` 纳入签名，不需改验签逻辑）。
- 断线判定：成员端 **45 秒**没收到任何帧（含 `: ping`）就主动断开重连并补齐。

### 1.5 成员端 `RemoteClient` 怎么做

- **首次进群**（本机记录还没有 `cursor`）：先 `GET messages?tail=50` 取最近 50 条，`cursor` 记为最大 `seq`、`hasOlder` 记为返回的 `hasOlder`，然后再开 SSE `?since=<cursor>`。之后哪怕是空群（`cursor=0`）也不再重拉全量。
- **重连补齐**（已有 `cursor`）：直接开 SSE `?since=<cursor>`，处理 `hello` 后的 `sync` 帧；`hasMore` 为真就继续 `GET messages?after=<cursor>&limit=200` 直到取完；最后再取一次 `tail=50` 合并（只刷新已收到消息的最新内容，比如 Bot 回复从半截变完整；不改变游标）。
- **不再有 2 秒定时器**。`start()` 只做两件事：对每个活跃群开 SSE；启动时跑一次补齐（`catchUp`）+ flushOutbox。
- 连接失败/断开后的重连退避：1s → 2s → 5s → 10s → 30s 封顶；每次重连成功都会带上 `since=<本机最大 seq>`。
- **`mergeMessages(record, incoming)`（取代 `applySnapshot`）**：只 upsert，不删本地任何消息；`hostMessageId` 相同且内容没变（`updatedAt`/`final`/blocks 等比对）就不写库，避免界面抖动；`seq` 取较大值（防止乱序帧把号写小）。处理完把 `record.cursor` 更新为 `max(cursor, 所有本地最大 seq)`、`lastSyncedAt`、`online`。
- `handleStreamBlock`：
  - `hello`：更新群信息 + `online`；
  - `sync`：`mergeMessages`，若 `hasMore` 继续 `GET messages?after=<cursor>&limit=200` 直到 `hasMore=false`；
  - `message`：`mergeMessages([单条])`；
  - `group`：同 `hello` 的群信息更新；
  - `closed`：同现有（被移出/解散）。
- `syncGroup(id)`：手动刷新和发送后调用 = **flushOutbox → catchUp**（`GET messages?after=<cursor>` 循环 + 刷新最近 50 条一次）。没有定时批量调用 `syncAll`；`syncAll` 保留给「刷新」按钮/启动时用。
- **历史分页**：新增 `loadOlder(groupId)`：本地最老一条 `seq` 记为 `oldest`，调主机 `GET messages?before=<oldest>&limit=50`，合并后更新 `record.hasOlder`（`hasMore`）；本地没有更老的才发请求。
- 原来 `applySnapshot` 里「incoming 里没有的就 `store.remove`」整段删掉；只有「离开群 / 被移出 / 解散」相关清理逻辑保留。
- 失败兜底沿用现有 `handleSyncError`（主机离线「群主当前离线…」、被移出、解散、401 等）。
- 升级自愈：旧版成员端存的 `cursor` 是当时消息条数，与补号后的最大 `seq` 同量级（可能略小）；升级后直接当 `since` 用，最多少发一点已见过的消息，幂等合并后游标自然校准，不会丢消息。

### 1.6 存储与查询索引

- `packages/workbench/src/store.ts` 新增表达式索引（`CREATE INDEX IF NOT EXISTS`，旧库启动时自动建）：
  - `records_conversation_seq ON records(kind, json_extract(data,'$.conversationId'), json_extract(data,'$.seq'))`（主机群消息、按序号范围查）；
  - `records_group_seq ON records(kind, json_extract(data,'$.groupId'), json_extract(data,'$.seq'))`（成员端 `remoteMessages` 按群 + 序号查）。
- 新增查询方法（名称示意）：
  - `conversationMessagesRange(conversationId, { afterSeq?, beforeSeq?, limit })`：在 SQL 里用 `json_extract(data,'$.seq')` 做范围条件 + 排序 + `LIMIT`，只取出当页记录；`RemoteGroups` 的 `messagesAfter` / `messagesBefore` / `messagesTail` / `visibleForGroup` 改走它，不再整段会话全量读进内存再切片。
  - `groupIdMessages(groupId)`（成员端）：按 `groupId` + `seq` 排序取出。
- 迁移期：没有 `seq` 的旧消息不会被范围条件命中，所以补号（§1.3）在第一次读该群时一次性完成并写回，之后所有查询都带号。
- 其他可见性规则（`removedAt`、`routine`、`interruptedReplyParts` 等）仍由现有过滤函数处理，但范围先由 SQL 收窄。

### 1.7 涉及文件

- `packages/workbench/src/contracts.ts`：`Message.seq?: number`；`SharedGroup.messageSeq?: number`；`RemoteGroupRecord.cursor?`（注释改为「已收到的最大 seq」）、新增 `hasOlder?: boolean`、`lastReadSeq?: number`。
- `packages/workbench/src/store.ts`：两个表达式索引；`conversationMessagesRange` / `groupIdMessages`（或等价方法）。
- `apps/workbench/src/remote-groups.ts`：发号与补号；`visibleForGroup` 改用 `message.seq`；`messagesAfter` / 新增 `messagesBefore` / `messagesTail` / `messageView` 改走稳定序号与范围查询。
- `apps/workbench/src/remote-server.ts`：SSE `since` 支持与 `sync` 帧；`/messages` 的 `before` 参数；`GET groups/:id` 的 `cursor`。
- `apps/workbench/src/remote-client.ts`：去掉定时轮询；`mergeMessages`（只增不删）；重连补齐；心跳看门狗；`loadOlder`；`hasOlder`/`cursor` 维护。
- `apps/workbench/src/http.ts`：新增 `POST /api/remote-groups/:id/older`（转发 `loadOlder`，返回 `{ messages, hasOlder }`）；`GET /api/remote-groups/:id` 投影带 `hasOlder`。
- `apps/workbench/src/remote-collaboration.test.ts`：更新受影响的断言，补新增用例（见 §5.1）。

---

## 2. 模块二：清空聊天记录（替代「清空群内 Bot 上下文」）

### 2.1 现在的问题

- 按钮叫「清空群内 Bot 上下文」，点完消息一条不少，只是 Bot 失忆了——用户第一反应是「这功能有必要吗？还不如清聊天记录来得实在」。
- 真正的「清空聊天记录」没有入口；个人 Bot 对话有「仅在界面隐藏 / 永久删除」两个选项，群聊却没有，体验不一致。
- 群里的「清空」还牵扯到成员端：从产品设计上，清空默认只影响自己这一侧，成员各自清各自的，主机也不该被成员的清空影响。

### 2.2 三种「清」的准确定义

| 动作 | 在哪 | 改什么 | 不改什么 |
|---|---|---|---|
| **仅在界面隐藏** | 主机端群面板 → 清空聊天记录 → 隐藏 | 只在这台电脑的界面上「收起」当前看到的记录（记一个「隐藏到第 N 条」的本机边界，和个人 Bot 对话的「仅在界面隐藏」同一套机制，存在本机前端） | 数据库、Bot 会话、群成员、成员端、以后新成员看到的历史——全都不变。顶部出现「显示已隐藏的消息」，点了全部回来；新消息照常显示在下方 |
| **永久删除** | 主机端群面板 → 清空聊天记录 → 永久删除 | 1) 从主机**真删**本群当前可见的全部聊天消息（数据库行删除，`store.remove`）；<br>2) 删除这些消息对应的群文件记录 `sharedGroupFiles`（文件卡片随之消失；磁盘 outbox 里的文件不删）；<br>3) 重置本群所有 Bot 的持久会话（= 原「清空群内 Bot 上下文」：`resetSessions`、`contextEpoch + 1`、`contextClearedAt = now`）；<br>4) 写审计 `messages.cleared` | 成员端已收到的副本**不追回**；发号器 `messageSeq` **不重置**（新消息继续用更大的号）；其他群、个人对话、Bot 个人记忆、工作区文件（只读区/outbox 文件本身）都不动 |
| **清空本机聊天记录**（成员端） | 成员端群设置 / 菜单 | 只在这台成员电脑上隐藏当前看到的记录（本机边界，可恢复）；和主机端「仅在界面隐藏」是一回事 | 主机数据、其他成员、Bot 会话都不动；成员端不提供任何删主机数据的入口 |

补充规则：

- **拒绝条件**：永久删除前检查该群会话有没有正在跑的 Bot 任务（`tasks` 里该会话 queued/running/waiting）。有则返回 409 `tasks-active`，界面提示「群里有 Bot 正在回复，等它说完再清空」。
- **对成员端的影响**：
  - 已在群里的成员：本地缓存只增不删，照旧能看到自己已收到的旧记录；接着收新消息没问题（新消息序号更大）。
  - 之后新加入的成员：首次 `tail` 只拿到删除后剩下的消息，看不到被删记录。
  - 老成员往上翻历史：`before` 只能翻到删除后剩下的，旧号在主机上已不存在。
- **对主机端自己**：永久删除后主机端聊天记录立刻为空，且没有恢复入口（真删，不是 `clearedAt` 打标记）。
- **Bot 侧**：重置会话 + 清空后，Bot 对之前群聊内容不再记得；提示词与 history 本来就不读系统消息，无需额外处理。
- **审计与提示**：`messages.cleared` —「永久删除群聊天记录（N 条），并重置群内 Bot 上下文」。隐藏/清空本机不写审计（纯本机操作）。

### 2.3 接口与数据

- `apps/workbench/src/remote-groups.ts`：
  - 新增 `clearMessages(groupId): Promise<{ removed: number }>`：查该群会话是否有活跃任务 → 有则抛 `RemoteGroupError(409, "群里有 Bot 正在回复，等它说完再清空", "tasks-active")`；否则在一个事务里删掉当前可见消息（`store.remove("messages", id)`）及对应 `sharedGroupFiles` 记录（先 `store.remove("sharedGroupFiles", id)`，不删磁盘文件），再走原 `clearContext` 的会话重置（`resetSessions` + `contextEpoch + 1` + `contextClearedAt`）并写审计。
  - `clearContext` 合并进 `clearMessages`（不再单独对外提供「只清 Bot 上下文」）；内部保留私有 `resetGroupBotSessions(group)` 给「移除 Bot / 解散群」复用。
- `apps/workbench/src/http.ts`：
  - 删除 `POST /api/shared-groups/:id/clear-context`，新增 `POST /api/shared-groups/:id/messages/clear`（返回 `{ removed }`，409 原样带回 code 与文案）。
- 主机端隐藏/恢复：不新增后端接口。`SharedGroupPanel` 里点「仅在界面隐藏」→ 取当前群最新 `seq` 作为边界，调用现有本机隐藏机制（`writeThreadHiddenThrough(userId, threadId, throughSeq)` 同款，按群会话 threadId 记录）；群聊页顶部出现「显示已隐藏的消息」→ 清除边界。成员端同理，用成员端群页的本机隐藏边界；因为成员端消息列表来自本机 store，隐藏边界记在本机（localStorage 以 `remoteGroupId` 为键），不落库。
- `apps/workbench/src/remote-client.ts`：成员端「清空本机聊天记录」纯前端隐藏即可，不涉及同步层。

### 2.4 界面

- 主机端共享群面板（`SharedGroupPanel.tsx`）：
  - 去掉「清空群内 Bot 上下文」按钮和确认框；
  - 换成「清空聊天记录…」按钮，点开弹窗（仿个人对话 `ClearConversationDialog` 的风格）：
    - 标题：`清空这个群的聊天记录？`
    - 说明一：「仅在这台电脑上隐藏：只收起你这里看到的记录，新消息照常显示；群成员、Bot、以后新进群的人都不受影响。之后可以点『显示已隐藏的消息』找回。」
    - 说明二：「永久删除：从主机删除这个群当前的全部聊天记录（不可恢复），并清空群内所有 Bot 的上下文；群成员自己电脑上已收到的记录仍保留，新加入的成员看不到这些记录。有 Bot 正在回复时需要等它说完。」
    - 按钮：`取消` / `仅在界面隐藏` / `永久删除`（危险色；出错时在弹窗内显示错误，如「群里有 Bot 正在回复，等它说完再清空」）。
- 成员端群聊页头 / 群设置菜单：「清空本机聊天记录」→ 二次确认（「只清这台电脑上看到的记录，不影响主机和其他成员；之后可以恢复显示」）→ 隐藏；顶部出现「显示已隐藏的消息」。
- 主机端群聊记录里「显示已隐藏的消息」提示条沿用个人对话那套 UI。

### 2.5 涉及文件

- `apps/workbench/src/remote-groups.ts`：`clearMessages`、`resetGroupBotSessions`（私有）、审计；`clearContext` 合并/改为私有。
- `apps/workbench/src/http.ts`：删 `clear-context` 路由，加 `messages/clear`。
- `apps/web/src/components/remote/SharedGroupPanel.tsx`：按钮与弹窗。
- `apps/web/src/lib/remote-collab.ts`、`local-workbench.ts`：`clearSharedMessages` 封装。
- `apps/web/src/components/remote/RemoteGroupWorkspace.tsx`：成员端「清空本机聊天记录」、本机隐藏边界与「显示已隐藏的消息」。
- 主机端群聊页（`transcript` / `Shell.tsx` 的隐藏边界逻辑）：确认群会话的「显示已隐藏的消息」可用（沿用现有 `writeThreadHiddenThrough` / `hiddenThrough`）。
- `apps/workbench/src/remote-collaboration.test.ts`：替换清空上下文相关断言，补永久删除/隐藏/活跃任务拒绝用例。

---

## 3. 模块三：成员端聊天体验补齐（P1）

### 3.1 发送状态：发送中 / 失败 / 重试 / 删除

- 现在：`RemoteOutboxRecord` 已有 `pending | failed | sent`，但界面只画了 `pending` 的「发送中」；`failed`（被主机 4xx 拒绝，例如过长、非成员）没有展示、也没法重试；网络断开时 `pending` 会一直停着，恢复后靠轮询重发。
- 要变成：
  - 气泡下状态行：`pending` → 「发送中」（灰/琥珀色）；`failed` → 「发送失败 · 重试 · 删除」（红色，可点）；`sent` 不显示状态；
  - 本机接口（`http.ts`）：
    - `POST /api/remote-groups/:id/outbox/:itemId/retry`：`failed` 改回 `pending` 并立刻尝试 flush；
    - `DELETE /api/remote-groups/:id/outbox/:itemId`：只允许删 `failed`（正在发的不能删）；
  - `RemoteClient.messages()` 的 outbox 映射：现在只映射 `pending`，改为 `pending | failed` 都映射（`pending: true`，并带 `outboxStatus: "pending" | "failed"` 或沿用 `pending`/`notice` 字段，前端按状态显示）。
  - 重发幂等：仍用 `clientMsgId`，主机按 `group-input:<clientMsgId>` 去重（已有）；重试不会产生重复消息。
  - 断线恢复：SSE 重连成功 / 心跳恢复时自动 `flushOutbox`；`pending` 保持「发送中」，不报错，恢复后自动发出。
- 涉及文件：`apps/workbench/src/remote-client.ts`、`apps/workbench/src/http.ts`、`packages/workbench/src/contracts.ts`（`RemoteCachedMessage` 可加 `outboxStatus?`，或复用 `pending` + 新增字段）、`apps/web/src/components/remote/RemoteGroupWorkspace.tsx`、`apps/web/src/lib/remote-collab.ts`。

### 3.2 未读与 @ 提醒（仅本机）

- 数据：`RemoteGroupRecord.lastReadSeq?: number`（本机已读到的最大 seq）。
- 未读数（本机计算）：本地缓存里 `seq > (lastReadSeq ?? 0)` 且 `author.memberId !== record.memberId`（自己发的不算；群主/其他成员/Bot 回复都算）的条数。
- 界面：
  - 侧栏群条目：有未读时显示数字角标（>99 显示 99+）；有 @我 的消息时角标用强调色/显示「@」。
  - 群聊内：第一条未读消息上方插「以下是新消息」分隔线（复用个人会话 `UnreadDivider` 样式）；@我 的消息（文本里 `@<我的显示名>` 或 `@所有人`）在未读时保留高亮标记（浅色底/「@我」小标签）。
  - 打开该群并滚动到底部、窗口在前台 → 把 `lastReadSeq` 更新到当前最大 `seq`（清除未读、分隔线消失）。
  - 标记逻辑写成纯函数（`remote-unread.ts`：`unreadCount(messages, selfMemberId, lastReadSeq)`、`mentionsMe(message, displayName)`），方便单测。
- 不上报主机（§0 #11）。

### 3.3 群内搜索

- 成员端群聊页头加搜索按钮（`⌘F`）：打开轻量查找面板（参考个人会话 `conversation-find-panel.tsx` 的结构重写精简版）：
  - 输入关键词，搜本机已缓存的该群消息文本与文件名；
  - 可按发送者筛选（成员 / Bot / 我）；
  - 点结果跳到那条消息并短暂高亮；若结果不在当前渲染窗口内，先自动加载到该条（触发 `loadOlder` 直到够到）。
  - 顶部提示「只搜索已加载到本机的记录」；更早的可先点「加载更早的消息」。
- 主机端群聊是普通会话，已有查找面板，无需改。

### 3.4 桌面通知

- 成员端窗口不在前台，或当前不在该群页面时，收到新消息（自己发的不算；@我 优先）弹系统通知（浏览器 `Notification`，参考个人对话 `use-browser-notifications.ts` 的做法，仅在桌面端权限允许时）：
  - 标题：「群名 · 发送者」，正文：消息摘要（文件卡片为「发送了文件：xxx」）；@我 的标题前加「[有人@我]」；
  - 同一群 3 秒内多条合并成一条（「小明 等 N 条新消息」）；
  - 点通知：聚焦窗口并切到该群；
  - 默认开启（本轮不做设置开关，统一走系统通知权限）。

### 3.5 消息列表窗口化渲染

- 成员端群消息列表渲染最近 80 条（`GROUP_RENDER_WINDOW = 80`）；向上滚动到顶时：
  - 本地还有更早的：一次追加 40 条；
  - 本地没有了且 `hasOlder` 为真：显示「加载更早的消息」，点击后调 `POST /api/remote-groups/:id/older` 取 50 条再追加；
  - 追加时保持滚动位置不跳（记录追加前的高度差补偿，参考个人会话 `transcript.tsx` 的窗口挂载做法）。
- 新消息到来时若用户正在往上翻看历史，不强制滚到底，只在底部显示「有新消息」条（点击回到底部）。

### 3.6 本机事件订阅替代轮询

- 现在：`RemoteGroupWorkspace` 的群页每 500ms 轮询 `GET /api/remote-groups/:id`，侧栏每 3000ms 轮询 `GET /api/remote-groups`。
- 变成：订阅本机事件流（`local-workbench.ts` 已有 `GET /api/events?after=<cursor>` 的 SSE 订阅，事件来自成员端本机 SQLite 的 `store`）：
  - 事件类型前缀 `remoteMessages.` / `remoteOutbox.` / `remoteGroups.`（`store.put` 产生 `.changed`，`store.remove` 产生 `.removed`）；
  - 当前打开的群收到属于它的消息/outbox/群记录变化 → 重新读取本机群快照（或从事件里取最新记录）更新界面；
  - 侧栏收到 `remoteGroups.changed` / `remoteMessages.changed` → 刷新群列表（未读数、最后一条消息、在线状态）；
  - 去掉两个 `setInterval`；窗口重新聚焦时补一次刷新。
- 需确认 `/api/events` 的读投影会把 `remoteMessages` / `remoteOutbox` / `remoteGroups` 的变更原样发给本机渲染进程（`eventsAfter` 只裁剪记录类事件为最新状态，不按 kind 过滤；若前端现有订阅按 kind 白名单过滤，需要把这三类加进去）。

### 3.7 小补

- 成员列表/群头显示「最后在线 X 分钟前」（在线绿点已有；用 `lastSeenAt`）。
- 群页头部或群设置里保留「同步/刷新」按钮（调用 `syncGroup`）。

### 3.8 涉及文件

- `apps/web/src/components/remote/RemoteGroupWorkspace.tsx`：未读/@、发送状态与重试/删除、搜索面板、窗口化渲染、事件订阅、本机清空与恢复、最后在线文案。
- `apps/web/src/lib/remote-collab.ts`、`apps/web/src/lib/local-workbench.ts`：新接口封装、事件订阅复用。
- `apps/web/src/lib/remote-unread.ts`（新，纯函数）+ `remote-unread.test.ts`。
- `apps/workbench/src/remote-client.ts`：`messages()` 带 failed、retry/delete outbox、`markRead`（本机字段 `lastReadSeq` 持久化在本机 store 的 `remoteGroups` 记录上，经本机 HTTP 路由更新）。
- `apps/workbench/src/http.ts`：outbox retry/delete 路由、`lastReadSeq` 标记路由（或 `POST /api/remote-groups/:id/read`）。
- 通知相关：新增小组件或放 `apps/web/src/components/remote/` 下。

---

## 4. 模块四（P2，本轮只做一部分）

- **做：群状态系统消息留痕**。除已有的「xxx 通过邀请加入群聊」外，补：
  - 成员主动退群 → 「xx 退出了群聊」；
  - 群主移除成员 → 「群主将 xx 移出群聊」（被移除者看不到；其他成员看到）；
  - 群改名 → 「群名已改为『新名字』」；
  - 添加 / 移除群内 Bot → 「群主添加了 Bot 四月」/「群主移除了 Bot 四月」。
  - 统一写入 `role: "system"`、`author: { kind: "system", name: "群聊" }` 的消息，带 `seq`，和普通消息一样同步；成员端与主机端都居中灰字显示（样式已有）。
  - Bot 不收系统消息（持久会话下每轮只发「发送者：xxx + 原文」，系统消息不会进 Bot 上下文）。
- **做：最后在线文案**（见 §3.7）。
- **不做（列入后续）**：正在输入（ephemeral 事件）、成员端附件上传/分块、群内成员已读回执。

涉及文件：`apps/workbench/src/remote-groups.ts`（退群/移除/改名/增删 Bot 的写系统消息点）、`apps/workbench/src/http.ts` 与前端渲染（沿用现有系统消息样式，无需大改）。

---

## 5. 测试与验证计划

### 5.1 自动化

`apps/workbench/src/remote-collaboration.test.ts`（node --test，现有 12 项全部保留/更新后通过），新增用例：

- **稳定序号**：连续发消息 `seq` 严格递增；Bot 流式更新同一条消息 `seq` 不变；旧数据（无 `seq`）首次读取自动按顺序补号，补号幂等；永久删除后再发新消息 `seq` 继续递增（不重用、不回退）。
- **增量补齐**：成员 `cursor` 停在某条后主机再发 3 条 → 重连携带 `since=cursor`，`sync` / `after` 只返回那 3 条（不再拉 200 条）；`hasMore` 分页正确（一次 limit 2 时连翻两次拿全）；断线期间 Bot 把已发回复更新成最终内容 → 重连时 `sync` 的「最近 50 条刷新」把最新内容带回来。
- **历史分页**：`before` 每页 50 条、能翻到第一条且最后一页 `hasMore=false`；新成员 `tail=50` 只有最近 50 条；`after`/`before` 与全量过滤结果一致（随机造 120 条消息对比）。
- **只增不删**：成员本地有 100 条，主机永久删除后成员执行 `mergeMessages`/`syncGroup` → 本地仍 100 条；再发新消息能正常补到。
- **旧版兼容**：`tail=200` 返回结构不变、能拿到消息；不带 `since` 的 SSE 仍推 `snapshot`。
- **清空聊天记录**：`clearMessages` 返回删除条数；主机 `visibleForGroup` 为空；群会话记录被删；Bot 会话 `sessionKey` 变化、`contextEpoch + 1`；审计出现 `messages.cleared`；有进行中任务时抛 `tasks-active`；删除后新消息 `seq` 大于删除前最大值、老成员 `after=旧游标` 能补齐；新成员 `tail` 拿不到被删消息；`sharedGroupFiles` 记录随消息删除。
- **发送状态**：主机 4xx 拒绝时 outbox 记录变 `failed`；`retryOutbox` 改回 `pending` 并能成功发出；同一 `clientMsgId` 重发不产生第二条消息；`DELETE outbox` 只能删 failed。
- **未读纯函数**：`unreadCount` 不把自己的消息算进去；`@我` 识别（全名匹配、@所有人）；`lastReadSeq` 之后才算未读。
- **索引/查询**：`conversationMessagesRange` 在少量/大量消息、带删除缺口、空会话下的边界结果正确。
- **构建与类型**：`apps/workbench`、`packages/workbench` 的 `tsc --noEmit`；`pnpm --filter @livingbot/web build`。

### 5.2 双机真机验收

环境：MacBook 主机（装新包）+ Mac mini 成员（装新包），沿用「双机验收群」。

**A. 同步与实时**

| 编号 | 操作 | 预期 |
|---|---|---|
| A1 | 主机发一条消息 | 成员端 1 秒内出现；侧栏最后一条同步更新；无 2 秒固定延迟感 |
| A2 | 成员发一条消息 | 主机端实时出现；成员端气泡从「发送中」转为正常 |
| A3 | 成员退出 LivingBot（或断 Tailscale），期间主机发 10 条并 @Bot 让它回复；成员恢复联网启动 | 成员端自动补齐 10 条 + Bot 回复，顺序正确、不重复、不缺 |
| A4 | 断网期间 Bot 正在流式回复，成员恢复时回复已结束 | 成员端显示的是最终完整回复（不是半截） |
| A5 | 新成员（或清空本机后重新拉历史的成员）加入一个已有 120+ 条消息的群 | 首次只看到最近 50 条；顶部可「加载更早的消息」，每次多 50 条，一直能翻到最早一条；翻页时滚动位置不跳 |
| A6 | 观察主机端请求日志 / 抓包 10 分钟空闲 | 成员端没有每 2 秒的 `messages?tail=200` 与 `GET /remote/groups/:id` 请求；只有 SSE 连接与 15 秒心跳 |
| A7 | 重启主机的 LivingBot | 成员端几秒内自动重连并补齐断线期间消息；无需手动刷新；未出现重复消息 |
| A8 | 主机升级新包、成员端暂不升级 | 旧成员端仍能正常收发消息、看到机器人回复（兼容路径） |

**B. 清空聊天记录**

| 编号 | 操作 | 预期 |
|---|---|---|
| B1 | 打开主机端共享群面板 | 没有「清空群内 Bot 上下文」按钮；有「清空聊天记录…」，点开弹窗有「仅在界面隐藏」「永久删除」两个选择 |
| B2 | 点「仅在界面隐藏」 | 主机端该群聊天记录被收起；顶部出现「显示已隐藏的消息」；点它记录全部回来；成员端记录不变；成员 @Bot 问之前说过的暗号，Bot 仍答得出（会话未重置）；新加入成员能看到全部历史 |
| B3 | 点「永久删除」 | 主机端该群记录清空且无恢复入口；@Bot 问之前暗号答不出（会话已重置）；新邀请一个成员入群，他只看到删除之后的新消息 |
| B4 | 永久删除前已在群里的成员（成员端保持在线） | 删除后成员端本地原有记录仍在、可以继续正常收发新消息；不出现报错/重连循环 |
| B5 | 永久删除后再发新消息 | 主机端与成员端都正常收到、顺序正常；未读数正确；再 @Bot 能正常回答新内容 |
| B6 | 在群里 @Bot 提问，趁它还在回复时点永久删除 | 被拒绝，弹窗内提示「群里有 Bot 正在回复，等它说完再清空」；回复结束后再点可成功 |
| B7 | 成员端点「清空本机聊天记录」 | 只有该成员界面清空，顶部「显示已隐藏的消息」可恢复；主机端和其他成员不受影响 |
| B8 | 查看主机端审计 | 出现 `永久删除群聊天记录（N 条）…`；隐藏与成员清本机没有审计记录 |

**C. 发送状态**

| 编号 | 操作 | 预期 |
|---|---|---|
| C1 | 断开成员端网络后发 2 条消息 | 两条气泡显示「发送中」；恢复网络后自动发出，不重复、顺序正确 |
| C2 | 发一条会被主机拒绝的消息（如超过 2 万字，或先被移出群） | 气泡显示「发送失败」+「重试」「删除」；点重试能再次尝试；点删除后气泡消失 |
| C3 | 连续点重试 / 网络抖动重复投递 | 主机端只出现一条（`clientMsgId` 幂等） |

**D. 未读与 @**

| 编号 | 操作 | 预期 |
|---|---|---|
| D1 | 成员不在该群页面时，其他人发 3 条消息 | 侧栏该群出现未读数字 3；点进群并滚到底后清零 |
| D2 | 群里有人 `@成员显示名` 发一条 | 未读时侧栏带 @ 标记；进群后第一条未读上方有「以下是新消息」分隔线；该消息有 @ 高亮 |
| D3 | 自己发消息、Bot 回复 | 自己发的不算未读；Bot 回复算未读；已读位置按最新 seq 推进 |

**E. 搜索**

| 编号 | 操作 | 预期 |
|---|---|---|
| E1 | 成员端搜一个关键词 | 列出匹配消息；按发送者筛选生效；点结果跳到对应消息并高亮 |
| E2 | 目标消息在本机未加载的更早历史里 | 能提示先加载更早消息；加载后再搜能命中并跳转 |

**F. 通知与窗口化渲染**

| 编号 | 操作 | 预期 |
|---|---|---|
| F1 | 成员端窗口最小化或在别的群，收到 @ 消息 | 弹出系统通知，标题带发送者、正文为摘要；点击后窗口置前并切到该群；3 秒内多条合并为一条 |
| F2 | 群聊有 200+ 条消息 | 打开只渲染最近 80 条，上滚平滑追加，不卡顿、不跳滚动位置；新消息到来时若在看历史，底部显示「有新消息」提示条 |

**G. 群状态留痕（P2）**

| 编号 | 操作 | 预期 |
|---|---|---|
| G1 | 一个成员退群 / 被群主移除 | 其余成员与主机端聊天流里出现居中灰字「xx 退出了群聊」/「群主将 xx 移出群聊」；被移除的成员这边同步停止、状态为已移出 |
| G2 | 群主改群名 / 添加或移除 Bot | 出现居中灰字系统消息；Bot 被 @ 时不会把系统消息当对话内容复述 |

**H. 回归与构建**

| 编号 | 操作 | 预期 |
|---|---|---|
| H1 | 旧功能抽查：邀请（永久/限时/续期/过期申请）、@ 才唤醒、Bot 持久会话记住暗号、文件卡片下载、离线队列补发、移除成员/解散群 | 行为与第二轮验收一致 |
| H2 | `node --test src/remote-collaboration.test.ts`、`tsc --noEmit`、`pnpm --filter @livingbot/web build` | 全部通过（含新增用例） |
| H3 | 打包新版本，两台 Mac 升级重启 | 界面 build-id 更新；原有群、成员、消息、Bot 会话、邀请记录完整保留；升级后首屏消息不丢不重；`/remote/health` 正常 |

---

## 6. 实施顺序

1. **存储与稳定序号**：`Message.seq`、`SharedGroup.messageSeq`、补号与发号、两个索引、范围查询方法 + 单测。
2. **主机 `/remote` 协议**：SSE `since`/`sync` 帧、`before` 分页、`tail` 兼容、`messageView` 用稳定号 + 单测。
3. **成员端同步层**：去掉 2 秒轮询与镜像删除、重连补齐、`loadOlder`、心跳看门狗、outbox 重试/删除接口 + 单测。
4. **清空聊天记录**：`clearMessages` + 路由 + 双选项弹窗 + 主机/成员本机隐藏与恢复 + 成员「清空本机聊天记录」+ 单测。
5. **成员端体验**：未读/@、发送状态 UI、搜索、通知、窗口化渲染、本机事件订阅替代轮询、最后在线文案；主机端隐藏恢复提示条。
6. **P2 系统消息留痕**：退群/被移除/改名/增删 Bot。
7. **回归 + 构建 + 打包 + 双机真机验收**（按 §5.2），并更新 `docs/remote-collaboration-guide.md` 与记忆日志。

## 7. 已替你定的默认值（如有异议告诉我，改起来都不大）

- 历史分页每次 50 条；首次进群也取最近 50 条；单次补齐上限 200 条，超过自动翻页。
- SSE 心跳 15 秒；成员端 45 秒无任何帧判定断线；重连退避 1 / 2 / 5 / 10 / 30 秒封顶。
- 「永久删除」是真删主机数据库行（连带删 `sharedGroupFiles` 记录），磁盘 outbox 里的文件本身保留；发号器不回退；成员副本不追回。
- 「仅在界面隐藏」和成员端「清空本机聊天记录」都只是本机隐藏边界，可随时「显示已隐藏的消息」恢复；不写审计。
- 未读/@ 只在本机记、不上报群主；桌面通知默认开启（窗口不在前台且不在该群时弹，同群 3 秒合并）。
- 成员端消息列表渲染最近 80 条，本地每次追加 40 条，向主机每次取 50 条。
- 群状态系统消息本轮只补「退群 / 被移除 / 改名 / 增删 Bot」四类；正在输入、成员端附件上传、已读回执不做。
