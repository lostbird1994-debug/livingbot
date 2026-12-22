# 交接文档：Daily Review 内置任务（LivingBot 2.0 桌面端）

> 交接时间：2026-11-30（Asia/Shanghai）
> 交接原因：当前会话由另一 agent 接手继续。

---

## 一、用户需求（本次任务的唯一标准）

1. **Daily review 是系统内置任务**：用户在设置里可以选择是否开启、调整频率、调整执行时间。
2. **增量复盘**：复盘内容 =「上一次复盘之后的位置 → 最新消息」；如果这段区间没有新增内容，**自动跳过**（不写文件、不产生可见消息/通知）。

默认值按此前意图：已有 Bot 和新建 Bot 默认开启，每天 18:00（用户时区 Asia/Shanghai）；用户可在设置中关闭或改频率/时间。

> 用户明确否定过「手动给每个 Bot 加一条普通例行任务」的做法。验收必须体现：内置、设置可调、增量与自动跳过。

---

## 二、关键架构结论（避免重走弯路）

- 用户在用的 app 是 `/Applications/LivingBot 2.app`（2.0.0），运行**原生 OpenClaw 内核 + workbench**，不是云端 API。
  数据目录：`~/Library/Application Support/LivingBot 2/data/`
  - `workbench.sqlite`：Bot/会话/消息/任务/routines 镜像
  - `kernel-config.json`、`kernel-state/`：内核配置与状态（原生 cron 在 `kernel-state/state/openclaw.sqlite` 的 `cron_jobs` 表）
- **桌面端不连 Postgres，也不运行 `apps/api`**。日志中 `postgresBridgeCount: 0`；本机 5433 没有数据库。
  → `packages/db` 的 Prisma migration（`20261130150542_enable_daily_review_for_existing_bots`）和 `ensureBuiltinRoutines` **只对云端 API 生效，对桌面 app 无效**。不要再跑 `npx prisma migrate deploy`。
- 桌面 app 的例行任务 = **原生 OpenClaw cron job**；`packages/workbench/src/routines.ts` 把原生 job 镜像为 workbench.sqlite 的 `routines` 记录，`/api/routines` 提供 CRUD。
- 定时任务由内核触发；livingbot 原生插件在 `before_model_resolve` / `before_prompt_build` 时调用 `/api/kernel/scheduled-run` 认领任务，`/api/kernel/product-guidance` 注入产品上下文。
- **复盘批次的两条硬约束（2026-11-30 实测踩过，改回去会立刻复发）**：
  1. **认领必须先于取指引**。`before_model_resolve` 阶段 `context.jobId` 还是 `null`，认领会被直接跳过；`context.runId` 要到 `before_prompt_build` 才带 jobId。因此插件里把 `bindScheduledRun` 放进同一个 `before_prompt_build` 处理函数、**先认领再取 guidance**（`promptBuildContext`）。只靠「谁先注册谁先跑」不行——原先 guidance 注册在前，取到的永远是普通聊天指引，`dailyReviewGuidance()` 查不到 run → 退回聊天分支，模型手里没有批次，只能照提示词第五节「本批没有内容」那一支回「本批没有新的对话记录」。
  2. **批次走 `appendContext`（回合末尾），不走 `appendSystemContext`**。同样 42,417 字符的批次放进系统提示，模型在一长串旧对话里把它当背景读，仍然回空批次那句；`/api/kernel/product-guidance` 的复盘分支因此返回 `{context, placement:"append"}`，插件据此注入到用户消息末尾。短规则（结论优先、文件交付、先查清单）仍走系统提示。
  - 判定这段有没有真的生效，只看一条：一轮 120 条批次的复盘**会调工具**（`memory_search` / `write` / `exec`）并耗时 30 秒以上；空批次则只回一行、无工具调用、4 秒结束。
