import type { Bot } from "@livingbot/contracts";
import { toast } from "@livingbot/ui-web";
import { Check, ChevronRight, Loader2, PencilLine, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { readableError } from "../../lib/readable-error";
import { editOrganize, sourceAction } from "./api";
import {
  displayTitle,
  errorText,
  FACT_ICONS,
  formatUpdated,
  nodeNote,
  organizeErrorText,
  projectFacts,
  statsLine,
} from "./format";
import { NodeIcon, SourceIcon } from "./icons";
import { OrganizeEditorDialog } from "./OrganizeEditor";
import { GuideMarkdown, type OrganizePatch } from "./OrganizeReview";
import type { CardCallbacks } from "./SourceCard";
import { TagChips } from "./Tags";
import type { MapNode, WarehouseSource } from "./types";
import { useSourceMap } from "./useWarehouse";
import { ExplorePanel } from "./Workflow";

type TreeItem = { node: MapNode; children: TreeItem[] };

/** Flat map nodes → nested tree, keeping the order the scanner produced. */
export function buildTree(nodes: MapNode[]): TreeItem[] {
  const byPath = new Map(nodes.map((node) => [node.path, node]));
  const childrenByParent = new Map<string, MapNode[]>();
  const roots: MapNode[] = [];
  for (const node of nodes) {
    const parent = node.parent ?? "";
    if (parent && byPath.has(parent)) {
      const list = childrenByParent.get(parent) ?? [];
      list.push(node);
      childrenByParent.set(parent, list);
    } else {
      roots.push(node);
    }
  }
  const build = (node: MapNode): TreeItem => ({
    node,
    children: (childrenByParent.get(node.path) ?? []).map(build),
  });
  return roots.map(build);
}

function WaitingNote({ since }: { since?: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 20_000);
    return () => clearInterval(timer);
  }, []);
  const started = since ? Date.parse(since) : Number.NaN;
  const minutes = Number.isFinite(started) ? Math.max(0, Math.floor((now - started) / 60_000)) : 0;
  return (
    <span className="text-[11.5px] text-muted-foreground">
      {minutes >= 1 ? `已用 ${minutes} 分钟 · ` : ""}
      通常几分钟，好了会在这里让你确认
    </span>
  );
}

/**
 * Right-hand drawer: one place for everything about a source — the curator's
 * result and confirmation, deep explore, project facts, and the raw tree.
 */
