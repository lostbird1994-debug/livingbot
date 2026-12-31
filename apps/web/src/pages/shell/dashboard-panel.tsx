import { Button, toast } from "@livingbot/ui-web";
import { ChatMarkdown } from "@livingbot/chat-ui/web";
import {
  AlertCircle,
  ArrowDownRight,
  CheckCircle2,
  CircleDashed,
  GripVertical,
  Loader2,
  MoreHorizontal,
  Plus,
  X,
} from "lucide-react";
import type { CSSProperties, PointerEvent as ReactPointerEvent } from "react";
import { useEffect, useRef, useState } from "react";
import { BoardHtmlWidget } from "./dashboard-widget-frame";
import { NativeReport } from "./dashboard-report";
import type {
  BoardOp,
  BoardProgress,
  BoardSnapshot,
  BoardTab,
  BoardWidget,
  ConversationBoard,
} from "./use-conversation-board";

/** Height presets. The side panel always stacks cards full-width, so width spans are not used. */
const HEIGHT_PRESETS = [
  { label: "紧凑", h: 3 },
  { label: "标准", h: 4 },
  { label: "加高", h: 6 },
  { label: "超高", h: 8 },
] as const;

const ROW_HEIGHT = 64;
const ROW_GAP = 12;

function rowsToHeight(rows: number): number {
  return rows * ROW_HEIGHT + (rows - 1) * ROW_GAP;
}

/** HTML widgets grow with their content unless the person pinned a fixed height. */
function isAutoHeight(widget: BoardWidget): boolean {
  return widget.contentKind === "html" && widget.heightMode !== "fixed";
}

/**
 * Every board card spans the full panel width; only its height is chosen here. Auto-height
 * HTML widgets follow the height their document reports, so nothing is cropped or scrolled
 * inside the card.
 */
export function boardCardHeight(widget: BoardWidget, measuredHeight?: number): number {
  if (isAutoHeight(widget)) {
    return Math.min(2400, Math.max(120, measuredHeight ?? rowsToHeight(Math.max(2, widget.sizeH))));
  }
  return rowsToHeight(Math.max(1, widget.sizeH));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function websiteUrl(props: unknown): string | undefined {
  if (!isRecord(props) || typeof props.url !== "string") return undefined;
  return /^https?:\/\//i.test(props.url) ? props.url : undefined;
}

function WebsiteWidget({ props }: { props: unknown }) {
  const url = websiteUrl(props);
  if (!url) {
    return (
      <div className="flex h-full items-center justify-center p-3 text-xs text-muted-foreground">
        网页地址不可用
      </div>
    );
  }
  let host = url;
  try {
    host = new URL(url).host.replace(/^www\./i, "");
  } catch {
    // Keep the raw address when it cannot be parsed.
  }
  return (
    <div className="flex h-full min-h-0 flex-col">
      <iframe
        src={url}
        title={host}
        className="min-h-0 flex-1 border-0 bg-background"
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox"
        referrerPolicy="no-referrer"
      />
      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border/50 px-2 py-1 text-[11px] text-muted-foreground">
        <span className="min-w-0 flex-1 truncate" title={url}>
          {host}
        </span>
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="shrink-0 underline underline-offset-2 hover:text-foreground"
        >
          新标签打开
        </a>
      </div>
    </div>
  );
}

const STEP_STATUS: Record<string, { label: string; className: string }> = {
  completed: { label: "已完成", className: "text-success" },
  in_progress: { label: "进行中", className: "text-primary" },
  pending: { label: "等待中", className: "text-muted-foreground" },
};

function StepIcon({ status }: { status: string }) {
  if (status === "completed") return <CheckCircle2 size={14} className="text-success" />;
  if (status === "in_progress")
    return <Loader2 size={14} className="animate-spin text-primary" />;
  return <CircleDashed size={14} className="text-muted-foreground" />;
}

function ProgressWidget({ progress }: { progress?: BoardProgress }) {
  const card = progress?.card ?? undefined;
  const session = progress?.session;
  if (!card && !session) {
    return (
      <div className="flex h-full items-center justify-center p-3 text-xs text-muted-foreground">
        暂无进度
      </div>
    );
  }
  const steps = card?.steps ?? [];
  return (
    <div className="rk-scroll h-full space-y-3 overflow-y-auto p-3 text-xs">
      {session?.status || session?.lastRunError ? (
        <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
          {session?.status ? (
            <span className="rounded-full bg-muted px-2 py-0.5">会话状态：{session.status}</span>
          ) : null}
          {session?.hasActiveSubagentRun ? (
            <span className="rounded-full bg-muted px-2 py-0.5">子任务运行中</span>
          ) : null}
          {session?.lastRunError ? (
            <span role="alert" className="flex items-center gap-1 text-destructive">
              <AlertCircle size={12} />
              {session.lastRunError}
            </span>
          ) : null}
        </div>
      ) : null}
      {steps.length ? (
        <ol className="space-y-1.5">
          {steps.map((step, index) => {
            const meta = STEP_STATUS[step.status] ?? {
              label: step.status || "未知",
              className: "text-muted-foreground",
            };
            return (
              <li key={`${index}-${step.step}`} className="flex items-start gap-2">
                <span className="mt-0.5 shrink-0">
                  <StepIcon status={step.status} />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="break-words text-foreground">{step.step}</div>
                  <div className={`text-[11px] ${meta.className}`}>
                    {meta.label}
                    {step.outcome ? ` · ${step.outcome}` : ""}
                  </div>
                </div>
              </li>
            );
          })}
        </ol>
      ) : null}
      {card?.markdown ? (
        <div className="text-xs leading-relaxed text-foreground">
          <ChatMarkdown>{card.markdown}</ChatMarkdown>
        </div>
      ) : null}
      {!steps.length && !card?.markdown && !session?.status ? (
        <div className="text-muted-foreground">暂无进度</div>
      ) : null}
    </div>
  );
}

function UnsupportedWidget({ label }: { label: string }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-1 p-3 text-center text-xs text-muted-foreground">
      <span>暂不支持该组件</span>
      {label ? <span className="text-[11px] opacity-80">{label}</span> : null}
    </div>
  );
}

