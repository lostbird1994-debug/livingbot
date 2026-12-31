/**
 * 资料仓库 tools: the Bot lists its permitted sources, reads a source's skeleton map,
 * and asks where an original lives. Visibility is decided by the workbench on every call
 * from the source's granted bots — this module only forwards the call.
 */
export function registerWarehouse(api, target, token) {
  const endpoint = new URL("/api/kernel/warehouse", target);
  const call = async (toolCallId, context, body, signal) => {
    const response = await fetch(endpoint, {
      method: "POST",
      redirect: "error",
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(15_000)])
        : AbortSignal.timeout(15_000),
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({
        ...body,
        toolCallId,
        agentId: context.agentId,
        sessionKey: context.sessionKey,
        runId: context.runId,
      }),
    });
    const result = await response.json().catch(() => ({}));
    context.assertInvocationCurrent();
    if (!response.ok) throw new Error(result.error ?? "资料仓库操作失败");
    return result;
  };

  const tools = [
    {
      operation: "list",
      name: "warehouse_list",
      label: "资料仓库清单",
      description:
        "列出这个 Bot 已获授权使用的资料仓库来源：名字、类型（文件夹/文件集/飞书表格/飞书文档/网页/本机项目）、位置、体量、上次刷新时间，以及说明书的开头摘要（guideBrief）和字数（guideChars）。找用户的资料、文档、表格或本机项目时先调这个；需要完整说明书时用 warehouse_guide 读全文，再看地图定位。",
      parameters: { type: "object", additionalProperties: false, properties: {} },
    },
    {
      operation: "guide",
      name: "warehouse_guide",
      label: "读说明书全文",
      description:
        "读某个来源的完整说明书（guide）：这份资料是什么、范围与口径、怎么组织、怎么用，也包含用户自己写的说明和备注。warehouse_list 每条只带开头摘要（guideBrief）和字数，需要完整内容时调用这个，不要凭空猜或让用户重发。",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["source"],
        properties: {
          source: { type: "string", description: "来源的 id 或名字（warehouse_list 返回的 id）。" },
        },
      },
    },
    {
      operation: "map",
      name: "warehouse_map",
      label: "看资料地图",
      description:
        "看某个来源的目录骨架（L0）与已有的一句话说明（L1），可按路径或关键字收窄。先用它定位到具体目录/文件/表，本地/网页来源再 open，飞书来源再 read；不要一次把整个文件夹或整张表读进来。",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["source"],
        properties: {
          source: { type: "string", description: "来源的 id 或名字（warehouse_list 返回的 id）。" },
          path: { type: "string", description: "只看这个目录/表格节点下面（可选）。" },
          q: { type: "string", description: "按关键字过滤标题或路径（可选）。" },
          depth: { type: "integer", minimum: 1, maximum: 4, description: "往下看几层，默认 2。" },
        },
      },
    },
    {
      operation: "open",
      name: "warehouse_open",
      label: "定位资料原件",
      description:
        "拿到某个节点的原件位置：本地绝对路径，或网页链接；返回 how=local 时用你自己的文件能力读，how=web 时用网页能力打开。飞书来源不要用它读正文，改用 warehouse_read。只取你要的部分。",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["source", "ref"],
        properties: {
          source: { type: "string", description: "来源的 id 或名字。" },
          ref: { type: "string", description: "地图里的 path（表格用 表名 或 表名.字段）。" },
        },
      },
    },
    {
      operation: "read",
      name: "warehouse_read",
      label: "读资料正文",
      description:
        "读飞书来源（飞书表格/飞书文档/知识库）的正文：表格按表名返回字段和记录（默认 50 条，可用 fields 选字段，cursor 翻页）；文档返回标题和纯文本（单次约 1.5 万字，用 nextCursor 继续）。读飞书资料只能用这个，不要用你自己的飞书工具、浏览器或 exec 去读。本地/网页/项目来源仍用 warehouse_open。",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["source"],
        properties: {
          source: { type: "string", description: "来源的 id 或名字。" },
          ref: {
            type: "string",
            description:
              "地图里的节点 path：表格填表名（或 表名.字段 表示默认只看该字段）；文档可填某个标题节点，不填读全文。",
          },
          fields: {
            type: "array",
            items: { type: "string" },
            description: "表格要读的字段名（可选；默认全部）。",
          },
          limit: {
            type: "integer",
            minimum: 1,
            maximum: 200,
            description: "表格一次最多读多少条记录，默认 50。",
          },
          cursor: {
            type: "string",
            description: "上次返回的 nextCursor，翻下一页（可选）。",
          },
        },
      },
    },
    {
      operation: "sample",
      name: "warehouse_sample",
      label: "抽样读资料",
      description:
        "整理资料仓库时用：列出某个目录的直接子项，并抽取其中 1~3 个代表文件的短摘录。每看一个重点目录前先抽样，不要整目录读完。仅负责整理仓库的 Bot 可用。",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["source"],
        properties: {
          source: { type: "string", description: "来源的 id 或名字。" },
          path: { type: "string", description: "要看的目录路径（文件夹以 / 结尾；根目录留空）。" },
        },
      },
    },
    {
      operation: "propose",
      name: "warehouse_propose",
      label: "提交整理结果",
      description:
        "整理或深度探索资料仓库的最后一步：把结论提交给用户确认。整理时填 title（卡片新标题）、tags（3~5 个短标签）、pitch（一句话定位，40 字内）、guide（Markdown 说明书：内容/结构/怎么用）、highlights（重点路径与说明）、bots（建议授权的 Bot 名字）；深度探索时只需 source 和完整的新 guide，title/tags/pitch/highlights 确实要改才填，不要填 bots。仅负责整理仓库的 Bot 可用。",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["source", "guide"],
        properties: {
          source: { type: "string", description: "来源的 id 或名字。" },
          title: {
            type: "string",
            description:
              "卡片和列表上显示的新标题（20 字以内）：一眼看懂这是什么资料，不要用网址、域名或文件夹名。",
          },
          tags: {
            type: "array",
            items: { type: "string" },
            description:
              "3~5 个短标签（如 财务、看板、存货），用于分类和搜索；只写长期成立的类别词。",
          },
          pitch: { type: "string", description: "一句话说清这是什么（40 字以内）。" },
          guide: {
            type: "string",
            description:
              "Markdown 说明书：这份资料的范围、来源和口径，结构怎么组织、怎么用。只写长期成立的描述，不抄会过期的具体数据。",
          },
          highlights: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["path", "note"],
              properties: {
                path: { type: "string" },
                note: { type: "string" },
              },
            },
            description: "重点目录/文件说明，path 必须是地图里存在的路径。",
          },
          bots: {
            type: "array",
            items: { type: "string" },
            description: "建议给哪些 Bot 用（Bot 名字）。",
          },
        },
      },
    },
  ];

  for (const tool of tools) {
    api.registerTool(
      {
        contextVersion: 2,
        create(context) {
          if (!context.agentId || !context.sessionKey || !context.runId) return null;
          return {
            name: tool.name,
            label: tool.label,
            description: tool.description,
            parameters: tool.parameters,
            async execute(toolCallId, args, signal) {
              context.assertInvocationCurrent();
              const result = await call(
                toolCallId,
                context,
                { ...args, operation: tool.operation },
                signal,
              );
              // Tool details stay a compact summary: full text/records are only in the
              // model-facing content, never duplicated into the transcript metadata.
              let details = result;
              if (tool.operation === "read") {
                if (Array.isArray(result.records)) {
                  const { records, ...rest } = result;
                  details = { ...rest, count: records.length };
                } else if (typeof result.text === "string") {
                  const { text, ...rest } = result;
                  details = { ...rest, chars: text.length };
                }
              }
              return { content: [{ type: "text", text: JSON.stringify(result) }], details };
            },
          };
        },
      },
      { name: tool.name, workspaceAccess: false },
    );
  }
}