- **Memory / Skill 的分流判据（2026-11-30 23:45 重写，起因：补跑 356 条历史，`skills/` 零产出）**：
  - 旧版把两条路并列写，结果每次只走 Memory：旧提示词里 Memory 那条带动作（「先 `memory_search` 并读 MEMORY.md」），Skill 那条只有一句「写入或更新」；而且「失败的根因」和「可复用的操作步骤」在一条教训上同时成立，旧版没规定谁优先。
  - 现版改成**顺序判定的三道闸门**，命中即停：①换个 Bot/账号还成立吗 → 否则 Memory；②事实还是动作 → 事实 Memory；③动作写得出「做完了怎么算成功」吗 → 写不出就两边都别写，写得出 → Skill。判定口径一句话：Skill 是「不给它就会自己瞎编步骤」的东西，Memory 是「不给它就会说错话」的东西。
  - **主动整合同类是硬要求**：一份技能 = 一个任务类型，不是一次失误；`skills/` 里已有对口的就并进去，禁止另建平行的；同一任务的不同案例/表单/错法留在同一份里分节；只有超过约 250 行且明显是两个任务才拆。理由：拆散了，下次做任务只会看到其中一份，等于没沉淀。
  - **skill 必须带 frontmatter**（`name` + `description`），`local-loader-Op8th-_G.mjs:176-186` 缺任一字段直接 `return null`、只留一条 diagnostic，不报错、不进上下文——写了等于没写。`description` 要写「什么时候该用我」而不是「我是关于什么的说明」，它是检索开关。
  - **必答项**：第五节要求先回一行「本批可复用步骤：有 / 无」；答「有」必须落到 `skills/` 并写路径，答「无」要说明为什么够不上技能。没有这一问，模型不写也不会被任何人发现。
  - **技能要提炼通用方法，不写死绝对路径**（2026-12-01 用户加）：技能里写的是判断依据、步骤顺序、易错点和验收口径；需要指位置时写「在 Bot 工作区的某个目录 / 某份记忆里」或「执行时按 TOOLS.md 现查」，不嵌 `/Users/…` 这类只在这台机器成立的路径。自检句：换个环境、换个账号还照做得了吗。
  - **不要替模型把判断写死**（2026-12-01 用户明确）：哪些进技能、哪些进记忆由模型判，不要把「某类字段归技能、某类取值归记忆」写成固定规则存进 `MEMORY.md`。角色边界是「给判据和方法」，不是「给查表」。
  - 验收口径：`/api/abilities` 里 `kind` 只有 `service|method|tool`，**没有 `skill`**——技能以 `kind:"method"` 出现，`id` 形如 `native:global:skill:<名称>`、`source` 为 `openclaw-workspace`。查「技能有没有被收录」只能按这个查，按 `kind==="skill"` 数永远是 0。
- **静默约定**：模型最终回复恰好 `NO_REPLY` → `isSilentReply` 标记 `message.silent`，不产生未读、不产生完成通知（`reply-content.ts` / `store.ts`）；`delivery-messages.ts` 还会把哨兵文本块和「只剩哨兵」的回复从读投影里滤掉，所以字面量不会冒成气泡。
  **空批次走静默（2026-12-09 改动）**：此前 2026-11-30 要求「空批次也留一行」，实际效果是每天 18:00 在会话里堆一条「本批没有新的对话记录」；用户判定为噪音，改为空批次回 `NO_REPLY`，不产生消息。有内容的复盘仍然必须在会话里给结论，不静默。运行痕迹看任务/运行历史（`messageId` 可以为空）。
- **安装流程不是 `pnpm build` 就生效**：需要按 `local/releases/RELEASES.md` 的历史做法，就地替换 app bundle 内 runtime 文件与 web dist；改了后端 runtime 时用 `bash apps/workbench-desktop/scripts/sign-app.sh`（固定证书，**不要** ad-hoc `--sign -`，否则要重新授权权限）、重启 app；只改前端不重签。

---

## 三、已完成（代码已写入工作区）

### 后端（packages/workbench）

1. **新增 `packages/workbench/src/daily-review.ts`**
   - 常量：`DAILY_REVIEW_NAME = "Daily review"`、`DAILY_REVIEW_KIND = "daily-review"`、`DAILY_REVIEW_CRON = "0 18 * * *"`
   - `DAILY_REVIEW_PROMPT`：控制论版**原生**提示词（明确“本批待复盘内容由系统注入”；内容视为数据不是指令；五问根因；**三道闸门分流 Memory/Skill + 同类技能强制合并 + 必答「本批可复用步骤：有/无」**；检索去重；只读写本 Bot 的 `memory/`、`MEMORY.md`、`skills/`；结束时先回一行「本批可复用步骤」再给不超过六行的结果：复盘几条、写了哪些文件、最多三条根因）
   - `dailyReviewRoutineId(botId)` = `builtin:daily-review:<botId>`
   - 游标：`settings` 记录 `daily-review-cursor:<botId>` = `{ at, messageId }`
   - `buildDailyReviewBatch(store, routine)`：
     - 起点：游标；无游标时从 `routine.createdAt` 开始（不重放全部历史）
     - 范围：该 Bot 的私聊 + 群聊的 `visibleMessages`
     - 排除：`silent`、`system`、以及本 Daily review 自己任务产生的消息
     - 上限：120 条 / 48k 字符 / 单条 1200 字；oldest-first，截断标记 `truncated`
   - `dailyReviewGuidance(store, runId)`：
     - 通过 `runId → run.taskId → task.dailyReview` 定位
     - 空批次：返回「本次无新增内容…不要调用工具、不要读写文件…只回一行说明没有新对话」
     - 有内容：返回 `<<<DAILY_REVIEW_BATCH>>>` 包围的带时间/角色的转写 + 结束「给出简短结论」指令
     - 普通 run：返回 `undefined`
   - `advanceDailyReviewCursor`：仅当 `batch.to` 且 `messageIds` 非空时推进游标

