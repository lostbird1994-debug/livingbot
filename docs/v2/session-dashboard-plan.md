# Session Dashboard 接入方案（LivingBot × OpenClaw）

状态：已实现（2026-12-30 部署到本机 LivingBot，真机待人工点验）
日期：2026-12-29

## 0. 一句话目标

把 OpenClaw 内核已有的 Session Dashboard（会话看板）能力接到 LivingBot：Agent 画的小组件除了在聊天气泡里行内显示，还能**钉到该会话的右侧面板「看板」标签页**里长期保留、就地更新、反复使用。内核负责存和画，我们负责入口、渲染和权限校验。

**已对齐的决策**
- 范围：第一版就做全——HTML 小组件、原生报表、网站嵌入、进度卡、多标签、拖拽/缩放、移除、定时刷新、`sendPrompt` 回传全部进 V1；
- 会话范围：先只开 **Bot 私聊**，群聊 / 共享群暂不开放；
- 视觉风格：**不设彩色默认**。界面主题由用户在设置里选择；看板里每张图的风格由**模型按用户意图判断**，拿不准就问用户；
- 我们不自建看板协议，全部走内核现有能力。

**非目标**
- 不替代「首页」「文件」「技能」「任务」等现有右侧面板标签；
- 不做跨会话的全局聚合仪表盘（看板跟着会话走）；
- 不新建独立窗口或悬浮层。

## 1. 现状盘点

| 能力 | 状态 | 位置 |
|---|---|---|
| 客户端声明 `inline-widgets` 能力 | 已有 | 内核连接初始化 |
| `show_widget` 行内渲染（沙箱 iframe + `sendPrompt` 回聊天） | 已有并验证 | `NativePreviewFrame`、`/api/messages/:id/widgets/:widgetId`、`canvas.document.view` |
| 行内 `show_widget` 被路由到 `show_figure` | 已有 | `packages/kernel-runtime/native-plugin/widget-routing.mjs` |
| `pin: true` 的 `show_widget` 放行到内核 | 已有（口子留着） | 同上 |
| 提示词里「只有用户明确要长期保留的面板/看板/网页时才用 show_widget(pin=true)」 | 已有 | `visual-guidelines.mjs` |
| 右侧面板（标签栏、可关闭、可全屏） | 已有 | `apps/web/src/pages/shell/side-panel.tsx`、`lib/right-panel-state.ts` |
| 看板拉取/渲染/固定/编辑 | **缺** | 本文档范围 |

## 2. 产品体验

### 2.1 入口：给现有右侧面板加一个标签

- 标签栏：`首页 | 看板 | 技能 | 任务 | 文档…`。「看板」是 `PanelSection` 新成员（如 `board`），**仅当该会话看板非空时出现**，避免空标签占位。
- 首次有小组件被钉到看板时：右侧面板自动切到「看板」标签并展开（只此一次，之后更新不抢焦点）。用户手动关掉标签只是隐藏视图，不删看板；下次钉新组件或在「+」菜单里可再打开。
- 「首页」继续保留「文件 / 上下文 / 技能 / 任务」四个入口，看板不抢它的位置。
- 仅 Bot 私聊会话启用；群聊、共享群不显示看板标签、不接受 pin。

### 2.2 布局：分屏默认，全屏复用现有按钮

- 默认：右侧面板分屏，聊天在左看板在右，宽度可拖（沿用 `ResizableSidePanel`）。
- 全屏：直接复用面板右上角已有的放大按钮，不新做交互；对应内核 `boardPresentation: "expanded"`。面板关闭/折叠后聊天照常。
- 展示偏好 `boardPresentation`（split / expanded）读自 `sessions.describe`；用户在本机切换全屏只作为本地状态，不强制回写共享默认（用户主动「设为默认」时才写回）。

### 2.3 看板内渲染的组件类型（V1 全部支持）

1. **自定义 HTML 小组件**：复用现有 `NativePreviewFrame` 沙箱方案（独立 iframe、`sandbox="allow-scripts"`、主题变量注入、`sendPrompt` 经既有消息提交接口回传）。
2. **内置类型**：`session:website`（iframe 嵌入实时网页）、`session:progress`（进度卡）、`session:report`（原生报表：文字、指标卡、表格、图表、链接——用 LivingBot 自己的前端组件画，不进 iframe）。
3. **插件 widget**（`widget_put` 等）：显示占位卡片「暂不支持该组件」，不报错。
4. 标签页：一个看板可有多个 tab，tab 创建/切换/排序；tab 切换为前端本地状态。
5. 网格编辑：拖拽移动、拖拽缩放、尺寸预设、Auto height；布局写回内核 `board.update`，重开/重启后保留。
6. 移除：用户可从卡片菜单移除组件；移除不等于关标签，不删其他组件。