function WidgetBody({
  widget,
  conversationId,
  botId,
  progress,
  onContentHeight,
}: {
  widget: BoardWidget;
  conversationId: string;
  botId: string;
  progress?: BoardProgress;
  onContentHeight?: (height: number) => void;
}) {
  if (widget.contentKind === "html") {
    return (
      <BoardHtmlWidget
        conversationId={conversationId}
        botId={botId}
        widgetName={widget.name}
        title={widget.title ?? widget.name}
        revision={widget.revision}
        onContentHeight={onContentHeight}
      />
    );
  }
  if (widget.contentKind === "plugin") {
    if (widget.pluginKind === "session:report") return <NativeReport props={widget.props} />;
    if (widget.pluginKind === "session:website") return <WebsiteWidget props={widget.props} />;
    if (widget.pluginKind === "session:progress") return <ProgressWidget progress={progress} />;
  }
  return (
    <UnsupportedWidget
      label={widget.kindLabel ?? widget.pluginKind ?? widget.contentKind ?? "未知组件"}
    />
  );
}

function BoardWidgetCard({
  widget,
  conversationId,
  botId,
  progress,
  measuredHeight,
  onContentHeight,
  dragging,
  dropTarget,
  onDragStart,
  onDragEnd,
  onDragOverCard,
  onDragLeaveCard,
  onDropCard,
  onResize,
  onPreset,
  onToggleHeightMode,
  onRemove,
}: {
  widget: BoardWidget;
  conversationId: string;
  botId: string;
  progress?: BoardProgress;
  measuredHeight?: number;
  onContentHeight: (height: number) => void;
  dragging: boolean;
  dropTarget: boolean;
  onDragStart: (name: string) => void;
  onDragEnd: () => void;
  onDragOverCard: (name: string) => void;
  onDragLeaveCard: (name: string) => void;
  onDropCard: (name: string) => void;
  onResize: (widget: BoardWidget, sizeH: number) => void;
  onPreset: (widget: BoardWidget, sizeH: number) => void;
  onToggleHeightMode: (widget: BoardWidget) => void;
  onRemove: (widget: BoardWidget) => void;
}) {
  const title = widget.title ?? widget.name;
  const [draftRows, setDraftRows] = useState<number | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const autoHeight = isAutoHeight(widget);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen]);

  function startResize(event: ReactPointerEvent<HTMLButtonElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const handle = event.currentTarget;
    const rowStep = ROW_HEIGHT + ROW_GAP;
    const startY = event.clientY;
    const startH = Math.max(1, widget.sizeH);
    let nextH = startH;
    handle.setPointerCapture?.(event.pointerId);
    const onMove = (moveEvent: PointerEvent) => {
      nextH = Math.min(
        20,
        Math.max(1, Math.round(startH + (moveEvent.clientY - startY) / rowStep)),
      );
      setDraftRows((current) => (current === nextH ? current : nextH));
    };
    const finish = () => {
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", finish);
      handle.removeEventListener("pointercancel", finish);
      setDraftRows(null);
      if (nextH !== startH) onResize(widget, nextH);
    };
    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("pointerup", finish);
    handle.addEventListener("pointercancel", finish);
  }

  const cardStyle: CSSProperties = {
    width: "100%",
    height:
      draftRows !== null
        ? rowsToHeight(draftRows)
        : boardCardHeight(widget, measuredHeight),
  };

  return (
    <article
      data-testid={`board-widget-${widget.name}`}
      style={cardStyle}
      className={`group relative flex min-h-0 min-w-0 shrink-0 flex-col overflow-hidden rounded-xl border bg-card ${
        dropTarget
          ? "border-primary ring-1 ring-primary/40"
          : "border-border/60"
      } ${dragging ? "opacity-50" : ""}`}
      onDragOver={(event) => {
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        onDragOverCard(widget.name);
      }}
      onDragLeave={() => onDragLeaveCard(widget.name)}
      onDrop={(event) => {
        event.preventDefault();
        onDropCard(widget.name);
      }}
    >
      <header className="flex h-8 shrink-0 items-center gap-1 border-b border-border/50 bg-muted/20 px-1.5">
        <button
          type="button"
          draggable
          aria-label={`拖动 ${title}`}
          title="拖动排序"
          onDragStart={(event) => {
            event.dataTransfer.effectAllowed = "move";
            event.dataTransfer.setData("text/plain", widget.name);
            onDragStart(widget.name);
          }}
          onDragEnd={onDragEnd}
          className="grid size-5 shrink-0 cursor-grab place-items-center rounded text-muted-foreground/70 hover:text-foreground active:cursor-grabbing"
        >
          <GripVertical size={13} />
        </button>
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground/80" title={title}>
          {title}
        </span>
        <div ref={menuRef} className="relative shrink-0">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`组件菜单 ${title}`}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((value) => !value)}
            className="size-6 rounded-md text-muted-foreground"
          >
            <MoreHorizontal size={14} />
          </Button>
          {menuOpen ? (
            <div
              role="menu"
              className="absolute right-0 top-7 z-20 w-44 rounded-lg border border-border/70 bg-popover p-1 text-xs text-popover-foreground shadow-md"
            >
              <div className="px-2 py-1 text-[10px] text-muted-foreground">高度</div>
              <div className="grid grid-cols-2 gap-1 px-1 pb-1">
                {HEIGHT_PRESETS.map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    role="menuitem"
                    className="rounded-md px-2 py-1 text-left hover:bg-accent hover:text-accent-foreground"
                    onClick={() => {
                      setMenuOpen(false);
                      onPreset(widget, preset.h);
                    }}
                  >
                    {preset.label} {preset.h} 行
                  </button>
                ))}
              </div>
              <div className="my-1 h-px bg-border/60" />
              {widget.contentKind === "html" ? (
                <button
                  type="button"
                  role="menuitem"
                  className="w-full rounded-md px-2 py-1 text-left hover:bg-accent hover:text-accent-foreground"
                  onClick={() => {
                    setMenuOpen(false);
                    onToggleHeightMode(widget);
                  }}
                >
                  {autoHeight ? "改为固定高度" : "高度自适应"}
                </button>
              ) : null}
              <div className="my-1 h-px bg-border/60" />
              <button
                type="button"
                role="menuitem"
                className="w-full rounded-md px-2 py-1 text-left text-destructive hover:bg-destructive/10"
                onClick={() => {
                  setMenuOpen(false);
                  onRemove(widget);
                }}
              >
                从看板移除
              </button>
            </div>
          ) : null}
        </div>
      </header>
      <div className="relative min-h-0 flex-1 overflow-hidden">
        <WidgetBody
          widget={widget}
          conversationId={conversationId}
          botId={botId}
          progress={progress}
          onContentHeight={onContentHeight}
        />
      </div>
      <button
        type="button"
        aria-label={`调整 ${title} 高度`}
        title="拖动调整高度"
        onPointerDown={startResize}
        className="absolute bottom-0 right-0 z-10 grid size-5 cursor-nwse-resize touch-none place-items-center text-muted-foreground/50 opacity-0 transition-opacity hover:text-foreground group-hover:opacity-100 focus-visible:opacity-100"
      >
        <ArrowDownRight size={11} />
      </button>
    </article>
  );
}

