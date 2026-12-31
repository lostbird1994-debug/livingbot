import type { Bot } from "@livingbot/contracts";
import { Button, toast } from "@livingbot/ui-web";
import { ChevronRight, Plus, Search } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { readableError } from "../lib/readable-error";
import { AddSourceDialog } from "./warehouse/AddSourceDialog";
import {
  adoptExplore,
  cancelExplore,
  confirmOrganize,
  discardExplore,
  exploreSource,
  organizeSource,
  refreshSource,
  resolveExploreQuestion,
  retryExplore,
  runSource,
  sourceAction,
  stopSource,
  updateSource,
} from "./warehouse/api";
import { ConfirmRemove } from "./warehouse/ConfirmRemove";
import { ExploreDialog } from "./warehouse/ExploreDialog";
import { FeishuAccount } from "./warehouse/FeishuAccess";
import { FeishuConnectGuide } from "./warehouse/FeishuConnectGuide";
import {
  displayTitle,
  errorText,
  feishuIssue,
  matchesQuery,
  organizeErrorText,
} from "./warehouse/format";
import { InsideDrawer } from "./warehouse/InsideDrawer";
import { SourceIcon } from "./warehouse/icons";
import { KindFilter } from "./warehouse/KindFilter";
import type { OrganizePatch } from "./warehouse/OrganizeReview";
import { RelocateDialog } from "./warehouse/RelocateDialog";
import {
  type CardCallbacks,
  CompactSourceMenu,
  SourceCard,
  SourceMenu,
} from "./warehouse/SourceCard";
import { SourceTile } from "./warehouse/SourceTile";
import type {
  ActionName,
  ExplorePendingQuestion,
  SourceKind,
  WarehouseSource,
} from "./warehouse/types";
import {
  useRefreshWarehouse,
  useWarehouseIntegrations,
  useWarehouseSettings,
  useWarehouseSources,
} from "./warehouse/useWarehouse";
import { useWarehouseViewMode } from "./warehouse/view-mode";
import { WhoCanUse } from "./warehouse/WhoCanUse";

function startCommandOf(source: WarehouseSource): string {
  return typeof source.meta?.startCommand === "string" ? source.meta.startCommand.trim() : "";
}

function openUrl(url: string) {
  window.open(url, "_blank", "noopener,noreferrer");
}

