import type { MapNode, OrganizeDraft, WarehouseSource } from "./types.ts";

const SOURCE_KIND_LABEL: Record<string, string> = {
  local_dir: "本地文件夹",
  files: "文件集",
  feishu_bitable: "飞书多维表格",
  feishu_doc: "飞书文档",
  web: "网页",
  miaoda: "妙搭应用",
  project: "本机项目",
};

function countLabel(nodes: MapNode[]): string {
  const folders = nodes.filter((node) => node.kind === "folder").length;
  const files = nodes.length - folders;
  return folders ? `${folders} 个目录、${files} 个文件` : `${files} 项`;
}

/**
 * A compact top-level outline so the curator knows where to look before calling
 * warehouse_map itself. Bounded: large sources only show their first branches.
 */
export function structureOverview(nodes: MapNode[], limit = 70): string {
  if (!nodes.length) return "（地图是空的）";
  const lines: string[] = [];
  const roots = nodes.filter((node) => !node.parent);
  const trunk = roots.length > 24 ? roots.slice(0, 24) : roots;
  for (const node of trunk) {
    if (lines.length >= limit) break;
    if (node.kind !== "folder" && node.kind !== "table") {
      lines.push(`- ${node.path}（${node.kind}）`);
      continue;
    }
    const prefix = node.kind === "folder" ? node.path : node.path;
    const inside =
      node.kind === "folder"
        ? nodes.filter((entry) => entry.path.startsWith(prefix) && entry.path !== prefix)
        : [];
    const direct = nodes.filter((entry) => entry.parent === node.path).slice(0, 4);
    const names = direct.map((entry) => entry.title).join("、");
    lines.push(
      `- ${node.title}（${node.path}）：${inside.length ? countLabel(inside) : "空"}${names ? `，里面有 ${names}${direct.length < nodes.filter((entry) => entry.parent === node.path).length ? "…" : ""}` : ""}`,
    );
  }
  if (roots.length > trunk.length)
    lines.push(`- …还有 ${roots.length - trunk.length} 项没列出，用 warehouse_map 看`);
  return lines.join("\n");
}

function statsText(source: WarehouseSource): string {
  const stats = source.stats ?? {};
  const parts: string[] = [];
  if (typeof stats.folders === "number") parts.push(`${stats.folders} 个文件夹`);
  if (typeof stats.files === "number") parts.push(`${stats.files} 个文件`);
  if (typeof stats.bytes === "number") {
    const mb = stats.bytes / 1024 / 1024;
    parts.push(
      mb >= 1 ? `约 ${mb.toFixed(1)} MB` : `约 ${Math.max(1, Math.round(stats.bytes / 1024))} KB`,
    );
  }
  if (typeof stats.tables === "number") parts.push(`${stats.tables} 张表`);
  if (typeof stats.rows === "number") parts.push(`${stats.rows} 行`);
  if (typeof stats.headings === "number") parts.push(`${stats.headings} 个章节`);
  if (typeof stats.links === "number") parts.push(`${stats.links} 个链接`);
  return parts.join("、") || "还没统计";
}