function panelTabs(snapshot: BoardSnapshot | undefined): BoardTab[] {
  if (!snapshot) return [];
  if (snapshot.tabs.length) return snapshot.tabs;
  if (!snapshot.widgets.length) return [];
  return [{ tabId: snapshot.widgets[0]?.tabId ?? "main", title: "看板", position: 0 }];
}

/** The session dashboard tab: what the Bot pinned for this private chat, in its own tabs. */
export function DashboardPanel({
  conversationId,
  botId,
  board,
  fullscreen,
}: {
  conversationId: string;
  botId: string;
  board: ConversationBoard;
  fullscreen: boolean;
}) {
  const snapshot = board.snapshot;
  const tabs = panelTabs(snapshot);
  const [activeTabId, setActiveTabId] = useState<string | undefined>(undefined);
  const [tabDrag, setTabDrag] = useState<string | null>(null);
  const [editingTabId, setEditingTabId] = useState<string | null>(null);
  const [tabTitleDraft, setTabTitleDraft] = useState("");
  const [draggingWidget, setDraggingWidget] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const draggingWidgetRef = useRef<string | null>(null);
  const [savingDefault, setSavingDefault] = useState(false);
  const [measuredHeights, setMeasuredHeights] = useState<Record<string, number>>({});

  function reportContentHeight(name: string, height: number) {
    setMeasuredHeights((current) =>
      current[name] === height ? current : { ...current, [name]: height },
    );
  }

  const rawTabs = snapshot?.tabs;
  useEffect(() => {
    if (!activeTabId) return;
    if (rawTabs && !rawTabs.some((tab) => tab.tabId === activeTabId)) setActiveTabId(undefined);
  }, [rawTabs, activeTabId]);

  const activeTab = tabs.find((tab) => tab.tabId === activeTabId) ?? tabs[0];
  const knownTabIds = new Set(tabs.map((tab) => tab.tabId));
  const visible = snapshot
    ? snapshot.widgets
        .filter((widget) => {
          const tabId = knownTabIds.has(widget.tabId) ? widget.tabId : tabs[0]?.tabId;
          return tabId === activeTab?.tabId;
        })
        .sort((a, b) => a.position - b.position || a.name.localeCompare(b.name))
    : [];

  async function mutate(ops: BoardOp[]) {
    if (!ops.length) return;
    try {
      await board.applyLayout(ops);
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : "看板更新失败");
      void board.refresh();
    }
  }

  function createTab() {
    const existing = new Set(tabs.map((tab) => tab.tabId));
    let tabId = "";
    do {
      tabId = `t${Math.random().toString(36).slice(2, 8)}`;
    } while (!/^[a-z0-9-]{1,40}$/.test(tabId) || existing.has(tabId));
    const title = `新标签 ${tabs.length + 1}`;
    setActiveTabId(tabId);
    void mutate([{ kind: "tab_create", tabId, title }]);
  }

  function beginTabRename(tab: BoardTab) {
    setEditingTabId(tab.tabId);
    setTabTitleDraft(tab.title);
  }

  function commitTabRename() {
    const tabId = editingTabId;
    const draft = tabTitleDraft.trim().slice(0, 80);
    setEditingTabId(null);
    if (!tabId || !draft) return;
    const tab = tabs.find((entry) => entry.tabId === tabId);
    if (!tab || tab.title === draft) return;
    void mutate([{ kind: "tab_update", tabId, title: draft }]);
  }

  function deleteTab(tabId: string) {
    const remaining = tabs.filter((tab) => tab.tabId !== tabId);
    if (!remaining.length) return;
    if (activeTab?.tabId === tabId) setActiveTabId(remaining[0]?.tabId);
    void mutate([{ kind: "tab_delete", tabId }]);
  }

  function dropOnTab(targetTabId: string) {
    const source = tabDrag;
    setTabDrag(null);
    if (!source || source === targetTabId) return;
    const order = tabs.map((tab) => tab.tabId);
    const from = order.indexOf(source);
    const to = order.indexOf(targetTabId);
    if (from < 0 || to < 0 || from === to) return;
    const reordered = order.filter((id) => id !== source);
    reordered.splice(to, 0, source);
    if (reordered.every((id, index) => id === order[index])) return;
    void mutate([{ kind: "tabs_reorder", tabIds: reordered }]);
  }

  function startWidgetDrag(name: string) {
    draggingWidgetRef.current = name;
    setDraggingWidget(name);
  }

  function endWidgetDrag() {
    draggingWidgetRef.current = null;
    setDraggingWidget(null);
    setDropTarget(null);
  }

  function dropOnWidget(targetName: string) {
    const source = draggingWidgetRef.current;
    endWidgetDrag();
    if (!source || source === targetName) return;
    const from = visible.findIndex((widget) => widget.name === source);
    const to = visible.findIndex((widget) => widget.name === targetName);
    if (from < 0 || to < 0 || from === to) return;
    const widget = visible[from];
    if (!widget) return;
    void mutate([
      {
        kind: "widget_move",
        name: widget.name,
        tabId: widget.tabId || activeTab?.tabId,
        position: to,
      },
    ]);
  }

  function resizeWidget(widget: BoardWidget, sizeH: number) {
    void mutate([
      {
        kind: "widget_resize",
        name: widget.name,
        sizeW: widget.sizeW,
        sizeH,
        heightMode: "fixed",
      },
    ]);
  }

  function presetWidget(widget: BoardWidget, sizeH: number) {
    void mutate([
      {
        kind: "widget_resize",
        name: widget.name,
        sizeW: widget.sizeW,
        sizeH,
        heightMode: "fixed",
      },
    ]);
  }

  function toggleHeightMode(widget: BoardWidget) {
    void mutate([
      {
        kind: "widget_resize",
        name: widget.name,
        sizeW: widget.sizeW,
        sizeH: widget.sizeH,
        heightMode: isAutoHeight(widget) ? "fixed" : "auto",
      },
    ]);
  }

  function removeWidget(widget: BoardWidget) {
    void mutate([{ kind: "widget_remove", name: widget.name }]);
  }

  async function saveDefaultPresentation() {
    if (!snapshot || savingDefault) return;
    setSavingDefault(true);
    try {
      await board.updatePresentation(fullscreen ? "expanded" : "split");
      toast.success("已设为默认布局");
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : "保存失败");
    } finally {
      setSavingDefault(false);
    }
  }

  if (!snapshot) {
    return (
      <div
        data-testid="board-panel"
        className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-6 text-sm text-muted-foreground"
      >
        {board.error ? (
          <>
            <span role="alert">{board.error}</span>
            <Button variant="ghost" size="sm" onClick={() => void board.refresh()}>
              重试
            </Button>
          </>
        ) : (
          <span role="status">正在载入看板…</span>
        )}
      </div>
    );
  }

  const currentPresentation = fullscreen ? "expanded" : "split";
  const isDefaultPresentation = snapshot.presentation === currentPresentation;

  return (
    <div data-testid="board-panel" className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-1 border-b border-border/60 px-3 py-1.5">
        <div
          role="tablist"
          aria-label="看板标签"
          className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {tabs.map((tab) => {
            const active = tab.tabId === activeTab?.tabId;
            return (
              <div
                key={tab.tabId}
                draggable={editingTabId !== tab.tabId}
                onDragStart={(event) => {
                  event.dataTransfer.effectAllowed = "move";
                  event.dataTransfer.setData("text/plain", tab.tabId);
                  setTabDrag(tab.tabId);
                }}
                onDragOver={(event) => {
                  if (!tabDrag || tabDrag === tab.tabId) return;
                  event.preventDefault();
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  dropOnTab(tab.tabId);
                }}
                onDragEnd={() => setTabDrag(null)}
                className={`group/tab flex h-7 min-w-0 max-w-44 shrink-0 items-center rounded-md px-1 text-xs ${
                  active ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:bg-muted/50"
                } ${tabDrag === tab.tabId ? "opacity-50" : ""}`}
              >
                {editingTabId === tab.tabId ? (
                  <input
                    autoFocus
                    value={tabTitleDraft}
                    maxLength={80}
                    aria-label="标签名称"
                    onChange={(event) => setTabTitleDraft(event.target.value)}
                    onBlur={commitTabRename}
                    onKeyDown={(event) => {
                      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                      if (event.key === "Enter") {
                        event.preventDefault();
                        commitTabRename();
                      } else if (event.key === "Escape") {
                        setEditingTabId(null);
                      }
                    }}
                    className="h-6 w-24 min-w-0 rounded bg-background px-1.5 text-xs outline-none ring-1 ring-ring"
                  />
                ) : (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={active}
                    title={`${tab.title}（双击重命名）`}
                    onClick={() => setActiveTabId(tab.tabId)}
                    onDoubleClick={(event) => {
                      event.preventDefault();
                      beginTabRename(tab);
                    }}
                    className="min-w-0 flex-1 truncate px-1.5 py-1 text-start"
                  >
                    {tab.title}
                  </button>
                )}
                {tabs.length > 1 && editingTabId !== tab.tabId ? (
                  <button
                    type="button"
                    aria-label={`删除标签 ${tab.title}`}
                    title="删除标签"
                    onClick={() => deleteTab(tab.tabId)}
                    className="me-0.5 grid size-4 shrink-0 place-items-center rounded-full text-muted-foreground opacity-0 hover:bg-foreground/10 hover:text-foreground focus-visible:opacity-100 group-hover/tab:opacity-100"
                  >
                    <X size={10} />
                  </button>
                ) : null}
              </div>
            );
          })}
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="新建标签"
            title="新建标签"
            onClick={createTab}
            className="shrink-0 rounded-md text-muted-foreground"
          >
            <Plus size={14} />
          </Button>
        </div>
        <Button
          variant="ghost"
          size="xs"
          disabled={savingDefault || isDefaultPresentation}
          title="把当前的分屏 / 全屏布局设为这个会话的默认"
          onClick={() => void saveDefaultPresentation()}
          className="shrink-0 text-muted-foreground"
        >
          {isDefaultPresentation ? "已是默认布局" : "设为默认布局"}
        </Button>
      </div>
      {board.error ? (
        <div
          role="alert"
          className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 px-3 py-1 text-[11px] text-destructive"
        >
          <span className="min-w-0 flex-1 truncate">看板刷新失败：{board.error}</span>
          <Button variant="ghost" size="xs" onClick={() => void board.refresh()}>
            重试
          </Button>
        </div>
      ) : null}
      <div className="rk-scroll min-h-0 flex-1 overflow-y-auto p-3">
        {visible.length ? (
          <div data-board-grid className="mx-auto flex w-full max-w-[960px] flex-col gap-3">
            {visible.map((widget) => (
              <BoardWidgetCard
                key={widget.name}
                widget={widget}
                conversationId={conversationId}
                botId={botId}
                progress={snapshot.progress}
                measuredHeight={measuredHeights[widget.name]}
                onContentHeight={(height) => reportContentHeight(widget.name, height)}
                dragging={draggingWidget === widget.name}
                dropTarget={dropTarget === widget.name && draggingWidget !== widget.name}
                onDragStart={startWidgetDrag}
                onDragEnd={endWidgetDrag}
                onDragOverCard={(name) => {
                  if (dropTarget !== name) setDropTarget(name);
                }}
                onDragLeaveCard={(name) => {
                  if (dropTarget === name) setDropTarget(null);
                }}
                onDropCard={dropOnWidget}
                onResize={resizeWidget}
                onPreset={presetWidget}
                onToggleHeightMode={toggleHeightMode}
                onRemove={removeWidget}
              />
            ))}
          </div>
        ) : (
          <div className="flex h-full items-center justify-center p-6 text-xs text-muted-foreground">
            {snapshot.widgets.length ? "这个标签还没有组件" : "看板上还没有组件"}
          </div>
        )}
      </div>
    </div>
  );
}