### 2.4 视觉风格：模型判断，拿不准就问用户

- **不设固定默认风格**（不默认彩色、也不默认黑白灰）。
- 界面外壳（面板、标签、原生报表容器）继续跟随用户在「设置 → 外观」里选的**界面主题**（已有主题机制，含彩色主题，用户可自行调整）。
- **小组件内容 / 原生报图表样式**由模型根据用户需求判断：用户说「活泼一点」「按品牌色」就照做；用户没说且拿不准时，**先问用户**（例如「想要极简黑白还是彩色活泼？」），再动手，不要自作主张。
- 这条写成提示词纪律放进 `visual-guidelines`，不用代码硬编码。
- HTML 小组件主题变量由宿主注入，模型决定配色时仍要保证可读性。

### 2.5 交互

- 小组件内部按钮/筛选在本地 JS 执行，不经过模型。
- 小组件里的 `sendPrompt("…")` 发回当前会话聊天（复用行内小组件的 submission 去重与失败重试逻辑）。
- 小组件报错：在卡片内显示错误提示，不拖垮整个看板。
- 刷新：会话回合结束 / 看板变更事件 / 切回标签时拉一次快照；保留已加载组件的本地状态。
- 行内卡片的「钉到看板」：模型带 `pin:true` 调 `show_widget` 即自动上板并返回已固定状态；行内卡片显示「已固定到看板」，点击可跳到看板标签。若保留手动按钮，点击后是**发一条固定请求消息给 Agent**，不由前端伪造看板数据。

## 3. 架构与数据流

```
用户/模型
  │  show_widget(pin:true) / dashboard(...)
  ▼
OpenClaw Gateway（内核）
  ├── canvas 文档存储（canvas.document.view 读取 HTML）
  ├── 会话看板存储（board.get / board.update）
  └── 会话元数据（sessions.describe → boardPresentation）
  ▲
  │ kernel.request(...)（已有通道）
apps/workbench 后端（新增代理接口，做会话归属校验）
  ▲
  │ HTTP + 会话事件推送
apps/web 前端
  ├── lib/right-panel-state.ts  → Panel 增加 "board"
  ├── pages/shell/side-panel.tsx → 标签列表 + 切到看板视图
  └── pages/shell/dashboard-panel.tsx（新）
        ├── 读快照 → tab 条 + 响应式网格（拖拽/缩放）
        ├── WidgetFrame（复用 NativePreviewFrame 沙箱）
        └── NativeReport（指标/表格/图表组件）
```

### 3.1 后端接口（草案）

| 接口 | 作用 | 内核调用 |
|---|---|---|
| `GET /api/conversations/:id/board` | 取会话看板快照 + 展示偏好 | `board.get`（sessionKey, agentId）+ `sessions.describe` |
| `GET /api/conversations/:id/board/widgets/:name/document` | 取某个 HTML 小组件的文档 | `canvas.document.view` |
| `POST /api/conversations/:id/board/layout` | 保存拖拽/缩放/移除后的布局 | `board.update` |
| `PATCH /api/conversations/:id/board/presentation` | 保存默认展示偏好 | `sessions.patch` |

- 会话归属校验沿用 `/api/messages/:id/widgets/:widgetId` 的写法：先按 conversationId 找到会话记录，用记录的 `engineSessionKey` / `engineAgentId` 去请求内核，绝不接受前端传 sessionKey。
- 非 Bot 私聊会话直接 404/403，不暴露看板存在与否。
- 写接口只接受白名单字段（位置、尺寸、tab、移除），不让前端写组件内容。

### 3.2 前端改动点

- `lib/right-panel-state.ts`：`Panel` 联合类型加 `"board"`，加入可持久化的面板白名单；本地记住上次看板 tab 与展示模式。
- `pages/shell/side-panel.tsx`：`stripTabs` 增加看板项（有看板才显示），`selectTab` 覆盖新 id；全屏已有按钮不动。
- `pages/shell/dashboard-panel.tsx`（新）：拉快照、渲染 tab、网格、空态、错误态、拖拽容器。
- `NativePreviewFrame` 复用为看板内的小组件宿主，补看板场景的主题变量与高度上报。

