# 方案：照抄 Orca 的新建 Bot 入口全套

来源：`~/Desktop/Vibe Resarch/orca`（v1.4.214，MIT License，Copyright 2026 Lovecast Inc.，可合法照抄，保留版权声明即可）。
用户决定：**入口全套照抄**（新建主对话框 + 模板库 + Bot 提议建 Bot 卡片 + 分享链接建 Bot）；缺失能力栏目（运行电脑/Agent/模型/权限）**隐藏不做**；24 个模板 **全部翻译照搬**；AI 生成头像 **一起抄**。

## 一、对照表

| Orca 入口 | LivingBot 现状 | 本次处理 |
| --- | --- | --- |
| `NewBotDialog`：顶部渐变色带 + 头像按钮 + 大字名字 + Identity 文本框 + 模板部件 chips + Template 链接 + Create(⌘↩) + 未保存草稿确认 | `CreateBotDialog`：仅名字 + 头像选择 | **重写**（照抄布局与交互；隐藏运行电脑/Agent/项目栏） |
| 24 个内置模板（6 分类）+ 13 个模板技能 SKILL.md | 无 | **全部翻译进 `packages/contracts/src/bot-templates.ts` / `bot-template-skills.ts`** |
| `BotTemplatesDialog`：搜索（`/` 聚焦）、分类 chips、左列表右详情、窄屏就地详情、回车用模板开新建 | 无 | **新增** `apps/web/src/pages/shell/bot-templates-dialog.tsx` |
| 模板包落盘：skills 写 `skills/<name>/SKILL.md`、schedules 创建为默认关闭的定时任务、events/connectors 首次聊天里设置 | 无 | **后端 `POST /api/bots` 扩展**：`templateId` + `keptSkills` |
| 创建后 kickoff：Bot 主动说第一句（`Getting set up`） | `startBotIntro` 仅 `spawnKey === "onboarding:first"` 生效；前端 `onboarding.start/promptFocus` 无后端 handler | **放开 `startBotIntro` 对所有新 Bot 生效**，模板来源写进提示词 |
| 侧栏 `+` 菜单：Start from scratch / Browse templates / From a link… / Import / New group | `BotCreatePicker`：New bot / New group chat / 新建分组 | **新增「浏览模板」**；链接/导入待后续 |
| Bot 提议建 Bot：`orca bot create --offer` → 聊天内 `NativeChatBotCreateOfferCard`，一卡一次幂等 | 无 | 下一阶段（需内核 native tool + 卡片 + 幂等存储） |
| 分享链接建 Bot：`BotSidebarNewMenu` 的 From a link…，`fromShare` 创建 | 无 | 下一阶段（需分享快照/令牌 + 深链接收） |
| AI 生成头像：描述词 → 生成 → 应用到头像 | `media-generation` 仅接口无实现；`kernel-config.json` 无图像模型 | 下一阶段（需确定图像生成 API 与 Key） |

## 二、LivingBot 落点

- 模板数据：`packages/contracts/src/bot-templates.ts`（类型 + 24 个中文模板 + 分类/连接器名称 + 查找/搜索/重名避让工具），`packages/contracts/src/bot-template-skills.ts`（13 篇中文 SKILL.md），从 `packages/contracts/src/index.ts` 导出（前后端共用一份正本）。
- 前端：
  - `apps/web/src/pages/shell/create-bot-dialog.tsx` 重写（保留导出名 `CreateBotDialog` / `CreateBotDialogInput`，原有调用点不用改）。
  - `apps/web/src/pages/shell/bot-templates-dialog.tsx` 新增。
  - `apps/web/src/pages/shell/bot-template-parts.tsx` 新增（模板部件 chips：技能开关、定时任务「关闭」、事件「首次聊天」、连接器「需要 X」）。
  - `apps/web/src/pages/shell/shell-dialogs.tsx`：新增 `templatesOpen` / `createBotPreset` 状态；`CreateBotDialog` 与 `BotTemplatesDialog` 同级挂载，新建对话框叠在模板库之上。
  - `apps/web/src/lib/local-workbench.ts`：`bots.create` 透传 `templateId` / `keptSkills`。
- 后端 `apps/workbench/src/http.ts` 的 `POST /api/bots`：
  - 接受 `templateId`、`keptSkills`；校验模板存在、技能属于该模板；
  - 写技能：`botWorkspaces.write(agentId, "skills", "<skill>/SKILL.md", 正文)`；
  - 建定时任务：`routines.create({ id: "template:<botId>:<scheduleId>", name: "模板名: 说明", message: prompt, schedule: { kind: "cron", expr: rrule, tz: 本机时区 } })` 后立即 `setEnabled(false)`；失败不影响建 Bot；
  - kickoff：`startBotIntro(bot, template)` 对所有新 Bot 生效（不再要求 `spawnKey`），模板 Bot 的首轮提示加一句「来自 <模板名> 模板；技能与关闭的定时任务已装好」，由 Bot 自己在第一轮里说明。
- 契约：`CreateBotInput` 增加 `templateId?: string`、`keptSkills?: string[]`。

## 三、下一阶段（未在本轮落地）

1. **Bot 提议建 Bot**：内核 native tool 让 Bot 输出结构化提议（name/purpose/watches/does/reports/templateId），LivingBot 落一条 `bot-offers` 记录并按「一卡一次」幂等渲染成聊天卡片；卡片上的「创建 / 修改」按钮复用 `CreateBotDialog`（预填 proposal）。
2. **分享链接建 Bot**：生成包含 `{name, purpose, templateId, skills}` 的 `livingbot://new-bot?payload=…`（或 `https://` 落地页），接收端打开 `CreateBotDialog` 预填并显示来源提示（Orca 把这条路径当安全面处理：只展示快照、不自动执行）。
3. **AI 生成头像**：`media-generation` 接口补一个 provider（复用现有模型服务商的图像模型），新增 `POST /api/bots/avatar/generate`，前端在头像浮层加「描述词 + 生成」。
