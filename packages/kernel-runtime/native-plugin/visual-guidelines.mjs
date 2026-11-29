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

# 交付面
跟随这条回复的内联图用 \`show_figure\`（直接调用，不要经 dispatch_action，分发器找不到它）。只有用户明确要"长期保留的面板/看板/网页"时才用内核的 \`show_widget\`（pin=true）。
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
