import type { Conversation } from "../../../packages/workbench/src/contracts.ts";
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

/** The sources this conversation pinned in its composer, in selection order, skipping removed ones. */
export function conversationContextSources(
  warehouse: WarehouseService | undefined,
  conversation: Conversation | undefined,
): WarehouseSource[] {
  if (!warehouse || !conversation || conversation.kind !== "private") return [];
  const ids = conversation.contextSourceIds ?? [];
  if (!ids.length) return [];
  const byId = new Map(warehouse.listSources().map((source) => [source.id, source]));
  return ids.flatMap((id) => {
    const source = byId.get(id);
    return source ? [source] : [];
  });
}

/**
 * Per-turn guidance for the 资料仓库 sources the user picked in the composer. It rides at the end
 * of the turn so the model sees which context the user is speaking from, and knows the source is
 * already granted to it — a light pointer (title, kind, where, one-liner), never the whole guide.
 */
export function contextSourcesGuidance(
  warehouse: WarehouseService | undefined,
  conversation: Conversation | undefined,
): string {
  const sources = conversationContextSources(warehouse, conversation);
  if (!sources.length || !warehouse) return "";
  const lines = sources.map((source) => {
    const active = warehouse.organizeOf(source.id).active;
    const title = active?.title?.trim() || source.name;
    const kind = KIND_LABEL[source.kind] ?? source.kind;
    const pitch = active?.pitch?.trim();
    return `- 《${title}》（${kind}）：${sourcePlace(source)}${pitch ? `——${pitch}` : ""}`;
  });
  return [
    "用户在输入框里选了下面这些资料仓库来源，接下来的对话就在它们的语境里进行（已经授权给你，可以直接查看）：",
    ...lines,
    "需要里面的内容时，先用 warehouse_list 看来源、warehouse_map 看目录结构，再用 warehouse_open 打开具体文件或网址细读；用户没提到它们时不必刻意提起。",
  ].join("\n");
}