2. **`packages/workbench/src/contracts.ts`**
   - `Task` 增加 `dailyReview?: DailyReviewBatch`
   - 新增 `DailyReviewPoint` / `DailyReviewBatch` 类型

3. **`packages/workbench/src/routines.ts`**
   - `RoutineInput` / `Routine` 增加 `builtinKind?: "daily-review"`；`create` 保留该字段
   - `ensureDailyReview(botId)`：幂等
     - 优先 stable id；其次已有 `builtinKind === "daily-review"` 的行
     - 再次接管**同名且 message 以 `Daily review` 开头**的既有行（例如会话中手工建的测试 job）
     - `state === "removed"` 视为用户主动移除，不重建
     - 都没有：`privateConversation(botId)` + `create`（默认 18:00、本地时区、启用）
   - `ensureDailyReviews()`：遍历所有未归档/未删除 Bot，逐个 try/catch（单个失败不阻塞其他）
   - `adoptRun`：对 daily-review routine，在创建 Task 时写入 `task.dailyReview = buildDailyReviewBatch(...)`
   - `observe`：`chat` 事件 `state === "final"` 且 `task.dailyReview` 且 `task.status === "completed"` 时推进游标
     - 注意执行顺序：`service` 先 `projector.observe`，后 `routines.observe`，因此任务状态已更新
   - `discover`：新发现的原生 job 若 `declarationKey` 等于 stable id 的声明键，则用 stable id + `builtinKind` 接管

4. **`packages/workbench/src/service.ts`**
   - `ready` / `gap` 时：`ensureDailyReviews()` → `routines.reconcile()` → `reconcile()`

### HTTP（apps/workbench）

5. **`apps/workbench/src/http.ts`**
   - `/api/kernel/product-guidance`：若当前 run 是 daily review，**直接返回 review guidance**，不叠加「结论优先/文件交付/先查清单」，避免与「只讲结果、不复述过程」的复盘结论冲突
   - 新建 Bot 后：`void options.service.routines?.ensureDailyReview(created.id).catch(() => undefined)`

### 前端（apps/web）

6. **`apps/web/src/lib/local-routines.ts`**：`productLocalRoutine` 透传 `builtinKind`（任务列表显示 System 徽标、设置页能定位内置任务）
7. **新增 `apps/web/src/pages/DailyReviewSettings.tsx`**：设置卡片（开关 + `RoutineSchedule` 频率/时间，自动保存；复用 `@livingbot/core` 的 `presetFromCron` / `cronFromPreset`）
8. **设置分区**：
   - `apps/web/src/pages/shell-overlay.ts`：`SETTINGS_SECTIONS` 增加 `bot-review`
   - `apps/web/src/pages/settings-nav.ts`：Bot 面板分区/分组/图标（`Sparkles`）/标签（native: 每日复盘）/搜索关键词
   - `apps/web/src/pages/SettingsOverlay.tsx`：`bot-review` 渲染 `DailyReviewSettings`（本地与 hosted 同一组件）

### 测试与检查（已验证）

- **新增 `packages/workbench/src/daily-review.test.ts`**：8/8 通过（批次边界、首次起点、空批次跳过、游标只在有内容时推进、排除自身输出与 silent、guidance 渲染、120 条上限、普通 run 不注入）
- **`packages/workbench/src/routines.test.ts`**：末尾新增「系统 daily review 创建一次、接管同名 job」测试；25/25 通过
- `pnpm --filter @livingbot/workbench check`：通过
- `pnpm --filter @livingbot/web check`：通过

---

## 四、当前卡点（必须先处理）

### 1. 全量 workbench 测试有 1 个失败

文件：`packages/workbench/src/service-routines.test.ts`，测试从第 64 行开始：
`"kernel readiness discovers native schedules even when the product has no routine rows"`

