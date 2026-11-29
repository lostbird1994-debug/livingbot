# 内联图改造记录（2026-11-28 ~ 11-29）

这份文档记录这一轮"让内联图对齐 WorkBuddy"的全部改动、验证方式和遗留问题。
按层排列，每一步都附可复查的证据；最后一节列出被试过又撤回的方案，避免以后重犯。

## 1. 目标与结论

**目标**：模型在回复里插的图，走和 WorkBuddy 一样的路径——图不经过正文，宿主负责渲染。

**结论**：管线已经通了，端到端可用；**风格对齐仍未完成**，卡在模型能力而不是管线（见 §7）。

## 2. 传输：图不再走回复正文

原实现把 SVG 源码塞进回复文本，撞上内核 8,000 字符的正文投影上限，大图必被截断。

现在的链路：

```
模型调用 show_figure
  → 插件 POST /api/kernel/figures（native 令牌）
  → 图存进 records(kind='figures')，拿回 id
  → 工具结果 details.livingbotFigure = { id, title }
  → 投影层把 id 变成消息里的 figure 块
  → 前端按 ref 请求 GET /api/figures/:id，交给 WidgetView 渲染
```

| 文件 | 改动 |
| --- | --- |
| `packages/kernel-runtime/native-plugin/show-figure.mjs` | 存图后只返回 `details.livingbotFigure`；正文只说"图已插入" |
| `apps/workbench/src/http.ts` | 新增 `POST /api/kernel/figures`（native 令牌）与 `GET /api/figures/:id`（本机会话令牌） |
| `packages/workbench/src/store.ts` | 允许 `figures` 记录类型 |
| `packages/workbench/src/contracts.ts` | 块联合新增 `{ kind: "figure", title, ref }` |
| `packages/workbench/src/projector.ts` | 工具结果里出现 `livingbotFigure` 时生成 figure 块（同 id 去重） |
| `packages/contracts/src/events.ts` | 客户端 `MessageBlock` 增加 figure 变体 |
| `packages/contracts/src/inline-visual.ts` | `FigureVisualSchema`（旧围栏路径兼容用） |
| `packages/chat-ui/src/figure.web.tsx` | 按 ref 取图；加载中/失败各一行文案；取图通道可注入 |
| `packages/chat-ui/src/markdown.web.tsx` | 导出 `FigureView`、`setFigureFetcher` |
| `apps/web/src/main.tsx` | 用带鉴权的 `localVoiceFetch` 注册取图通道 |
| `apps/web/src/lib/local-workbench.ts` | `toProductBlocks` 保留 figure 块（此前**静默丢弃**） |
| `apps/web/src/pages/shell/message-view.tsx` | 两处渲染分支都渲染 figure 块 |

### 验证

同一句"八步流程图"请求：

| | 改造前 | 改造后 |
| --- | --- | --- |
| 回复正文 | 8,053 字符，被截断 | **306 字符** |
| 图数据 | 挤在正文里 | 0（只有 142 字符的引用块） |
| 图本身 | 显示成一坨代码 | 680×826、5,960 字符 SVG，完整取回 |

另外单独验过接口：`POST` 返回 201 与 id；无 native 令牌 401；未知 id 404。

### 踩过的两个坑

1. **客户端适配层丢块**：`toProductBlocks()` 逐类型处理 widget/text/reasoning/tool/approval/file，
   没有 figure 分支 → 接口里有块、界面什么都没有。补上后恢复。
2. **模型会自己"复述"围栏**：早期方案要求模型把工具返回的 JSON 原样贴进回复，它漏掉了 `ref` 字段，
   图有记录但渲染不出来。现在模型完全不接触图数据，没有可漏的东西。

## 3. 指南：从"永远走兜底"到真指南入库

| 事实 | 说明 |
| --- | --- |
| 资源此前**不在仓库** | `packages/kernel-runtime/native-plugin/resources/` 从未被 git 跟踪；只有 `visual-guidelines.mjs` |
| 代码的兜底是静默的 | `ENOENT` → 回退 `skills/livingbot-diagrams/SKILL.md`（80 行提纲），不报错、不提示 |
| 兜底提纲教错了名字 | 写着 `--surface`、`--card`、`.badge`、`--font-body`，并声称"宿主会映射过去"——从未实现，`var()` 失效导致黑块 |

处理：

- 把 WorkBuddy 的指南原文放进入库的 `resources/visual-guidelines.json`（413 KB，32 个模块组合）。
  与 `/Applications/WorkBuddy.app` 内的 `VisualizerGuidelines` 逐段比对：core 3,165 字符一致，
  diagram 3,389 字符一致，差异只有 `\u2014`/`\u2192` 这类转义写法。
- 新增两条测试，资源缺失或退回提纲即失败（这条最重要：**"悄悄降级"是这类问题的根源**）。
- 修 `SKILL.md` 里那批不存在的变量名，换成渲染器真实提供的 `--color-*` 与 `.c-*`。

验证：`visualGuidelines(["diagram"])` 返回 **10,994 字符**，开头是 `Visualizer Core Design System`，
含 `Box width formula`。

## 4. 提示：从一句 330 字到 3,029 字节的独立小节

WorkBuddy 不靠工具描述和校验强制，靠的是 `welcomemode/work/prompt.tpl` 第 157–209 行那一节
（`<instructions_for_visualizer>` + `<visualizer_examples>`，5,148 字节；`code` 版逐字节相同，
`claw`/`design` 没有）。