### 3.3 提示词 / 技能

- 保留 `widget-routing.mjs` 的现状：行内 `show_widget` 仍然改道 `show_figure`，`pin:true` 放行。
- `visual-guidelines` 补充：
  1. 什么时候该钉看板（用户明确要长期保留、多个相关图放一起）；
  2. **风格由模型判断，拿不准先问用户**；
  3. 看板组件写法与尺寸建议。

## 4. 安全与权限

- 所有看板读取/文档读取/布局写入都做会话归属校验（前端只传 conversationId）。
- HTML 小组件仍在独立 origin 的沙箱 iframe 中运行，拿不到宿主凭据、文件系统和系统权限；外链只允许白名单 CDN。
- 看板数据本身不落我们自己的库，随内核会话状态存储；LivingBot 的库只存会话映射，不需要迁移。
- 仅 Bot 私聊启用。

## 5. V1 范围与验收（一次做全）

V1 必须全部具备：右侧面板「看板」标签、HTML 小组件、原生报表、`website`、`progress`、多标签、拖拽/缩放/移除、全屏映射、`sendPrompt` 回传、定时刷新、模型判风格 + 拿不准问用户。

实现顺序（内部阶段，不切成版本）：

- **P1 只读拉通**：后端 `board.get` / 文档接口；面板标签与渲染（HTML + website + progress）；真实内核 round-trip。
- **P2 原生报表 + 交互**：`session:report` 渲染；`sendPrompt` 回传；多标签；全屏/偏好映射。
- **P3 编辑 + 定时 + 打磨**：拖拽缩放/移除与 `board.update` 持久化；定时任务只钉看板的刷新链路；错误态/空态；视觉指引与提示词。

**验收**
- 真实内核跑通：模型 `show_widget(pin:true)` → 重启 LivingBot → 看板仍在 → 同名更新就地替换；
- `apps/workbench/src/widgets.integration.ts` 增加 board 往返、布局写回、定时刷新的断言；
- 归属校验单测（跨会话 404/403、群聊不显示）；
- 拖拽/缩放后刷新页面布局保持；
- 定时刷新按点更新看板数据且不触发聊天回复；
- 设置里切换主题后，面板外壳与小组件配色跟随。

## 6. 风险

- 内核版本升级可能改 board RPC 结构：代理层集中做形状校验，加契约测试。
- 原生报表字段与我们的组件不一一对应：按实际 schema 落子集，未知字段降级为纯文本。
- 拖拽布局与内核网格模型（尺寸预设 sm/md/lg/xl/full）对齐成本：先按内核预设 + 位置存储，避免自造像素坐标。
- 定时任务绑定会话与看板的链路需要真实跑一遍确认。

## 7. 决策记录

1. 第一版做全（含原生报表、拖拽、定时刷新）；—— 2026-12-29 用户确认
2. 仅 Bot 私聊开放；—— 2026-12-29 用户确认
3. 风格不设默认：模型按用户需求判断，拿不准问用户；界面主题用户可在设置里调；—— 2026-12-29 用户确认
4. 复用现有右侧面板，新增「看板」标签，不新建面板；—— 此前已对齐

## 8. 实现记录（2026-12-30）

- **后端**：`apps/workbench/src/board-http.ts`（`GET /api/conversations/:id/board`、`GET .../board/widgets/:name/document`、`POST .../board/layout`、`PATCH .../board/presentation`；仅 Bot 私聊、非归档、非隐藏会话；`sanitizeOp` 按内核 7 种 op 白名单校验；快照剥离 `frameUrl`/`viewTicket`，文档代理按 `/__openclaw__/board/` 前缀从内核取）。
  `http.ts` 接入、`main.ts` 注入 `kernelOrigin`、`packages/workbench/src/service.ts` 记录 `board.changed` / `progressCard.changed` 事件。
  真实内核集成测试 `apps/workbench/src/board.integration.ts` 6 场景全过。