function trimGuide(text: string, limit = 1200): string {
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

export type ExplorePromptInput = {
  source: WarehouseSource;
  nodes: MapNode[];
  active?: OrganizeDraft;
  /** Other sources the person explicitly chose to compare against; absent means none. */
  compare: Array<{ id: string; title: string; kind: string; pitch: string; guide: string }>;
};

/**
 * The task message for a deep explore. Goal-oriented: the Bot reads this one source
 * thoroughly, asks the person only when an answer would change the guide, and submits a
 * better guide. Nothing here enumerates a fixed checklist of questions.
 */
export function buildExplorePrompt(input: ExplorePromptInput): string {
  const { source, nodes, active, compare } = input;
  const kind = SOURCE_KIND_LABEL[source.kind] ?? source.kind;
  const lines: string[] = [
    "请深度探索资料仓库里的一个来源，把它的说明书（guide）写得更完整、准确、好用。",
    "",
    "你是负责整理资料仓库的 Bot。这次的目标是把这一份资料的说明书写透：它是什么、范围与口径、怎么组织、别人怎么用。最终产物只有一份更好的说明书（以及可选的新标题、标签、一句话定位、重点标注），不是给用户出体检报告，也不要单独整理问答记录。",
    "",
    "## 要探索的来源",
    `- id：${source.id}`,
    `- 名字：${source.name}`,
    `- 类型：${kind}`,
    `- 位置：${source.locator}`,
    `- 体量：${statsText(source)}`,
    "",
    "## 当前说明书（用户写的备注和之前的整理都在这里）",
    active?.guide?.trim() || "（还没有说明，空白）",
    ...(active?.title ? ["", `当前标题：${active.title}`] : []),
    ...(active?.tags?.length ? [`当前标签：${active.tags.join("、")}`] : []),
    ...(active?.pitch ? [`当前一句话定位：${active.pitch}`] : []),
    "",
    "## 结构概览（只列了前两层的一部分，完整结构用工具查看）",
    structureOverview(nodes),
    "",
    "## 怎么探索",
    "1. 先读懂当前说明书和里面的用户备注，想清楚这份资料是做什么的、谁会用、哪些地方说不清或可能不准。",
    `2. 用仓库工具系统地看这份资料，不要只抽样一两个文件就下结论：先用 warehouse_map（source 填「${source.id}」）看全貌，重点目录用 warehouse_sample 抽样；需要看原文时用 warehouse_open / warehouse_read 只读需要的内容（不要用 exec 整目录乱翻）。`,
    "3. 边看边核对：把文件里真实的组织方式、数据口径、事实和当前说明书逐项对照。发现对不上、互相冲突、缺失关键含义，或者用户备注里的背景需要确认时——凡是只看文件无法判断、又会影响说明书内容的问题，就向用户提问。",
    "4. 向用户提问用 ask_user 工具，规则：",
    "   - 一次只问一个最关键的阻塞问题（questions 里只放 1 题），等用户回答后再决定下一题问什么、还要不要继续问；绝对不要一次堆好几个问题。提问总数没有上限，但只在答案真的会改变说明书时才问。",
    "   - 每个问题给 2~4 个选项，把最可能正确的选项放第一个；用户永远可以选「其他」自己补充。问题用用户听得懂的大白话，别堆内部文件名和术语；必要时用一句话交代背景。",
    "   - 能从文件里自己查到的不要问。用户跳过、没回答或超时，就按你最有把握的判断继续，并在说明书里注明这是假设；不要重复追问同一个问题。",
    "   - 每次提问把 timeoutSeconds 设得宽一些（比如 3600，至少 900），给用户留出思考时间。",
    "5. 把用户的回答消化进说明书里：该确认的口径、背景、使用约定直接写清楚，不保留问答形式。用户说的事实和资料原文冲突时，按用户定的口径写，并在说明书里注明冲突。",
    "6. 全部看完、该问的问完后，必须调用一次 warehouse_propose 提交结果（只提交一次，提交前定稿）：",
    `   - source：「${source.id}」`,
    "   - guide：完整的 Markdown 说明书（不是只写改动片段）。沿用原有结构并补全：内容是什么（范围、来源和口径）、怎么组织、怎么用；写长期成立的描述，不抄会过期的具体数据。",
    "   - title / tags / pitch / highlights：可选，如果你觉得确有必要更新再填；不填就保持现状。highlights 里 path 必须是地图里存在的路径。",
    "   - 不要提交 bots / botIds，这次探索不改变授权给哪些 Bot。",
  ];
  if (compare.length) {
    lines.push(
      "",
      "## 要和这些资料对照",
      "用户希望你把这一份和下面这些资料对比着看（只读对照，不要修改它们，最后也只提交这一份的说明书）：",
      ...compare.flatMap((other) => [
        "",
        `### 「${other.title}」（${other.id}，${SOURCE_KIND_LABEL[other.kind] ?? other.kind}）`,
        ...(other.pitch ? [`一句话定位：${other.pitch}`] : []),
        "说明书：",
        trimGuide(other.guide, 4000) || "（还没有说明书）",
      ]),
      "",
      "对照时重点看口径、范围、事实是否一致：有冲突或互补的地方，要么在说明书里写清两边各自的口径和差异，要么在影响使用时用 ask_user 请用户定夺。不要改动这些被对比的资料。",
    );
  } else {
    lines.push(
      "",
      "## 只看这一份",
      "这次用户没有要求对比其他资料：只深挖这一份来源，不要去读、引用或改动仓库里其他来源的资料。",
    );
  }
  lines.push(
    "",
    "## 边界",
    "- 只读这份资料，不改原件，不删除或移动来源；只通过 ask_user 和用户交流，不要另外给用户发消息。",
    "- 只提交这一份来源的探索结果，不要改其他来源。",
    "- 提交成功后，简短地向用户汇报：重点看了什么、向用户确认了哪些问题、说明书主要改进了哪里，并说明结果在卡片上等用户决定是否采用。不要只回一句「已提交」，也不要把整篇说明书复述一遍。",
  );
  return lines.join("\n");
}

export type OrganizePromptInput = {
  source: WarehouseSource;
  nodes: MapNode[];
  active?: OrganizeDraft;
  reason: "new" | "changed" | "manual" | "feedback";
  feedback?: string;
  bots: Array<{ id: string; name: string }>;
};

/** The task message sent to the curator Bot. The Bot explores first, then submits one proposal. */
export function buildOrganizePrompt(input: OrganizePromptInput): string {
  const { source, nodes, active, reason, feedback, bots } = input;
  const kind = SOURCE_KIND_LABEL[source.kind] ?? source.kind;
  const why =
    reason === "changed"
      ? "这个来源的目录结构变了（有新增、删除、改名或移动），需要重新看一遍。"
      : reason === "feedback"
        ? "用户对上一版整理了意见，需要按意见重看并给出新版。"
        : reason === "manual"
          ? "用户请你现在整理这个来源。"
          : "这是一个还没整理的来源，请你从头整理一遍。";
  const botList = bots.length
    ? bots
        .slice(0, 30)
        .map((bot) => `「${bot.name}」`)
        .join("、")
    : "（还没有可用的 Bot）";

  const lines: string[] = [
    `请整理资料仓库里的一个来源。你是负责整理资料仓库的 Bot，自行探索后直接给出结论，不要向用户提问。`,
    "",
    why,
    "",
    `来源：${source.name}`,
    `- id：${source.id}`,
    `- 类型：${kind}`,
    `- 位置：${source.locator}`,
    `- 体量：${statsText(source)}`,
    "",
    "## 结构概览（只列了前两层的一部分，完整结构用工具查看）",
    structureOverview(nodes),
    "",
    "## 怎么做",
    `1. 用 warehouse_map 看结构：source 填「${source.id}」，可以带 path（如 "docs/"）、depth（1~4）、q（关键字搜名字）。地图很大或被截断时，先用 q 搜关键字确认某个目录在不在，不要只凭结构概览猜。`,
    `2. 每个重点目录用 warehouse_sample 抽样读 1~3 个代表文件：source 填「${source.id}」，path 填目录路径（目录以 / 结尾，根目录留空）。不必读完全部文件；需要看原文时少量抽样即可，不要用 exec 逐个翻目录。`,
    "3. 自己判断：这是什么、怎么组织、别人怎么用、要读懂它先看哪几处。",
    "4. 最后必须调用一次 warehouse_propose 提交结果（只提交一次，提交前把所有字段定稿）。所有字段都只写长期成立的描述——换一批数据、过一段时间再看仍然正确；数据层面会变的具体情况不写，改成说清去哪里看、怎么看：",
    `   - source：「${source.id}」`,
    "   - title：卡片和列表上显示的新标题，一眼看懂这是什么资料（比如「燧弘存货看板」），不要用网址、域名或文件夹名；20 字以内。",
    "   - tags：3~5 个短标签（字符串数组），用来分类和搜索，比如「财务」「看板」「存货」；写长期成立的类别词，不写只在某批数据里出现的名字或数字。",
    "   - pitch：一句话说清这是什么，给用户扫一眼就懂，40 字以内，不要重复标题。",
    "   - guide：一份写给以后来用这份资料的人和 Bot 的说明书（Markdown），分三部分：内容是什么（这份资料的范围、来源和口径，不是它的具体数据）、结构怎么组织、别人怎么用（写清具体入口文件和典型用法）。它讲的是这份资料本身——怎么理解、去哪找、怎么用，不是把里面的内容再摘要一遍。目录、文件、表、字段、页签、入口这类结构照实写；写完逐句过一遍：这句换一批数据还成立吗？不成立就删掉，或改写成去哪里看、怎么看。",
    '   - highlights：数组 [{"path": "目录/或文件路径", "note": "这一块是干什么的"}]，只选内容主体（3~6 项最合适）；路径必须是地图里存在的真实路径，文件夹结尾带 /。',
    "   - bots：建议给哪些 Bot 用，从候选里选名字（字符串数组），拿不准就填 []。超级管理员不需要授权（它本来就能读全部资料），不要写进这个列表。",
    "",
    `候选 Bot：${botList}`,
  ];
  if (source.kind === "miaoda") {
    lines.push(
      "",
      "## 这是妙搭应用",
      "- 资料仓库读不到它的目录（地图是空的），页面要登录飞书才能打开。",
      `- 用浏览器打开 ${source.locator}，弄清这个页面是做什么的、有哪些入口和功能区、怎么查、页面上写明的口径是什么；打不开或要登录，就如实写明看不了，不要猜。`,
      "- 说明书照上面的要求写：写这个应用的用途、入口和口径，页面此刻显示的内容不抄进去。",
      "- highlights 保持 []（地图里没有路径）。",
    );
  }
  if (active) {
    lines.push(
      "",
      "## 现在已经生效的内容（只作参照和承接，别照搬）",
      ...(active.title ? [`标题：${active.title}`] : []),
      ...(active.tags?.length ? [`标签：${active.tags.join("、")}`] : []),
      `一句话定位：${active.pitch || "（还没写）"}`,
      active.guideOnly
        ? "现在的说明书是用户自己写的备注（还没经你整理过）："
        : "现在的说明书全文：",
      active.guide.trim() || "（空）",
      active.guideOnly
        ? "用户备注里写下的背景、口径和用法请认真读进去并保留下来；重看后可以补充和改写得更清楚，但不要丢掉用户说的信息。"
        : "旧版里如果有会随数据过期、或复述具体内容的句子，按上面的要求删掉或改写，不要沿用。但用户在旧版里写下的口径、结论和约定不要静默删除——确实需要改，要在新版里写明新的口径。已有的标题和标签可以沿用，除非重看后确实有更合适的。",
    );
    if (reason === "changed") {
      lines.push(
        "",
        "如果重看后结论没有变化，也请照常调用一次 warehouse_propose 提交相同的内容（旧版不符合上面要求的地方顺便改掉），这样这次结构变化就算看过了。",
      );
    }
  }
  if (feedback?.trim()) {
    lines.push("", "## 用户留言", feedback.trim());
  }
  lines.push(
    "",
    "## 边界",
    "- 只读资料和提交上面的整理结果；不要删除、移动来源，不要改来源路径，不要给用户发消息。",
    "- 不要修改用户的文件，只读。",
    "- 授权给某个 Bot 后，这份来源的全部目录和文件都对它开放；不需要挑出哪些该隐藏，也不要向用户提这类建议。",
    "- 提交成功后，在回复里用几句话向用户汇报你这一次做的工作：整理了哪个来源、起了什么标题、打了哪些标签、一句话定位是什么、看了哪几块重点、说明书写了哪些要点，最后说一句等用户在卡片上确认。不要只回一句「已提交」，也不要把整篇说明书复述一遍。",
  );
  return lines.join("\n");
}