我们原来是一句 330 字，而且默认方向相反："简单事实……不要硬画"。

现在移植成 3,029 字节中文小节，保留它的七件事：定义归属、明确触发词、主动触发（**拿不准就画**，
唯一例外是查词典）、规格触发（名词短语也算请求，markdown 表格不算交付）、多图是常态、
设计规则（**每次现读**）、不外露机制；外加六个 Request → 动作示例。

**没有照抄的一句**：它写"`c-*` 类未实现，一律写显式 fill"。我们已实现 `.c-*`，
所以指南、技能、提示三处统一为"用预置类"。

已验证：`loaded-context` 里能读到 `instructions_for_visualizer`、"拿不准就画"，旧口径消失。

## 5. 机制：本轮没读指南就不出图

`widget_guidelines` 执行时把 `runId` 记入模块级集合（上限 200，FIFO 淘汰）；
`show_figure` 执行前查不到就返回"先调用 widget_guidelines"。
没有 `runId` 的上下文**放行**——不能因为拿不到标识就挡住出图。

这是把已经写在提示里的规则变成可执行，没有新增任何规则文本。

实测一轮"解释 JWT 三段结构"：`show_figure`（被拒）→ `widget_guidelines` → `show_figure`（通过）→ 第二张图。
会话记录里"先调用 widget_guidelines"出现 2 次。

### runId 是否真的有值

有人怀疑 `guidelinesRead(runId)` 在 `runId` 为 `undefined` 时会永远放行，门控形同虚设。
用临时探针（在 `execute` 里把上下文写到 `/tmp/show-figure-runs.log`，验完即删）实测桌面端：

```json
{"runId":"2deaae84-951c-465b-97cb-8e9fb4cfc568",
 "sessionKey":"agent:bot-…:explicit:livingbot-5429a9a3-…",
 "agentId":"bot-ed6428d5…"}
```

`runId`、`sessionKey`、`agentId` 都有值，两次调用里 `runId` 相同；同一轮的工具序列是
`show_figure`（被拒）→ `widget_guidelines` → `show_figure`（通过）。**门控确实在工作，不是漏的。**
探针已移除，`show-figure.mjs` 里不留日志代码。

## 6. 测试

| 范围 | 命令 | 结果 |
| --- | --- | --- |
| 插件工具 | `node --test packages/kernel-runtime/native-plugin/*.test.mjs` | 19 通过 |
| 工作台 | `node --test packages/workbench/src/*.test.ts` | 251 通过 |
| 本地接口 | `node --test apps/workbench/src/*.test.ts` | 122 项，120 通过、2 跳过 |
| 契约 / chat-ui / core | `npx vitest run --root . packages/contracts/src packages/chat-ui/src packages/core/src` | 3,471 通过、7 跳过、1 失败（`model-providers.test.ts` 的 maxTokens 默认值 8192 vs 32000，与本改动无关，属既有失败） |

新增测试要点：

- 图块：工具结果生成 figure 块、非法 id 不生成、重复上报不重复添加；
- 存图/取图接口：201/401/404、内容往返一致；
- 客户端渲染：按 ref 取图、加载态、失败降级；
- 指南：资源在位（含 `Box width formula`、`class="node c-blue"`）、任一模块组合可取；
- 闸门：未读被拒、读过放行、**别的 run 读过不算数**。

真机验证用本机应用 + 无头浏览器（带 `localOrigin`/`localToken` 打开真实界面截图），
截图存放在 `local/validation/inline-visuals-verify-20261127/`。

## 7. 尚未解决

1. **风格部分对齐**：读指南之后，配色已经回到色阶表（`#E6F1FB`/`#B5D4F4`/`#85B7EB` 作底，`#0C447C`/`#042C53` 作字），
   不再是全 800 档；但**仍然不用 `.node`/`.c-*`**，并且节点高度自定（96 而非 44/56）。
   参考产品同样不用类——它的提示词第 185 行明确禁止（"classes are not yet implemented"），
   只能写显式 fill。我们的渲染器实现了类，所以在适配说明里写明"类可用、写了类就不必再写 fill"，
   两种写法都允许。是否再用确定性校验强制其中一种，未决。
2. **figures 记录没有过期清理**，会缓慢累积（单条 ≤64 KB），且不在"产出"里、无法从界面删除。
3. **`show_widget` 与 `show_figure` 的边界**仍是靠提示约束；`dispatch_action` 有时能、有时不能
   转到插件工具（见到过一次 `Unknown tool id: show_figure`）。
4. `docs/inline-visuals.md` 里"桌面插件把 `--color-*` 别名到 canvas 名称"的说法与代码不符，
   本轮只做了最小修正，细节待清理。

## 8. 撤回过的东西（别再犯）

| 做过的 | 为什么撤 |
| --- | --- |
| 在系统提示里写"节点配方"（44px、rx=8、字号表） | 是我拿指南碎片重新拼的，没有出处；指南里本来就有，属重复造源 |
| 把图块一律上移到正文之前 | 源产品按工具调用位置插入，这条是我发明的产品行为 |
| 让模型把围栏原样复制进回复 | 模型必然重写结构、漏字段；改由宿主从工具结果插入 |

原则：只复述来源已有的逻辑；需要偏离时先说明差异，等确认再动。
