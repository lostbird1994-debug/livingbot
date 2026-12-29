import type { ContextSourceRef } from "../../../packages/workbench/src/contracts.ts";
import type {
  WarehouseService,
  WarehouseSource,
} from "../../../packages/workbench/src/warehouse/index.ts";

const KIND_LABEL: Record<string, string> = {
  local_dir: "文件夹",
  files: "文件集",
  project: "本机项目",
  feishu_bitable: "飞书表格",
  feishu_doc: "飞书文档",
  web: "网页",
  miaoda: "妙搭应用",
};

/** Where the source lives, as a person would point at it. */
function sourcePlace(source: WarehouseSource): string {
  if (source.kind === "files") return (source.paths ?? [source.locator]).join("、");
  return source.locator;
}

/**
 * Granting a picked source to the Bot is what "选择即授权" means: a message sent with a
 * source makes it readable by that Bot from now on, even though the pick only applies to
 * this one turn. Returns the ids that actually exist in the warehouse.
 */
export async function grantContextSources(
  warehouse: WarehouseService | undefined,
  botId: string | undefined,
  sourceIds: readonly string[] | undefined,
): Promise<string[]> {
  if (!warehouse || !botId || !sourceIds?.length) return [];
  const byId = new Map(warehouse.listSources().map((source) => [source.id, source]));
  const valid = [...new Set(sourceIds)].filter((id) => byId.has(id));
  for (const id of valid) {
    const source = byId.get(id)!;
    if (source.botIds.includes(botId)) continue;
    await warehouse.updateSource(id, { botIds: [...source.botIds, botId] });
  }
  return valid;
}

/** The sources named by one message's composer picks, in order, skipping removed ones. */
export function contextSourcesForIds(
  warehouse: WarehouseService | undefined,
  sourceIds: readonly string[] | undefined,
): WarehouseSource[] {
  if (!warehouse || !sourceIds?.length) return [];
  const byId = new Map(warehouse.listSources().map((source) => [source.id, source]));
  return sourceIds.flatMap((id) => {
    const source = byId.get(id);
    return source ? [source] : [];
  });
}

/**
 * The composer picks a message carries, captured by value (id, title, kind) when it is sent:
 * the bubble must still name a source after it is renamed or removed from the warehouse.
 */
export function contextSourceRefs(
  warehouse: WarehouseService | undefined,
  sourceIds: readonly string[] | undefined,
): ContextSourceRef[] {
  const seen = new Set<string>();
  return contextSourcesForIds(warehouse, sourceIds).flatMap((source) => {
    if (seen.has(source.id)) return [];
    seen.add(source.id);
    const active = warehouse?.organizeOf(source.id).active;
    const title = active?.title?.trim() || source.name || source.locator;
    return [{ id: source.id, title, kind: String(source.kind) }];
  });
}

/** How many granted sources the per-turn list names before falling back to warehouse_list. */
const MAX_LISTED_SOURCES = 12;

/**
 * Per-turn list of the 资料仓库 sources already granted to this Bot. It rides in the resident
 * context so the model knows what it may look in before choosing a first step, instead of
 * spending a warehouse_list call just to find out. Empty when nothing is granted: the static
 * prompt then says the Bot has a warehouse but needs the user to grant a source first.
 */
export function authorizedSourcesGuidance(
  warehouse: WarehouseService | undefined,
  botId: string | undefined,
): string {
  if (!warehouse || !botId) return "";
  const sources = warehouse.visibleSourcesForBot(botId);
  if (!sources.length) return "";
  const listed = sources.slice(0, MAX_LISTED_SOURCES).map((source) => {
    const title = String(source.title ?? "").trim() || String(source.name ?? "");
    const kind = KIND_LABEL[String(source.kind)] ?? String(source.kind ?? "");
    return `- 《${title}》（${kind}）`;
  });
  const rest = sources.length - listed.length;
  return [
    `当前授权给你的资料仓库来源（共 ${sources.length} 个）：`,
    ...listed,
    ...(rest > 0 ? [`另外 ${rest} 个未列出，用 warehouse_list 看完整清单。`] : []),
    "需要里面的资料时，直接用上面的标题调 warehouse_map 定位目录、文件或表；飞书来源用 warehouse_read 读正文，本地/网页/项目来源用 warehouse_open 拿原件位置细读；读不到时按工具返回的原因让用户去资料仓库重新连接或检查飞书权限，不要编内容。",
  ].join("\n");
}

/**
 * Per-turn guidance for the 资料仓库 sources the user picked with this message. It rides at the
 * end of the turn so the model sees which context the user is speaking from, and knows the
 * source is already granted to it — a light pointer (title, kind, where, one-liner), never the
 * whole guide. Picks belong to the one turn they were sent with, not to later turns.
 */
export function contextSourcesGuidance(
  warehouse: WarehouseService | undefined,
  sourceIds: readonly string[] | undefined,
): string {
  const sources = contextSourcesForIds(warehouse, sourceIds);
  if (!sources.length || !warehouse) return "";
  const lines = sources.map((source) => {
    const active = warehouse.organizeOf(source.id).active;
    const title = active?.title?.trim() || source.name;
    const kind = KIND_LABEL[source.kind] ?? source.kind;
    const pitch = active?.pitch?.trim();
    return `- 《${title}》（${kind}）：${sourcePlace(source)}${pitch ? `——${pitch}` : ""}`;
  });
  return [
    "用户在这条消息里选了下面这些资料仓库来源作为语境（已经授权给你，可以直接查看）：",
    ...lines,
    "需要里面的内容时，先用 warehouse_list 看来源、warehouse_map 看目录结构；飞书来源用 warehouse_read 读正文，本地/网页/项目来源用 warehouse_open 打开具体文件或网址细读；读不到时按工具返回的原因让用户去资料仓库重新连接或检查飞书权限，不要编内容；用户没提到它们时不必刻意提起。",
  ].join("\n");
}