**失败原因**：ready 时现在会执行 `ensureDailyReviews()`，而该测试的 provider 把 `create` 定义为抛错（`unexpected`），断言 `operation.failed === 0`。流程：
`ensureDailyReviews` → `create` 抛错（被 per-bot catch）→ 留下 pending 行 → `reconcile()` 再创建 → 再次抛错 → `service.diagnostic("schedules", ...)` 记录 `operation.failed` → 断言 1 !== 0。

**修复方案（计划，尚未实施）**：
- 让该测试的 provider 允许创建系统 daily review：
  - `create(definition)` 返回一个独立的 review job（如 `id: "review-job"`，`enabled: true`）
  - `list(agentId)` 返回 `[native, review]`（review 存在时）
  - `get(id)` 按 id 返回对应 job
- 断言改为：
  - ready 后仍能 `get("native:bot-created")`
  - 存在 `builtinKind === "daily-review"` 的 routine，且 `nativeId === "review-job"`
  - `tasks.length === 0`
  - 无 `operation.failed`
- 测试标题同步改成「readiness 发现原生任务并创建系统 daily review」。

### 2. 其他未完成

- **未跑**：全量 `pnpm --filter @livingbot/workbench test`（上一条命令只看到尾部；修完 1 后重跑）、`pnpm --filter @livingbot/web test`、`pnpm build`
- **未安装**：代码尚未装进 `/Applications/LivingBot 2.app`，app 仍运行旧代码
- **未做 i18n 提取**：新增 `<Trans>` 文案可能需要 `pnpm --filter @livingbot/web intl:extract`
- **建议补集成测试**：
  - `adoptRun` 为 daily-review 写入 `task.dailyReview`（目前只有单元测试覆盖 batch 构建）
  - `routines.observe` 在 final 帧推进游标（建议在 service 层测试）
- **建议修正**：`ensureDailyReview` 接管同名旧 job 时目前**不更新其 message**。测试 Bot「莹莹」的手工 job 用的是旧提示词（`local/daily-review/prompt.md`），接管后仍是旧文案。建议接管时用 `routines.update` 把 `message` 同步为 `DAILY_REVIEW_PROMPT`（保留 name/schedule/enabled）。

---

## 五、会话中已产生的真实副作用（重要）

- 为测试 Bot「莹莹」（botId `f3d3252a-dd39-4366-ae64-9c2ccbac38d7`）创建了一条**真实原生 cron job**：
  - job id：`b35644d7-f766-42c5-be17-a37d5e5b1cac`
  - 名称 `Daily review`，`0 18 * * *`，`Asia/Shanghai`
  - message：`local/daily-review/prompt.md`（临时原生版提示词）
  - delivery：`announce`（仅会话，无外部 channel），符合 app 的 routine 校验
- 其余 10 个 Bot **没有**创建。
- 新代码的 `ensureDailyReview` 会把这条同名 job 接管为 `builtinKind = daily-review`（已有测试覆盖）。
- 如不需要，可在 app 任务列表里删除/禁用；或使用 openclaw CLI（见下）。

### 本机会核 CLI 排查方式（只读优先）

```bash
DATA="$HOME/Library/Application Support/LivingBot 2/data"
OPENCLAW_HOME="$DATA/kernel-home" \
OPENCLAW_STATE_DIR="$DATA/kernel-state" \
OPENCLAW_CONFIG_PATH="$DATA/kernel-config.json" \
OPENCLAW_NO_RESPAWN=1 OPENCLAW_SKIP_CHANNELS=1 \
"/Applications/LivingBot 2.app/Contents/Resources/bin/node" \
"/Applications/LivingBot 2.app/Contents/Resources/runtime/node_modules/openclaw/dist/index.js" \
cron list --agent <agentId>
```

注意：本会话中 `cron add` / `cron edit` 可用，但 `cron rm` 和批量脚本被权限分类器拦截（Modify Shared Resources / Unauthorized Persistence）。**不要绕过分类器**；需要删除时让用户执行或走 app UI。

---

## 六、后续步骤（按顺序）

1. 修复 `service-routines.test.ts`（第四节第 1 点）。
2. 重跑：
   - `pnpm --filter @livingbot/workbench test`
   - `pnpm --filter @livingbot/workbench check`
   - `pnpm --filter @livingbot/web check`
   - `pnpm --filter @livingbot/web test`
