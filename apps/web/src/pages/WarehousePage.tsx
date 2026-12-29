import type { Bot } from "@livingbot/contracts";
import { Button, toast } from "@livingbot/ui-web";
import { Plus, Search } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { readableError } from "../lib/readable-error";
import { AddSourceDialog } from "./warehouse/AddSourceDialog";
import {
  confirmOrganize,
  organizeSource,
  refreshSource,
  runSource,
  saveWarehouseSettings,
  sourceAction,
  stopSource,
  updateSource,
} from "./warehouse/api";
import { ConfirmRemove } from "./warehouse/ConfirmRemove";
import { FeishuAccount } from "./warehouse/FeishuAccess";
import { FeishuConnectGuide } from "./warehouse/FeishuConnectGuide";
import { displayTitle, errorText, matchesQuery, organizeErrorText } from "./warehouse/format";
import { InsideDrawer } from "./warehouse/InsideDrawer";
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
import type { ActionName, SourceKind, WarehouseSource } from "./warehouse/types";
import {
  useRefreshWarehouse,
  useWarehouseIntegrations,
  useWarehouseSettings,
  useWarehouseSources,
} from "./warehouse/useWarehouse";
import { WhoCanUse } from "./warehouse/WhoCanUse";

const VIEW_KEY = "lb-warehouse-view";
type ViewMode = "detail" | "compact";

function readMode(): ViewMode {
  try {
    return window.localStorage.getItem(VIEW_KEY) === "compact" ? "compact" : "detail";
  } catch {
    return "detail";
  }
}

function startCommandOf(source: WarehouseSource): string {
  return typeof source.meta?.startCommand === "string" ? source.meta.startCommand.trim() : "";
}

function openUrl(url: string) {
  window.open(url, "_blank", "noopener,noreferrer");
}

export function WarehousePage({ bots }: { bots: Bot[] }) {
  const sourcesQuery = useWarehouseSources();
  const refresh = useRefreshWarehouse();
  const [mode, setMode] = useState<ViewMode>(readMode);
  const [kindFilter, setKindFilter] = useState<SourceKind | "all">("all");
  const [query, setQuery] = useState("");
  const [menu, setMenu] = useState<{ sourceId: string; anchor: DOMRect } | null>(null);
  const [who, setWho] = useState<{ sourceId: string; anchor: DOMRect } | null>(null);
  const [insideId, setInsideId] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [removeId, setRemoveId] = useState<string | null>(null);
  const [relocateId, setRelocateId] = useState<string | null>(null);
  const [whoSaving, setWhoSaving] = useState<string | null>(null);
  const [scanSaving, setScanSaving] = useState(false);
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

  useEffect(() => {
    if (insideId && !insideSource) setInsideId(null);
  }, [insideId, insideSource]);

  const changeMode = useCallback((next: ViewMode) => {
    setMode(next);
    setMenu(null);
    setWho(null);
    try {
      window.localStorage.setItem(VIEW_KEY, next);
    } catch {
      // Storage may be disabled; switching still works for this session.
    }
  }, []);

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

  async function toggleAutoScan() {
    if (scanSaving) return;
    setScanSaving(true);
    try {
      const next = !autoScanOnAdd;
      await saveWarehouseSettings({ autoScanOnAdd: next });
      await refresh();
      toast.success(
        next ? "新加入的来源会自动扫描并交给整理" : "新加入的来源不会自动扫描，需要时点刷新",
      );
    } catch (cause) {
      toast.error(readableError(errorText(cause)));
    } finally {
      setScanSaving(false);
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
    onConnectFeishu: () => {
      setFeishuGuideOpen(true);
    },
  };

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
                <label
                  className="inline-flex h-[34px] cursor-pointer select-none items-center gap-1.5 rounded-[10px] px-1 text-[12.5px] text-foreground"
                  title="加入资料仓库后自动扫描并建立目录；关闭后新来源先不扫描，需要时点刷新"
                >
                  <input
                    type="checkbox"
                    aria-label="自动扫描"
                    checked={autoScanOnAdd}
                    disabled={scanSaving}
                    onChange={() => void toggleAutoScan()}
                    className="size-[15px] cursor-pointer accent-foreground disabled:cursor-default"
                  />
                  自动扫描
                </label>
                <fieldset
                  aria-label="显示模式"
                  className="m-0 inline-flex h-[34px] min-w-0 items-center gap-0.5 rounded-[10px] border-0 bg-muted p-[3px]"
                >
                  {(["detail", "compact"] as const).map((value) => (
                    <button
                      key={value}
                      type="button"
                      aria-pressed={mode === value}
                      onClick={() => changeMode(value)}
                      className={`h-7 rounded-[7px] px-[11px] text-[12.5px] transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                        mode === value
                          ? "bg-background font-medium text-foreground shadow-[0_1px_2px_rgba(0,0,0,0.08),inset_0_0_0_1px_var(--border)]"
                          : "text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      {value === "detail" ? "详细" : "精简"}
                    </button>
                  ))}
                </fieldset>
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
          ) : visible.length === 0 ? (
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
                  curatorName={curatorName}
                  menuOpen={menu?.sourceId === source.id}
                  whoOpen={who?.sourceId === source.id}
                  feishu={feishuIntegration}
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
          onClose={() => setInsideId(null)}
          onChanged={() => void refresh()}
          onConfirm={(patch) => void confirmOne(insideSource, patch)}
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
    </div>
  );
}