export function WarehousePage({ bots }: { bots: Bot[] }) {
  const sourcesQuery = useWarehouseSources();
  const refresh = useRefreshWarehouse();
  const [mode] = useWarehouseViewMode();
  const [kindFilter, setKindFilter] = useState<SourceKind | "all">("all");
  const [query, setQuery] = useState("");
  const [menu, setMenu] = useState<{ sourceId: string; anchor: DOMRect } | null>(null);
  const [who, setWho] = useState<{ sourceId: string; anchor: DOMRect } | null>(null);
  const [insideId, setInsideId] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [exploreTargetId, setExploreTargetId] = useState<string | null>(null);
  const [removeId, setRemoveId] = useState<string | null>(null);
  const [relocateId, setRelocateId] = useState<string | null>(null);
  const [whoSaving, setWhoSaving] = useState<string | null>(null);
  const settingsQuery = useWarehouseSettings();
  const curatorBotId = settingsQuery.data?.curatorBotId ?? null;
  const curatorName =
    bots.find((bot) => bot.id === curatorBotId)?.name ??
    settingsQuery.data?.bots.find((bot) => bot.id === curatorBotId)?.name ??
    "整理人";
  // Super admin reads every source on its own, so it never shows up in grant pickers.
  const superAdminBotId = settingsQuery.data?.superAdminBotId ?? null;
  const autoScanOnAdd = settingsQuery.data?.autoScanOnAdd !== false;
  const grantableBots = superAdminBotId ? bots.filter((bot) => bot.id !== superAdminBotId) : bots;

  const sources = sourcesQuery.data ?? [];
  const pending = sourcesQuery.isPending;
  const failed = sourcesQuery.isError;
  const empty = !pending && !failed && sources.length === 0;
  const visible = sources.filter(
    (source) => (kindFilter === "all" || source.kind === kindFilter) && matchesQuery(source, query),
  );
  const hasFeishuSources = sources.some(
    (source) => source.kind === "feishu_bitable" || source.kind === "feishu_doc",
  );
  const integrationsQuery = useWarehouseIntegrations(hasFeishuSources);
  const feishuIntegration = integrationsQuery.data?.feishu;
  const [feishuGuideOpen, setFeishuGuideOpen] = useState(false);
  async function refreshFeishu() {
    await integrationsQuery.refetch();
    await refresh();
  }

  const menuSource = menu ? sources.find((source) => source.id === menu.sourceId) : undefined;
  const whoSource = who ? sources.find((source) => source.id === who.sourceId) : undefined;
  const insideSource = insideId ? sources.find((source) => source.id === insideId) : undefined;
  const removeTarget = removeId ? sources.find((source) => source.id === removeId) : undefined;
  const relocateTarget = relocateId
    ? sources.find((source) => source.id === relocateId)
    : undefined;
  const exploreTarget = exploreTargetId
    ? sources.find((source) => source.id === exploreTargetId)
    : undefined;

  // 深度探索有进展时只提醒一次：记住每张卡上次看到的探索状态（等待答题按题目 id 区分）。
  const exploreStatusSeen = useRef<Map<string, string> | null>(null);
  useEffect(() => {
    if (sourcesQuery.isPending || sourcesQuery.isError) return;
    const previous = exploreStatusSeen.current;
    const next = new Map<string, string>();
    for (const source of sources) {
      const explore = source.organize?.explore;
      const status = explore?.status;
      const key =
        status === "waiting" ? `waiting:${explore?.pendingQuestion?.id ?? ""}` : (status ?? "");
      next.set(source.id, key);
      if (!previous || previous.get(source.id) === key) continue;
      if (status === "waiting" && explore?.pendingQuestion) {
        const count = explore.pendingQuestion.questions.length;
        toast.info(
          `「${displayTitle(source)}」${curatorName}想问你${count > 1 ? ` ${count} ` : "一"}个问题，打开资料详情回答`,
        );
      } else if (status === "review") {
        toast.success(`「${displayTitle(source)}」深度探索完成，打开资料详情看结果`);
      } else if (status === "failed") {
        toast.error(
          `「${displayTitle(source)}」深度探索没完成：${explore?.error ?? "可以再试一次"}`,
        );
      }
    }
    exploreStatusSeen.current = next;
  }, [sources, sourcesQuery.isPending, sourcesQuery.isError, curatorName]);

  useEffect(() => {
    if (exploreTargetId && !exploreTarget) setExploreTargetId(null);
  }, [exploreTargetId, exploreTarget]);

  useEffect(() => {
    if (insideId && !insideSource) setInsideId(null);
  }, [insideId, insideSource]);

  async function openSource(source: WarehouseSource) {
    if (source.kind === "project") {
      await primary(source);
      return;
    }
    if (source.status === "missing") {
      toast.warning(`打不开：找不到「${source.name}」的文件夹，点「重新定位」试试`);
      return;
    }
    try {
      const result = await sourceAction(source.id, "open");
      if (result.url) openUrl(result.url);
    } catch (cause) {
      toast.error(readableError(errorText(cause)));
    }
  }

  async function runProject(source: WarehouseSource) {
    if (source.status === "missing") {
      toast.warning(`启动不了：找不到「${source.name}」的文件夹，点「重新定位」试试`);
      return;
    }
    if (!startCommandOf(source)) {
      toast.warning("这个项目没找到启动命令");
      return;
    }
    try {
      const runtime = await runSource(source.id);
      if (runtime.state === "failed") {
        toast.error(
          `「${source.name}」没能启动${runtime.error ? `：${readableError(runtime.error)}` : ""}`,
        );
      } else if (runtime.state === "running") {
        toast.success(`「${source.name}」跑起来了 · localhost:${runtime.port ?? ""}`);
      } else {
        toast.success(`正在启动「${source.name}」…`);
      }
      await refresh();
    } catch (cause) {
      toast.error(readableError(errorText(cause)));
    }
  }

  async function stopProject(source: WarehouseSource) {
    try {
      await stopSource(source.id);
      await refresh();
    } catch (cause) {
      toast.error(readableError(errorText(cause)));
    }
  }

  async function primary(source: WarehouseSource) {
    if (source.kind !== "project") {
      await openSource(source);
      return;
    }
    if (source.status === "missing") {
      toast.warning(`打不开：找不到「${source.name}」的文件夹，点「重新定位」试试`);
      return;
    }
    const state = source.runtime?.state ?? "stopped";
    if (state === "starting") return;
    if (state === "running") {
      try {
        const result = await sourceAction(source.id, "browser");
        if (result.url) openUrl(result.url);
      } catch (cause) {
        toast.error(readableError(errorText(cause)));
      }
      return;
    }
    await runProject(source);
  }

  async function runAction(source: WarehouseSource, action: ActionName) {
    try {
      const result = await sourceAction(source.id, action);
      if (result.url) {
        openUrl(result.url);
        return;
      }
      if (action === "editor") toast.success(`已在编辑器打开「${source.name}」`);
      else if (action === "terminal") toast.success(`已在终端打开「${source.name}」的目录`);
      else if (action === "reveal") toast.success(`已在访达中打开 ${source.locator}`);
    } catch (cause) {
      toast.error(readableError(errorText(cause)));
    }
  }

  async function refreshOne(source: WarehouseSource) {
    try {
      await refreshSource(source.id);
      await refresh();
    } catch (cause) {
      toast.error(readableError(errorText(cause)));
    }
  }

  async function organizeOne(source: WarehouseSource, feedback?: string) {
    const title = displayTitle(source);
    try {
      await organizeSource(source.id, feedback);
      toast.success(
        feedback
          ? `已把你的意见交给${curatorName}，等它重新整理「${title}」`
          : `已让${curatorName}整理「${title}」`,
      );
      await refresh();
    } catch (cause) {
      toast.error(organizeErrorText(errorText(cause)));
      await refresh();
    }
  }

  async function confirmOne(source: WarehouseSource, patch?: OrganizePatch) {
    try {
      await confirmOrganize(source.id, patch ?? {});
      toast.success("已确认，Bots 看到的地图也更新了");
      await refresh();
    } catch (cause) {
      toast.error(readableError(errorText(cause)));
    }
  }

  function questionResolutionId(): string {
    return typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `r-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }

  async function startExplore(source: WarehouseSource, compareSourceIds: string[]) {
    try {
      await exploreSource(source.id, compareSourceIds);
      toast.success(`已让${curatorName}开始深度探索「${displayTitle(source)}」`);
      setExploreTargetId(null);
      await refresh();
    } catch (cause) {
      toast.error(organizeErrorText(errorText(cause)));
      await refresh();
    }
  }

  async function cancelExploreOne(source: WarehouseSource) {
    try {
      await cancelExplore(source.id);
      toast.success("已取消深度探索");
      await refresh();
    } catch (cause) {
      toast.error(readableError(errorText(cause)));
      await refresh();
    }
  }

  async function retryExploreOne(source: WarehouseSource) {
    try {
      await retryExplore(source.id);
      toast.success(`已让${curatorName}重新深度探索「${displayTitle(source)}」`);
      await refresh();
    } catch (cause) {
      toast.error(organizeErrorText(errorText(cause)));
      await refresh();
    }
  }

  async function adoptExploreOne(source: WarehouseSource) {
    try {
      await adoptExplore(source.id);
      toast.success("已采用新说明书，Bots 下次读到的是新版本");
      await refresh();
    } catch (cause) {
      toast.error(readableError(errorText(cause)));
      await refresh();
    }
  }

  async function discardExploreOne(source: WarehouseSource) {
    try {
      await discardExplore(source.id);
      await refresh();
    } catch (cause) {
      toast.error(readableError(errorText(cause)));
      await refresh();
    }
  }

  async function answerExplore(
    source: WarehouseSource,
    question: ExplorePendingQuestion,
    answers: Record<string, string[]>,
  ) {
    try {
      await resolveExploreQuestion(question.taskId, question.id, {
        resolutionId: questionResolutionId(),
        answers,
      });
      await refresh();
    } catch (cause) {
      toast.error(readableError(errorText(cause)));
      await refresh();
    }
  }

  async function skipExploreQuestion(source: WarehouseSource, question: ExplorePendingQuestion) {
    try {
      await resolveExploreQuestion(question.taskId, question.id, {
        resolutionId: questionResolutionId(),
        cancel: true,
      });
      await refresh();
    } catch (cause) {
      toast.error(readableError(errorText(cause)));
      await refresh();
    }
  }

  async function toggleWho(source: WarehouseSource, botId: string) {
    if (whoSaving) return;
    const next = source.botIds.includes(botId)
      ? source.botIds.filter((id) => id !== botId)
      : [...source.botIds, botId];
    setWhoSaving(source.id);
    try {
      await updateSource(source.id, { botIds: next });
    } catch (cause) {
      toast.error(readableError(errorText(cause)));
    } finally {
      setWhoSaving(null);
      await refresh();
    }
  }

  const actions: CardCallbacks = {
    onPrimary: (source) => {
      void primary(source);
    },
    onMenu: (source, anchor) => {
      setWho(null);
      setMenu((current) =>
        current?.sourceId === source.id ? null : { sourceId: source.id, anchor },
      );
    },
    onWho: (source, anchor) => {
      setMenu(null);
      setWho((current) =>
        current?.sourceId === source.id ? null : { sourceId: source.id, anchor },
      );
    },
    onOpen: (source) => {
      void openSource(source);
    },
    onRun: (source) => {
      void runProject(source);
    },
    onStop: (source) => {
      void stopProject(source);
    },
    onAction: (source, action) => {
      void runAction(source, action);
    },
    onRefresh: (source) => {
      void refreshOne(source);
    },
    onInside: (source) => {
      setMenu(null);
      setWho(null);
      setInsideId(source.id);
    },
    onRemove: (source) => {
      setMenu(null);
      setWho(null);
      setRemoveId(source.id);
    },
    onRelocate: (source) => {
      setMenu(null);
      setWho(null);
      setRelocateId(source.id);
    },
    onOrganize: (source, feedback) => {
      void organizeOne(source, feedback);
    },
    onConfirm: (source, patch) => {
      void confirmOne(source, patch);
    },
    onTag: (_source, tag) => {
      setQuery(tag);
    },
    onExplore: (source) => {
      setMenu(null);
      setWho(null);
      setExploreTargetId(source.id);
    },
    onCancelExplore: (source) => {
      void cancelExploreOne(source);
    },
    onRetryExplore: (source) => {
      void retryExploreOne(source);
    },
    onAdoptExplore: (source) => {
      void adoptExploreOne(source);
    },
    onDiscardExplore: (source) => {
      void discardExploreOne(source);
    },
    onAnswerExplore: (source, question, answers) => answerExplore(source, question, answers),
    onSkipExplore: (source, question) => skipExploreQuestion(source, question),
    onConnectFeishu: () => {
      setFeishuGuideOpen(true);
    },
  };

  const inbox: Array<{
    key: string;
    source: WarehouseSource;
    reason: string;
    go: () => void;
  }> = [];
  for (const source of sources) {
    const organize = source.organize;
    const explore = organize?.explore;
    if (organize?.status === "organizing") continue;
    if (organize?.proposal && (organize.status === "review" || organize.status === "failed")) {
      inbox.push({
        key: "organize",
        source,
        reason: "整理好了，等你确认",
        go: () => setInsideId(source.id),
      });
    } else if (organize?.status === "failed") {
      inbox.push({
        key: "organize-failed",
        source,
        reason: "整理没完成，可以再试一次",
        go: () => void organizeOne(source, organize.feedback),
      });
    } else if (explore?.status === "waiting" && explore.pendingQuestion) {
      const count = explore.pendingQuestion.questions.length;
      inbox.push({
        key: "explore-question",
        source,
        reason: `${curatorName}想问你${count > 1 ? ` ${count} ` : "一"}个问题`,
        go: () => setInsideId(source.id),
      });
    } else if (explore?.status === "review") {
      inbox.push({
        key: "explore-review",
        source,
        reason: "深度探索完了，等你看看结果",
        go: () => setInsideId(source.id),
      });
    } else if (explore?.status === "failed") {
      inbox.push({
        key: "explore-failed",
        source,
        reason: "深度探索没完成，可以再试一次",
        go: () => void retryExploreOne(source),
      });
    } else if (source.status === "partial" && feishuIssue(source)) {
      const issue = feishuIssue(source);
      if (issue === "unavailable") {
        inbox.push({
          key: "feishu-unavailable",
          source,
          reason: "飞书暂时没响应，可以重试",
          go: () => void refreshOne(source),
        });
      } else {
        inbox.push({
          key: `feishu-${issue}`,
          source,
          reason:
            issue === "token_expired"
              ? "飞书登录已过期，需要重新连接"
              : issue === "not_connected"
                ? "还没连接飞书，点这里去连接"
                : "飞书看不到这份资料，需要调整权限",
          go: () => setFeishuGuideOpen(true),
        });
      }
    } else if (source.status === "missing") {
      inbox.push({
        key: "missing",
        source,
        reason: "找不到原件，需要重新定位",
        go: () => setRelocateId(source.id),
      });
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="rk-scroll flex-1 overflow-y-auto">
        <div className="w-full px-5 pb-20 pt-7 md:px-9 xl:px-12">
          <header className="mb-5 flex flex-wrap items-start justify-between gap-4">
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
              <h1 className="m-0 text-[22px] font-semibold leading-7 tracking-[-0.012em]">
                资料仓库
              </h1>
            </div>
            {!empty ? (
              <div className="flex flex-wrap items-center gap-2.5">
                <label className="relative inline-flex h-[34px] items-center">
                  <Search
                    aria-hidden="true"
                    className="pointer-events-none absolute left-2.5 size-[15px] text-muted-foreground"
                  />
                  <input
                    type="search"
                    aria-label="搜索资料"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder="搜索标题、标签、网址、说明书"
                    className="h-[34px] w-[220px] rounded-[10px] border border-border bg-background pl-8 pr-2.5 text-[12.5px] text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
                  />
                </label>
                <KindFilter value={kindFilter} sources={sources} onChange={setKindFilter} />
                {hasFeishuSources ? (
                  <FeishuAccount integration={feishuIntegration} onChanged={refreshFeishu} />
                ) : null}
                <Button onClick={() => setAddOpen(true)} className="h-[34px] rounded-[10px] px-3.5">
                  <Plus className="size-4" />
                  添加资料
                </Button>
              </div>
            ) : null}
          </header>

          {pending ? (
            <p className="py-12 text-center text-sm text-muted-foreground">正在读取…</p>
          ) : failed ? (
            <div
              role="alert"
              className="flex flex-col items-center gap-3 py-12 text-sm text-destructive"
            >
              资料仓库读取失败：{errorText(sourcesQuery.error)}
              <Button variant="outline" size="sm" onClick={() => void sourcesQuery.refetch()}>
                重试
              </Button>
            </div>
          ) : empty ? (
            <div className="flex flex-col items-center gap-4 py-20 text-center">
              <p className="m-0 text-sm text-muted-foreground">
                把文件夹、飞书文档、网页或本机项目收进来，你授权的 Bot 就能顺着目录找到它们。
              </p>
              <Button onClick={() => setAddOpen(true)}>
                <Plus className="size-4" />
                添加资料
              </Button>
            </div>
          ) : (
            <>
              {inbox.length ? (
                <section
                  aria-label="等你处理"
                  className="mb-5 rounded-2xl border border-border bg-accent/35 px-4 pb-2 pt-2.5"
                >
                  <div className="flex items-center gap-2 text-[13px] font-medium text-foreground">
                    等你处理
                    <span className="rounded-full bg-background px-1.5 py-0.5 text-[11px] leading-4 text-muted-foreground">
                      {inbox.length}
                    </span>
                  </div>
                  <ul className="m-0 mt-1.5 flex list-none flex-col gap-0.5 p-0">
                    {inbox.map((item) => (
                      <li key={`${item.source.id}:${item.key}`}>
                        <button
                          type="button"
                          onClick={item.go}
                          className="flex min-h-[38px] w-full items-center gap-2.5 rounded-lg px-1.5 text-left transition-colors hover:bg-background/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <SourceIcon kind={item.source.kind} size="tile" />
                          <span className="max-w-[45%] shrink-0 truncate text-[13px] font-medium text-foreground">
                            {displayTitle(item.source)}
                          </span>
                          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                            {item.reason}
                          </span>
                          <ChevronRight
                            aria-hidden="true"
                            className="size-3.5 shrink-0 text-muted-foreground"
                          />
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
              {visible.length === 0 ? (
                <div className="flex flex-col items-center gap-2 py-12 text-center">
                  <p className="m-0 text-[13px] text-muted-foreground">没有匹配的资料</p>
                  <button
                    type="button"
                    onClick={() => {
                      setQuery("");
                      setKindFilter("all");
                    }}
                    className="text-xs font-medium text-foreground underline underline-offset-2 hover:no-underline"
                  >
                    清除筛选
                  </button>
                </div>
              ) : mode === "detail" ? (
                <div className="grid grid-cols-[repeat(auto-fill,minmax(300px,1fr))] items-stretch gap-3.5">
                  {visible.map((source) => (
                    <SourceCard
                      key={source.id}
                      source={source}
                      bots={grantableBots}
                      menuOpen={menu?.sourceId === source.id}
                      whoOpen={who?.sourceId === source.id}
                      actions={actions}
                    />
                  ))}
                </div>
              ) : (
                <div className="grid grid-cols-[repeat(auto-fill,minmax(112px,1fr))] gap-2.5">
                  {visible.map((source) => (
                    <SourceTile
                      key={source.id}
                      source={source}
                      menuOpen={menu?.sourceId === source.id}
                      actions={actions}
                    />
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {menu && menuSource ? (
        mode === "detail" ? (
          <SourceMenu
            source={menuSource}
            anchor={menu.anchor}
            actions={actions}
            onClose={() => setMenu(null)}
          />
        ) : (
          <CompactSourceMenu
            source={menuSource}
            anchor={menu.anchor}
            actions={actions}
            onClose={() => setMenu(null)}
          />
        )
      ) : null}

      {who && whoSource ? (
        <WhoCanUse
          bots={grantableBots}
          selectedIds={whoSource.botIds}
          anchor={who.anchor}
          saving={whoSaving === whoSource.id}
          onToggle={(botId) => void toggleWho(whoSource, botId)}
          onClose={() => setWho(null)}
        />
      ) : null}

      {insideSource ? (
        <InsideDrawer
          source={insideSource}
          bots={bots}
          curatorName={curatorName}
          actions={actions}
          onClose={() => setInsideId(null)}
          onChanged={() => void refresh()}
        />
      ) : null}

      {feishuGuideOpen ? (
        <FeishuConnectGuide
          onClose={() => setFeishuGuideOpen(false)}
          onChanged={refreshFeishu}
          canAuthorize={feishuIntegration?.canAuthorize !== false}
          appId={feishuIntegration?.appId}
          needSetup={!feishuIntegration?.user?.connected}
        />
      ) : null}

      {addOpen ? (
        <AddSourceDialog
          bots={grantableBots}
          onClose={() => setAddOpen(false)}
          onAdded={async (source) => {
            await refresh();
            if (source) {
              toast.success(
                autoScanOnAdd
                  ? `已添加「${source.name}」，正在建立目录，${curatorName}随后会整理`
                  : `已添加「${source.name}」，需要时点刷新建立目录`,
              );
            }
          }}
        />
      ) : null}

      {removeTarget ? (
        <ConfirmRemove
          source={removeTarget}
          onClose={() => setRemoveId(null)}
          onRemoved={async () => {
            await refresh();
          }}
        />
      ) : null}

      {relocateTarget ? (
        <RelocateDialog
          source={relocateTarget}
          onClose={() => setRelocateId(null)}
          onRelocated={async () => {
            await refresh();
          }}
        />
      ) : null}

      {exploreTarget ? (
        <ExploreDialog
          source={exploreTarget}
          sources={sources}
          curatorName={curatorName}
          onClose={() => setExploreTargetId(null)}
          onConfirm={(compareSourceIds) => startExplore(exploreTarget, compareSourceIds)}
        />
      ) : null}
    </div>
  );
}