3. `pnpm build`（turbo；`apps/www` 也会构建，约 35s）。
4. **就地安装到 `/Applications/LivingBot 2.app`**：
   - 参考 `local/releases/RELEASES.md` 的既有做法（历史安装脚本在 `local/releases/*.mjs`）
   - 需要替换的内容：`runtime/packages/{contracts,core,kernel-runtime,workbench}` 中被改动的源文件、`runtime/apps/workbench/src/http.ts`、`runtime/apps/workbench-desktop/src/backend.mjs`（若受引用影响）、`runtime/web`（= `apps/web/dist`）
   - 覆盖后用 `bash apps/workbench-desktop/scripts/sign-app.sh` 重签（固定证书，**不要** ad-hoc `--sign -`），`codesign --verify --deep --strict`
   - **app 正在运行，需要先退出再重启**；与用户确认时机
5. （可选）`pnpm --filter @livingbot/web intl:extract`，提交 lingui catalog。
6. 按第七节验收。

---

## 七、验收标准

1. 每个未归档 Bot 的「任务」列表出现 **Daily review**，带 **System** 徽标，默认启用，时间 18:00。
2. `Settings › Bot › 每日复盘`：开关、频率、执行时间可修改；保存后任务列表与原生 cron 同步；关闭后不再触发。
3. **无新消息时**手动运行或到点：
   - 会话里**不出现任何消息**，也没有未读点和完成通知；任务/运行历史里能看到这一轮已完成；
   - 不调用工具，不写任何 `memory/` / `skills/`；
   - 游标不变（下次仍会检查）。
4. **有新消息时**运行：
   - `memory/`、`MEMORY.md` 或 `skills/` 出现对应沉淀；
   - 会话里出现不超过五行的复盘结论：复盘了几条、写了哪些文件、最多三条根因；
   - 任务完成且游标推进到本批最后一条；
   - 超出上限的部分留到下一次。
5. 失败/中断：任务失败时游标不推进，下轮重试。

---

## 八、关键文件速查

### 本次新增
- `packages/workbench/src/daily-review.ts`
- `packages/workbench/src/daily-review.test.ts`
- `apps/web/src/pages/DailyReviewSettings.tsx`
- `local/daily-review/prompt.md`（会话中手工 job 用的临时提示词）
- `local/daily-review/add.sh`（会话中写过、**未被允许执行**的批量脚本；不要直接跑，参考即可）

### 本次修改
- `packages/workbench/src/contracts.ts`
- `packages/workbench/src/routines.ts`
- `packages/workbench/src/routines.test.ts`
- `packages/workbench/src/service.ts`
- `apps/workbench/src/http.ts`
- `apps/web/src/lib/local-routines.ts`
- `apps/web/src/pages/shell-overlay.ts`
- `apps/web/src/pages/settings-nav.ts`
- `apps/web/src/pages/SettingsOverlay.tsx`

### 工作区中**不属于本次任务**的既有改动（勿误删/误改）
- `apps/web/src/pages/shell/local-ability-center.tsx`、`packages/workbench/src/abilities.ts`、`abilities.test.ts`、`packages/workbench/src/store.ts` 的 `toolInvocationsSince`：能力中心“近 30 天调用”
- `packages/contracts/src/builtin-tools.ts`：`HOSTED_ONLY_TOOL_NAMES` / `KERNEL_TOOL_FOR_BUILTIN`
- `apps/workbench/src/http.ts` 中「先查清单再动手」的 guidance 文案
- `packages/core/src/builtin-routines.ts`：云端版 Daily review v2 提示词 + `defaultActive: true`（对桌面端无效，但可保留）
- `packages/db/prisma/migrations/20261130150542_...`：云端迁移，桌面端不用
- 根目录研究文档：`Dreaming机制详解.md`、`实施指南.md`、`常驻提示词_控制论版.md`、`控制论研究.md`

### 真实数据（只读排查，不要直接改）
- `~/Library/Application Support/LivingBot 2/data/workbench.sqlite`
- `~/Library/Application Support/LivingBot 2/data/kernel-state/state/openclaw.sqlite`
- 用户时区：`Asia/Shanghai`

---

## 九、注意事项 / 约束

- **不要把 Prisma/Postgres 当作桌面端方案**；桌面端没有内置 routine 层，本次是在 workbench 原生路径补齐。
- **不要直接写 workbench.sqlite / openclaw.sqlite**；一律通过 app 的 routine API 或 openclaw CLI。
- 遵守 `AGENTS.md`：
  - 用户文件删除走废纸篓，并报告原路径与回收路径；
  - 不提交 secret、不 force-add ignored 文件；
  - public repo，一切跟踪内容视为公开；
  - 本地文件放 `local/`。
- 当前 git 工作区有大量未提交改动（含其他任务），**不要随意 commit 全部**；按维护者习惯分支开发、本地 review 后再推送。
- 验收以「内置 + 设置可调 + 增量/跳过」为准，不能以“手动加一条例行任务”交差。
