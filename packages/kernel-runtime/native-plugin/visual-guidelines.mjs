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

export function registerVisualGuidelines(api) {
  api.on("before_prompt_build", async () => ({
    appendSystemContext:
      "LivingBot 可视化选择：当用户要求介绍、讲解或理解一个主题，或问题涉及多步骤流程、条件分支、系统架构、角色协作或数据关系时，先判断图示是否比纯文字更清楚。需要跟随当前回复展示的解释性图示时，先读取 widget_guidelines，再用 show_figure：它返回一段围栏，把那段原样放进回复即可，图会随聊天主题配色。只有用户明确要求长期保留的仪表盘或网页时，才用内核的 show_widget（pin=true）。简单事实、用户要求纯文本，或图示不会增加理解时，不要硬画。复杂内容拆成易读的小图，并在图前后用简短文字说明。图示只交付实际渲染的结果，未渲染的源码不是图；不要向用户叙述调用工具或加载规范等内部过程。",
  }));
  api.registerTool(
    {
      name: "widget_guidelines",
      label: "可视化指南",
      description:
        "Read the full design, theme, layout and interaction guidance before creating inline diagrams or widgets. Choose diagram, mockup, interactive, chart or art, or combine them. Read-only; no files are changed and no execution authority is granted.",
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
    },
    { name: "widget_guidelines", workspaceAccess: false },
  );
}