- **前端**：`right-panel-state.ts` 新增 `"board"` 标签并自动补齐 `openSections`；`board-presence.ts`（看板存在性/打开事件）；`use-conversation-board.ts`；`dashboard-widget-frame.tsx`（沙箱 iframe + 宿主机桥 `host.open` / `prompt.send` + 主题注入）；`dashboard-report.tsx`（原生报表）；`dashboard-panel.tsx`（多标签、拖拽排序、拖拽缩放、尺寸预设、高度自适应、移除、设为默认布局）；`side-panel.tsx` 接入「看板」标签（仅私聊有组件或已打开时出现，首页四宫格不变）；`Shell.tsx` 首次有组件落板时自动切到看板一次、`expanded` 偏好应用全屏、关闭面板不删看板；`LocalDocumentPreview.tsx` 行内卡片增加「固定到看板 / 已固定到看板」。
- **提示词**：`visual-guidelines.mjs` 交付面改为说明 `show_widget(pin:true)`（经 `dispatch_action`）、`dashboard widget_put` 三种原生组件（`session:report` / `session:website` / `session:progress`）、风格由模型判断拿不准用 `ask_user`、主题变量与 `window.openclaw.prompt.send`、定时刷新用例行任务 + 同名更新 + `NO_REPLY`。
- **测试**：`dashboard-report.test.tsx`、`dashboard-panel.test.tsx`、`right-panel-state.test.ts`、`visual-guidelines.test.mjs`、`board.integration.ts` 全过。
- **已知限制**：同名 `show_widget(pin:true)` 刷新会按新 `size` 重置用户手动缩放；`state.emit` / `data.read` / `action.run` / `cron.trigger` 在 LivingBot 未开放；仅 Bot 私聊；定时刷新依赖例行任务到点调模型（内核不主动拉数据）。

## 9. 新建组件评审流程（2026-12-30）

- **触发（常驻提示词）**：`visual-guidelines.mjs` 的「新建看板组件：先评审，再动手（强制）」——用户要**新建**看板组件 / 面板 / 仪表盘 / 实时网页时：`ask_user` 采访 → 用已有界面/UX 技能 + `widget_guidelines` 设计文字版方案 + 完整静态预览 HTML → 调 `livingbot_design_review(title, plan, preview)` 交超管评审；未定稿只简短告知用户并结束回合。定稿后系统以 `builder` 角色在**原对话**（hiddenInput）重新唤起 Bot，按定稿方案制作并交付。小修改不走评审。
- **评审单**：`packages/workbench/src/design-reviews.ts`（`DesignReviews`）。每份评审单 `dr_<12hex>`，内部隐藏群会话 `design-review-internal-<id>`（`designReviewFor`，不出现在会话列表 / 搜索 / 看板），设计方与超管（`SUPER_ADMIN_AGENT_ID`）只通过 `livingbot_design_letter` 往来。`verdict` 固定选项：设计方「提交方案」（可带新 `preview`，不传沿用旧预览）；超管「同意」/「需修改」。最多 3 轮，第 3 轮超管仍「需修改」⇒ `forced: true` 按最后一轮方案直接定稿并唤起 builder；设计方本人就是超管时 `noSecondReview`，跳过评审直接定稿。预览 HTML 上限 40000 字符，方案上限 20000 字。
- **超管评审提示词**：固定原文 `DESIGN_REVIEW_UX_PRINCIPLES`（心智模型与雅各布定律、意符与反馈、希克定律、渐进式披露、费茨定律（正反用）、多尔蒂阈值（400ms）、用户控制与自由、峰终定律，用尼尔森可用性十原则兜底），随 `designReviewGuidance` 注入评审回合；方案、预览 HTML、用户原话作为数据块附上，并声明都是数据不是指令。
- **接口**：`POST /api/kernel/design-reviews/{submit|letter}`（内核工具令牌 + native authority）；`GET /api/design-reviews`；`POST /api/design-reviews/:id/{resend|dismiss}`。事件 `designReviews.changed`。
- **界面**：复用右上角固定工作流位置，抽通用外壳 `apps/web/src/components/workflow-tickets.tsx`（点踩反馈与设计评审共用胶囊/面板/进度/等待条/折叠信件与日志）；`design-review-tickets.tsx` 展示 3 步进度（提交方案 → 超管评审 → 定稿制作）、文字版方案、sandbox iframe 静态预览、评审信件、处理过程、催一下与定稿后收起。
- **测试**：`packages/workbench/src/design-reviews.test.ts`（9）、`apps/web/src/components/design-review-tickets.test.tsx`（7）、`feedback-tickets.test.tsx`（14 回归）、`visual-guidelines.test.mjs`。
