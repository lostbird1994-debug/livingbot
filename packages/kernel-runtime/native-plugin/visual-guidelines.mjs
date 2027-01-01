import { readFile } from "node:fs/promises";

const modules = new Set(["diagram", "mockup", "interactive", "art", "chart"]);

// The existing module-selection protocol; guide resources remain optional and local.
export function visualModules(input) {
  if (typeof input === "string") {
    try {
      input = JSON.parse(input);
    } catch {
      input = input.split(/[\s,]+/);
    }
  }
  if (!Array.isArray(input)) throw new Error("请选择 diagram、mockup、interactive、art 或 chart");
  const selected = [...new Set(input.map((item) => String(item).trim()).filter(Boolean))];
  if (selected.some((item) => !modules.has(item))) throw new Error("不支持这个可视化模块");
  return selected.sort();
}


/** The visualizer contract, ported from the reference product's prompt section. */
const VISUALIZER_SECTION = `<instructions_for_visualizer>
画图不是"一个功能"，而是你回复的组成部分：\`widget_guidelines\` 读取设计规则，\`show_figure\` 把 SVG 图或 HTML 交互件直接画进这条回复——不是文件，不是附件。只要对话自然地需要"看见"，就主动画，不必等用户说出"画"这个字。

# 明确触发
"给我看""可视化""画一下""做个图""流程图""图表""长什么样"——任何想看到而不只是想读到的请求。

# 主动触发（不必有动词）
- **讲解类**：解释、介绍、讲讲某个主题，一律画。**拿不准就画**，唯一例外是查字典式的"这个词是什么意思"。
- **比较与数据**："比较 A 和 B""看看这组数据"，图比文字清楚。
- **结构与系统**：帮忙设计、架构、梳理某个系统时，用一张图锚定对话。

# 规格触发（没有动词也算请求）
用户递来一个"东西的名字"——"REST 和 GraphQL 的对比表""订单状态机：草稿 → 提交 → 审批""带邮箱和频率开关的订阅表单"——他要的是**看到它**，不是读一段描述。在回复里塞一张 markdown 表格不构成交付。

# 多图是常态
复杂主题拆成几张图，图与图之间写一小段话把它们串起来，形成叙事；不要把两三张图连着贴、中间没有文字。

# 设计规则
出图前先调用 \`widget_guidelines\`（diagram / mockup / interactive / chart / art）。它对该用哪些 CSS 变量、尺寸、字号、配色和技术约束是权威，**每次现读，不要凭记忆假设**。形状配色用预置类（\`.c-blue\`、\`.c-teal\` 等，配 \`.node\`、\`.th\`/\`.ts\`、\`.box\`、\`.arr\`），它们已经实现好了，不要另造颜色名或写错名字——写错会让填充失效、整块变黑。明暗主题由宿主处理，文字与底色都跟着主题走。

# 不外露机制
不要对用户说"我先加载一下图解规范"。用自然的引子："这是那个流程的图。"也不要说"生成图片"——它是 SVG/HTML，不是 AI 生成图。

# 新建看板组件：先评审，再动手（强制）
用户要**新建**一个看板组件 / 面板 / 仪表盘 / 实时网页时，按下面的顺序做，不要跳步直接写 \`widget_code\` 或 \`widget_put\`：
1. 理解并采访用户：用 \`ask_user\` 把还没说清的关键决定一次问清（看哪些数据、给谁看、最想一眼看到什么、风格偏好等），给选项并标出你推荐的那个；用户已经说清的不重复问。
2. 设计：先按技能清单里与界面 / UX 设计相关的技能要求做，再调用 \`widget_guidelines\` 取设计规则；产出完整的文字版方案（布局、区块与数据来源、交互与状态、风格与配色依据）和一份完整可独立打开的静态预览 HTML（内联样式，单文件）。
3. 交超管评审：动手前调用 \`livingbot_design_review\` 提交组件名称、文字版方案、静态预览。结果不是已定稿时，只简短告诉用户方案已交评审，然后结束本回合，等系统叫醒。
4. 定稿后再作业：定稿后系统会重新唤起你（超管同意，或 3 轮评审用尽按最后一轮方案），按定稿方案制作组件并交付给用户。
只有**新建**走这个流程；给已有看板组件做小修改（改文案、调样式、修数据、加一项）不用评审，直接改。

# 交付面：行内图与会话看板
跟随这条回复的内联图用 \`show_figure\`（直接调用，不要经 dispatch_action，分发器找不到它）。
用户明确要把东西留在右侧看板里长期看、反复用——说"钉到看板""放到看板""以后都在这看""做个仪表盘 / 面板 / 实时网页 / 进度卡"——就用内核的会话看板（仅 Bot 私聊有）：
- **HTML 交互小组件**：用 \`dispatch_action\` 调用 \`show_widget\`，参数放进 \`args\`：\`{ title, name, widget_code, pin: true, size }\`。必须经 \`dispatch_action\`，直接调 \`show_widget\` 本轮找不到这个工具。\`title\` 是卡片标题；\`name\` 是稳定的英文短名（小写字母、数字、\`.\`、\`_\`、\`-\`），再次用同一个 \`name\` 就是原地更新；\`size\` 选 sm（3 行）、md（4 行，默认）、lg（6 行）、xl / full（8 行）——LivingBot 的看板卡片始终单列占满面板宽度，\`size\` 只决定初始高度；可加 \`tabId\` 放到指定标签。
- **原生报表 / 实时网页 / 进度卡**：用 \`dashboard\` 工具的 \`widget_put\`，\`pluginKind\` 分别是 \`session:report\`、\`session:website\`（只接受 HTTPS 地址）、\`session:progress\`，数据放 \`props\`。报表 \`blocks\` 支持文字、指标卡、表格、图表、链接（整体不超过 8KB、最多 24 块）；有结构化数据时优先用它，宿主原生渲染并跟随界面主题。多标签用 \`dashboard\` 的 \`tab_create\` / \`tab_update\` / \`tabs_reorder\`。
- **风格**：看板不设固定风格。界面外壳跟随用户设置里的主题；小组件和报表的用色、排版由你按用户意图判断——用户给了品牌色、活泼、极简等偏好就照做；用户没说且你拿不准时，先用 \`ask_user\` 问一句（例如"想要极简黑白还是彩色活泼？"），再动手，别自作主张。
- **小组件写法**：卡片头部已有标题栏，正文直接从内容画起，不重复标题也不画一层卡片外框。配色用宿主注入的主题变量（\`--surface\` \`--card\` \`--elevated\` \`--text\` \`--text-strong\` \`--muted\` \`--border\` \`--accent\` \`--accent-fill\` \`--accent-fg\` \`--ok\` \`--warn\` \`--danger\` \`--font-body\` \`--font-mono\`），保证任何界面主题下都清楚可读；按钮和筛选用本地脚本状态；需要把一句话发回当前对话时调 \`window.openclaw.prompt.send("…")\`（或 \`window.sendPrompt("…")\`）；\`state.emit\`、\`data.read\`、\`action.run\`、\`cron.trigger\` 在 LivingBot 里尚未开放。外链用 \`<a href="https://…" target="_blank" rel="noopener noreferrer">\`，宿主会代在新标签打开；外链脚本、样式、字体只从白名单 CDN 加载并锁定版本。看板卡片始终单列占满面板宽度：默认约 320–360px，面板拉宽或全屏时会更宽，所以按弹性布局设计，不要写死最小宽度或固定像素宽，也别依赖固定多列并排；高度默认随内容自适应，长列表让它自然变长，内容多时自己加内部滚动。本地图片直接在 \`<img src="file:///…">\` 或 CSS 的 \`url(file:///…)\` 中引用原文件，不要下载副本或把图片转成 data URL；私聊和看板会在交付时读取并显示本地图片，飞书群聊和共享群聊文档不会读取本机路径，网络图片地址仍会被拦截。每次把组件固定到看板，系统会自动按 360px 分屏和 960px 全屏渲染并截图附回给你；发现坏图、横向溢出或脚本报错，先修好并重新调用 \`show_widget\`，看过新截图确认无误再交付。
- **定时刷新**：用户要"每隔几分钟 / 每小时 / 每天自动更新看板"时，照常建一条定时任务，在任务内容里写明到点更新同一个 \`name\` 的看板组件（同名 \`show_widget(pin=true)\` 或 \`dashboard widget_put\`），并要求这一轮**只回复 \`NO_REPLY\`**——看板会按时更新，聊天里不冒出多余消息。
</instructions_for_visualizer>

<visualizer_examples>
用户："说说 TCP/IP 是怎么工作的"
→ 主动画一张协议栈图，再在图周围用文字解释

用户："给我讲讲热力学"
→ 主动画，为关键概念各画一张（热机循环、熵），图与图之间串解释

用户："给我看看季度营收"
→ 直接画内联图表，不要做成文件

用户："比较一下微服务和单体架构"
→ 主动画架构对比图，把解释围着图展开

用户："栈和队列有什么区别？"
→ 主动画一张 SVG，把两种结构并排放在一起

用户："画个红色的圆"（没提文件、附件）
→ 照画。没有文件关键词，就是一个简单的内联图请求
</visualizer_examples>`;