export function InsideDrawer({
  source,
  bots = [],
  curatorName,
  actions,
  onClose,
  onChanged,
}: {
  source: WarehouseSource;
  bots?: Bot[];
  curatorName: string;
  actions: CardCallbacks;
  onClose: () => void;
  onChanged?: () => void;
}) {
  const scanning = source.status === "scanning";
  const idle = source.status === "idle";
  const map = useSourceMap(source.id, {
    enabled: !scanning && !idle,
    scannedAt: source.lastScannedAt ?? "",
  });
  const slice = map.data;
  const tree = useMemo(() => buildTree(slice?.nodes ?? []), [slice]);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [treeChoice, setTreeChoice] = useState<boolean | null>(null);
  const [editing, setEditing] = useState(false);
  const [savingGuide, setSavingGuide] = useState(false);

  const organize = source.organize;
  const active = organize?.active;
  const pendingProposal =
    organize?.proposal && (organize.status === "review" || organize.status === "failed")
      ? organize.proposal
      : undefined;
  const pending = Boolean(pendingProposal);
  const shown = pendingProposal ?? active;
  const hasGuide = Boolean(shown?.guide);
  const organizing = organize?.status === "organizing";
  const feedback = organize?.feedback?.trim();
  const failedNoProposal = organize?.status === "failed" && !pendingProposal;
  const needsOrganize = !active && !pendingProposal && !organizing && !failedNoProposal;
  const hasResult = Boolean(shown?.pitch || shown?.guide || organizing);
  const treeOpen = treeChoice ?? !hasGuide;
  const botName = (id: string) => bots.find((bot) => bot.id === id)?.name ?? id;

  useEffect(() => {
    if (!slice) return;
    const nextTree = buildTree(slice.nodes);
    setExpanded(
      new Set(nextTree.filter((item) => item.children.length > 0).map((item) => item.node.path)),
    );
  }, [slice]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  function toggleExpand(path: string) {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }

  async function openNode(node: MapNode) {
    try {
      const result = await sourceAction(source.id, "open", node.path);
      if (result.url) window.open(result.url, "_blank", "noopener,noreferrer");
    } catch (cause) {
      toast.error(readableError(errorText(cause)));
    }
  }

  async function openPath(path: string) {
    const node = slice?.nodes.find((entry) => entry.path === path);
    if (node) await openNode(node);
  }

  async function saveGuide(patch: OrganizePatch) {
    if (savingGuide) return;
    if (pending) {
      actions.onConfirm(source, patch);
      setEditing(false);
      return;
    }
    setSavingGuide(true);
    try {
      const pitch = (patch.pitch ?? shown?.pitch ?? "").trim();
      await editOrganize(source.id, {
        title: patch.title ?? "",
        tags: patch.tags ?? [],
        pitch,
        guide: patch.guide ?? "",
        ...(!pitch ? { guideOnly: true } : {}),
        ...(organize?.updatedAt ? { baseUpdatedAt: organize.updatedAt } : {}),
      });
      toast.success("已保存");
      setEditing(false);
      onChanged?.();
    } catch (cause) {
      toast.error(readableError(errorText(cause)));
      onChanged?.();
    } finally {
      setSavingGuide(false);
    }
  }

  function headerFacts(): string {
    if (scanning) return "正在建立目录…";
    if (idle) return "还没建立目录";
    const stats = statsLine(source);
    if (source.kind === "project" && source.runtime?.state === "running") {
      return [stats, "运行中", `localhost:${source.runtime.port ?? ""}`]
        .filter(Boolean)
        .join(" · ");
    }
    return [stats, formatUpdated(source.lastScannedAt)].filter(Boolean).join(" · ");
  }

  function renderItems(items: TreeItem[], depth: number) {
    return items.map((item) => {
      const node = item.node;
      const hasKids = item.children.length > 0;
      const open = expanded.has(node.path);
      const note = nodeNote(node);
      const clickable = node.kind !== "field";
      return (
        <div
          key={node.path}
          role="treeitem"
          tabIndex={-1}
          aria-expanded={hasKids ? open : undefined}
        >
          <div
            className="group flex min-h-[34px] items-center gap-[7px] rounded-lg pr-1.5 hover:bg-accent"
            style={{ paddingLeft: depth * 18 + 6 }}
          >
            <button
              type="button"
              aria-label={open ? "收起" : "展开"}
              aria-expanded={hasKids ? open : undefined}
              tabIndex={hasKids ? 0 : -1}
              onClick={() => hasKids && toggleExpand(node.path)}
              className={`grid size-5 shrink-0 place-items-center rounded-[5px] text-muted-foreground hover:bg-foreground/10 hover:text-foreground ${
                hasKids ? "" : "invisible pointer-events-none"
              }`}
            >
              <ChevronRight
                aria-hidden="true"
                className={`size-[13px] transition-transform ${open ? "rotate-90" : ""}`}
              />
            </button>
            <NodeIcon kind={node.kind} className="size-4 shrink-0" />
            {clickable ? (
              <button
                type="button"
                onClick={() => {
                  if (node.kind === "folder" && hasKids) toggleExpand(node.path);
                  else void openNode(node);
                }}
                className="max-w-[48%] shrink-0 truncate text-left text-[13px] text-foreground hover:underline"
              >
                {node.title}
              </button>
            ) : (
              <span className="max-w-[48%] shrink-0 truncate text-[13px] text-foreground">
                {node.title}
              </span>
            )}
            {note ? (
              <span className="ml-1 min-w-0 flex-1 truncate text-xs text-muted-foreground">
                {note}
              </span>
            ) : node.kind === "field" ? (
              <span className="min-w-0 flex-1" />
            ) : (
              <span className="ml-1 min-w-0 flex-1 truncate text-xs text-[#6f6f6f]">还没说明</span>
            )}
          </div>
          {hasKids && open ? (
            // biome-ignore lint/a11y/useSemanticElements: 树节点的子分组，不是表单分组。
            <div role="group">{renderItems(item.children, depth + 1)}</div>
          ) : null}
        </div>
      );
    });
  }

  return (
    <>
      <div
        aria-hidden="true"
        onClick={onClose}
        className="fixed inset-0 z-[60] bg-[rgba(20,20,20,0.16)]"
      />
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="资料详情"
        className="fixed bottom-2 right-2 top-2 z-[70] flex w-[min(580px,calc(100vw-32px))] flex-col overflow-hidden rounded-2xl border border-border bg-background shadow-[0_24px_64px_rgba(0,0,0,0.18)]"
      >
        <header className="flex flex-none items-center gap-3 border-b border-border py-3.5 pl-5 pr-3.5">
          <SourceIcon kind={source.kind} size="drawer" />
          <div className="min-w-0 flex-1">
            <h2 className="m-0 truncate text-[15px] font-semibold tracking-[-0.008em]">
              {displayTitle(source)}
            </h2>
            <p className="m-0 mt-0.5 truncate text-xs text-muted-foreground">{headerFacts()}</p>
          </div>
          <button
            type="button"
            aria-label="关闭"
            onClick={onClose}
            className="grid size-[30px] shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <X aria-hidden="true" className="size-4" />
          </button>
        </header>

        <div className="flex-1 overflow-y-auto px-2.5 pb-7 pt-2.5">
          {source.kind === "miaoda" && !hasResult ? (
            <div className="mx-2 mt-1 mb-3 rounded-xl bg-accent/45 px-4 py-3 text-[13px] leading-[1.55] text-muted-foreground">
              这个妙搭应用需要登录飞书才能打开，资料仓库读不到它的目录；点开卡片可直接查看。
            </div>
          ) : null}
          {organizing ? (
            <div className="mx-2 mb-3 flex flex-col gap-1 rounded-xl bg-accent/45 px-4 py-3 text-xs text-muted-foreground">
              <span className="flex items-center gap-1.5">
                <Loader2 aria-hidden="true" className="size-3 shrink-0 animate-spin" />
                {active && !active.guideOnly
                  ? `${curatorName}正在重新看这份资料…`
                  : `${curatorName}正在翻看这份资料…`}
              </span>
              {feedback ? <span className="truncate">按你的要求：{feedback}</span> : null}
              <WaitingNote since={organize?.requestedAt} />
            </div>
          ) : failedNoProposal ? (
            <div className="mx-2 mb-3 flex items-center gap-2 rounded-xl bg-accent/45 px-4 py-3 text-xs text-muted-foreground">
              <span className="min-w-0 flex-1" title={organizeErrorText(organize?.error)}>
                {organizeErrorText(organize?.error)}
              </span>
              <button
                type="button"
                onClick={() => actions.onOrganize(source, feedback)}
                className="min-h-[28px] shrink-0 font-medium text-foreground underline underline-offset-2"
              >
                再试一次
              </button>
            </div>
          ) : needsOrganize ? (
            <div className="mx-2 mb-3 flex items-center justify-between gap-2 rounded-xl bg-accent/45 px-4 py-3 text-xs text-muted-foreground">
              <span>还没整理</span>
              <button
                type="button"
                onClick={() => actions.onOrganize(source)}
                className="min-h-[28px] shrink-0 font-medium text-foreground underline underline-offset-2"
              >
                让{curatorName}整理
              </button>
            </div>
          ) : active && !active.pitch && !organizing ? (
            <div className="mx-2 mb-3 flex items-center justify-between gap-2 rounded-xl bg-accent/45 px-4 py-3 text-xs text-muted-foreground">
              <span>备注还没整理成说明书</span>
              <button
                type="button"
                onClick={() => actions.onOrganize(source)}
                className="min-h-[28px] shrink-0 font-medium text-foreground underline underline-offset-2"
              >
                让{curatorName}整理
              </button>
            </div>
          ) : null}
          {hasResult ? (
            <section className="mb-4">
              <div className="mb-1.5 flex items-center gap-1.5 px-2 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                整理结果
                {pending ? (
                  <span className="rounded-full bg-[#fff1d6] px-1.5 py-0.5 text-[10.5px] font-medium normal-case text-[#8a5300]">
                    待确认
                  </span>
                ) : null}
              </div>
              <div className="rounded-xl bg-accent/45 px-4 py-3">
                {pending && active ? (
                  <p className="m-0 mb-2 text-[11.5px] leading-[1.5] text-[#8a5300]">
                    确认后会替换当前生效的版本（{active.title || active.pitch}
                    ），你手改过的一句话和说明书也会被替换。
                  </p>
                ) : null}
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                      标题
                    </div>
                    <p className="m-0 mt-1 text-[13px] font-medium leading-[1.55] text-foreground">
                      {shown?.title || source.name}
                    </p>
                    <div className="mt-2 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                      一句话定位
                    </div>
                    <p className="m-0 mt-1 text-[13px] leading-[1.55] text-foreground">
                      {shown?.pitch?.trim()
                        ? shown.pitch
                        : shown?.guide
                          ? "还没整理出一句话定位"
                          : `${curatorName}正在翻看这份资料…`}
                    </p>
                    <TagChips tags={shown?.tags ?? []} />
                  </div>
                  {shown && !pending && !editing ? (
                    <button
                      type="button"
                      onClick={() => setEditing(true)}
                      className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg px-2 text-xs text-muted-foreground hover:bg-background hover:text-foreground"
                    >
                      <PencilLine aria-hidden="true" className="size-3" />
                      编辑
                    </button>
                  ) : null}
                </div>
                {organize?.status === "organizing" && active ? (
                  <p className="m-0 mt-2 text-xs text-muted-foreground">
                    {curatorName}正在重新看这份资料，结论出来后会在卡片上让你确认。
                  </p>
                ) : null}
                {shown?.guide ? (
                  <div className="mt-3 border-t border-border/60 pt-2.5">
                    <div className="mb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                      说明书
                    </div>
                    <GuideMarkdown text={shown.guide} />
                  </div>
                ) : null}
                {pending && shown ? (
                  <div className="mt-3 border-t border-border/60 pt-2.5 text-[11.5px] leading-[1.5] text-muted-foreground">
                    {shown.botIds.length
                      ? `确认后给这些 Bot 用：${shown.botIds.map((id) => `${botName(id)}${source.botIds.includes(id) ? "" : "（新授权）"}`).join("、")}`
                      : "确认后暂不授权给 Bot"}
                  </div>
                ) : null}
                {pending && organize?.status === "failed" ? (
                  <div className="mt-2 flex items-center gap-2 border-t border-border/60 pt-2 text-xs text-muted-foreground">
                    <span
                      className="min-w-0 flex-1 truncate"
                      title={organizeErrorText(organize?.error)}
                    >
                      {organizeErrorText(organize?.error)}，上面这版还可以确认
                    </span>
                    <button
                      type="button"
                      onClick={() => actions.onOrganize(source, feedback)}
                      className="min-h-[28px] shrink-0 font-medium text-foreground underline underline-offset-2"
                    >
                      再试一次
                    </button>
                  </div>
                ) : null}
              </div>
              {shown?.highlights?.length ? (
                <div className="mt-2 px-2">
                  <div className="mb-1 px-2 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                    重点目录
                  </div>
                  <div className="flex flex-col">
                    {shown.highlights.map((item) => (
                      <button
                        key={item.path}
                        type="button"
                        onClick={() => void openPath(item.path)}
                        className="flex min-h-[32px] items-center gap-2 rounded-lg px-2 text-left hover:bg-accent"
                      >
                        <span className="max-w-[45%] shrink-0 truncate text-[12.5px] font-medium text-foreground">
                          {item.path}
                        </span>
                        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                          {item.note}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}
              {pending && !editing ? (
                <div className="mt-3 flex items-center gap-1.5 px-2">
                  <button
                    type="button"
                    onClick={() => actions.onConfirm(source)}
                    className="inline-flex h-8 items-center gap-1 rounded-lg bg-primary px-2.5 text-xs font-medium text-primary-foreground hover:opacity-90"
                  >
                    <Check aria-hidden="true" className="size-3" strokeWidth={2.4} />
                    对，就这样
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditing(true)}
                    className="inline-flex h-8 items-center gap-1 rounded-lg px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
                  >
                    <PencilLine aria-hidden="true" className="size-3" />
                    改一下
                  </button>
                </div>
              ) : null}
            </section>
          ) : null}

          <section className="mb-4 px-2">
            <div className="mb-1.5 px-2 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
              深度探索
            </div>
            <div className="rounded-xl bg-accent/45 px-4 py-3">
              <ExplorePanel source={source} curatorName={curatorName} actions={actions} />
            </div>
          </section>

          {source.kind === "project" ? (
            <section className="mb-4 px-2">
              <div className="mb-1.5 px-2 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                项目状态
              </div>
              <div className="rounded-xl bg-accent/45 px-3 py-1">
                {projectFacts(source).map((row) => {
                  const Icon = FACT_ICONS[row.icon] ?? FACT_ICONS.folder!;
                  return (
                    <div key={row.icon} className="flex min-h-[30px] min-w-0 items-center gap-2">
                      <Icon
                        aria-hidden="true"
                        className="size-[14px] shrink-0 text-muted-foreground"
                      />
                      <span className="max-w-[58%] shrink-0 truncate text-[13px] text-foreground">
                        {row.name}
                      </span>
                      {row.sum ? (
                        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                          {row.sum}
                        </span>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </section>
          ) : null}

          <section className={source.kind === "miaoda" ? "hidden" : "px-2"}>
            <button
              type="button"
              aria-expanded={treeOpen}
              onClick={() => setTreeChoice(!treeOpen)}
              className="flex h-8 w-full items-center gap-1.5 rounded-lg px-2 text-left text-[11.5px] font-medium uppercase tracking-wide text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <ChevronRight
                aria-hidden="true"
                className={`size-3.5 transition-transform ${treeOpen ? "rotate-90" : ""}`}
              />
              原始目录
              {slice ? <span className="normal-case">（{slice.total} 项）</span> : null}
            </button>
            {treeOpen ? (
              <div className="pt-1">
                {scanning ? (
                  <div className="px-4 py-9 text-center text-[12.5px] text-muted-foreground">
                    目录还在建立，稍后再来看。
                  </div>
                ) : idle ? (
                  <div className="px-4 py-9 text-center text-[12.5px] text-muted-foreground">
                    还没建立目录，回到列表点「刷新」后就会出现在这里。
                  </div>
                ) : map.isPending ? (
                  <div className="px-4 py-9 text-center text-[12.5px] text-muted-foreground">
                    正在读目录…
                  </div>
                ) : map.isError ? (
                  <div
                    className="px-4 py-9 text-center text-[12.5px] text-destructive"
                    role="alert"
                  >
                    读不到目录：{readableError(errorText(map.error))}
                  </div>
                ) : !tree.length ? (
                  <div className="px-4 py-9 text-center text-[12.5px] text-muted-foreground">
                    这里还没有内容
                  </div>
                ) : (
                  <>
                    {slice?.truncated ? (
                      <p className="m-0 px-2 pb-1.5 pt-1 text-[11.5px] text-muted-foreground">
                        目录太大，只显示了前一部分
                      </p>
                    ) : null}
                    <div role="tree" aria-label="目录">
                      {renderItems(tree, 0)}
                    </div>
                  </>
                )}
              </div>
            ) : null}
          </section>
        </div>
      </aside>
      {editing && shown ? (
        <OrganizeEditorDialog
          sourceName={source.name}
          title={shown.title ?? ""}
          tags={shown.tags ?? []}
          pitch={shown.pitch}
          guide={shown.guide}
          botIds={pending ? (pendingProposal?.botIds ?? []) : []}
          bots={bots}
          pending={pending}
          replaces={pending ? active?.pitch : undefined}
          curatorName={curatorName}
          saving={savingGuide}
          onSave={(patch) => void saveGuide(patch)}
          onFeedback={
            pending
              ? (message) => {
                  setEditing(false);
                  actions.onOrganize(source, message);
                }
              : undefined
          }
          onClose={() => setEditing(false)}
        />
      ) : null}
    </>
  );
}