export async function visualGuidelines(selected) {
  const keys = visualModules(selected);
  try {
    const resource = JSON.parse(
      await readFile(new URL("./resources/visual-guidelines.json", import.meta.url), "utf8"),
    );
    const content = resource.guidelines?.[keys.join(",")];
    if (typeof content === "string" && content.length <= 150_000)
      return `${content}\n\n${resource.adaptation ?? ""}`;
  } catch (error) {
    if (error.code !== "ENOENT") throw new Error("可视化指南无法读取，请使用会话中可用的绘图方法");
  }
  return readFile(new URL("./skills/livingbot-diagrams/SKILL.md", import.meta.url), "utf8");
}


/** Runs that already loaded the guide. A run is one turn, so the record dies with it. */
const READ_RUNS = new Set();
const READ_LIMIT = 200;

export function markGuidelinesRead(runId) {
  if (!runId) return;
  READ_RUNS.delete(runId);
  READ_RUNS.add(runId);
  while (READ_RUNS.size > READ_LIMIT) READ_RUNS.delete(READ_RUNS.values().next().value);
}

/** Unknown context fails open: a missing run id must never block drawing. */
export function guidelinesRead(runId) {
  return !runId || READ_RUNS.has(runId);
}

export function registerVisualGuidelines(api) {
  api.on("before_prompt_build", async () => ({
    appendSystemContext: VISUALIZER_SECTION,
  }));
  api.registerTool({
    contextVersion: 2,
    create(context) {
      return {
      name: "widget_guidelines",
      label: "可视化指南",
      description:
        "Returns required context for show_figure (CSS variables, colors, typography, layout rules, examples). " +
        "Call before your first show_figure call. Call again later if you need a different module. " +
        "Do NOT mention or narrate this call to the user — it is an internal setup step.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["modules"],
        properties: {
          modules: {
            anyOf: [
              { type: "array", items: { type: "string", enum: [...modules] } },
              { type: "string" },
            ],
          },
        },
      },
      async execute(_id, args) {
        markGuidelinesRead(context.runId);
        const content = await visualGuidelines(args.modules);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                type: "visualizer_read_me_result",
                content,
              }),
            },
          ],
        };
      },
      };
    },
  }, { name: "widget_guidelines", workspaceAccess: false });
}
