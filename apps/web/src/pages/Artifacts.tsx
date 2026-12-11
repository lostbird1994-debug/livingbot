import { t } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { ChatMarkdown } from "@livingbot/chat-ui/web";
import type { Artifact, Bot } from "@livingbot/contracts";
import { isAttachmentImageMimeType } from "@livingbot/contracts";
import { formatFileSize } from "@livingbot/core";
import { writeSaved } from "@livingbot/core/query";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  BotAvatar,
  Button,
  Checkbox,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  NativeSelect,
  NativeSelectOption,
  Spinner,
  ToggleGroup,
  ToggleGroupItem,
  toast,
} from "@livingbot/ui-web";
import { skipToken, useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ChevronLeft,
  Copy,
  Download,
  File,
  FileArchive,
  FileAudio,
  FileCode,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileType,
  FileVideo,
  FolderOpen,
  LayoutGrid,
  Link2,
  List,
  Lock,
  Maximize2,
  Minimize2,
  Presentation,
  Search,
  Trash2,
} from "lucide-react";
import type { ComponentProps, ReactNode, RefObject } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { IconTooltip } from "../components/IconTooltip";
import { PdfViewer } from "../components/PdfViewer";
import { SandboxedHtmlViewer } from "../components/SandboxedHtmlViewer";
import type { ArtifactKind } from "../lib/artifact-kind";
import { artifactKind, artifactLabel } from "../lib/artifact-kind";
import { decodeArtifactBase64, downloadArtifactBytes } from "../lib/artifact-open";
import { takeInitialBootstrap } from "../lib/bootstrap";
import { copyText } from "../lib/copy-text";
import { desktopBridge } from "../lib/desktop";
import { localConnected, localRpc } from "../lib/local-workbench";
import { useSpaceQueries } from "../lib/query";
import { formatRelativeTime } from "../lib/relative-time";
import { rpc } from "../lib/rpc";
import { useObjectUrl } from "../lib/use-object-url";
import { errorText } from "../lib/user-error";
import { WindowChrome } from "./WindowChrome";

type ViewMode = "grid" | "list";
type KindFilter = ArtifactKind | null;
const VIEW_MODE_STORAGE_KEY = "rakazo:artifacts-view-mode";
const LIST_PAGE_SIZE = 60;

type ArtifactSummary = Artifact & { versionCount: number };

const NO_BOTS: Bot[] = [];

function readViewMode(): ViewMode {
  try {
    return window.localStorage.getItem(VIEW_MODE_STORAGE_KEY) === "list" ? "list" : "grid";
  } catch {
    return "grid";
  }
}

function writeViewMode(mode: ViewMode): void {
  try {
    window.localStorage.setItem(VIEW_MODE_STORAGE_KEY, mode);
  } catch {
    // Preference only; ignore storage failures.
  }
}

/** The shelf's own vocabulary: one row per kind of file it holds. */
const KIND_FILTERS: { kind: ArtifactKind; label: string }[] = [
  { kind: "image", label: "图片" },
  { kind: "pdf", label: "PDF" },
  { kind: "word", label: "文档" },
  { kind: "sheet", label: "表格" },
  { kind: "slide", label: "演示" },
  { kind: "text", label: "文本" },
  { kind: "code", label: "代码" },
  { kind: "video", label: "视频" },
  { kind: "audio", label: "音频" },
  { kind: "archive", label: "压缩包" },
  { kind: "file", label: "其他" },
];

function absoluteTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString();
}

/**
 * A real path is far longer than its column, and its tail is the part that tells one folder
 * from another, so the head is what gives way. The whole path stays in the title.
 */
function shortenPath(path: string, keep = 2): string {
  const parts = path.split("/").filter(Boolean);
  if (parts.length <= keep) return path;
  return `…/${parts.slice(-keep).join("/")}`;
}

/** The listing carries the path; a file from an older record still answers for itself. */
async function artifactLocalPath(artifact: ArtifactSummary): Promise<string | null> {
  if (artifact.localPath) return artifact.localPath;
  if (!localConnected()) return null;
  try {
    const info = (await localRpc("artifacts.fileInfo", { artifactId: artifact.id })) as {
      sourcePath?: string | null;
    };
    return info.sourcePath ?? null;
  } catch {
    return null;
  }
}

/** Chromium's clipboard takes PNG only, so any picture is redrawn before it is copied. */
async function toPngBlob(bytes: Uint8Array, mimeType: string): Promise<Blob> {
  const copy = new Uint8Array(bytes);
  const bitmap = await createImageBitmap(new Blob([copy.buffer], { type: mimeType }));
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("canvas unavailable");
  context.drawImage(bitmap, 0, 0);
  return await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("no blob"))), "image/png");
  });
}

/*
 * The list's columns are one grid shared by the header and every row: a cell that hides on a
 * narrow window has to hide in both places, so the classes live here rather than twice.
 */
const COL_BOT = "hidden w-[118px] shrink-0 items-center gap-1.5 md:flex";
const COL_TIME = "hidden w-[104px] shrink-0 truncate lg:block";
const COL_PATH = "hidden w-[210px] shrink-0 truncate xl:block";
const COL_SIZE = "w-[68px] shrink-0 text-end tabular-nums";

const EMPTY_SELECTION: ReadonlySet<string> = new Set();

export function ArtifactsPage({ embedded = false }: { embedded?: boolean } = {}) {
  const { artifactId } = useParams<{ artifactId?: string }>();
  const navigate = useNavigate();
  const { t } = useLingui();
  const [activeBotId, setActiveBotId] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>(readViewMode);
  const [searchDraft, setSearchDraft] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [kindFilter, setKindFilter] = useState<KindFilter>(null);
  const [maximized, setMaximized] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<ArtifactSummary | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [trashReceipt, setTrashReceipt] = useState<{ original: string; recovery: string } | null>(
    null,
  );
  // A non-empty selection is what puts the list into picking mode; emptying it leaves.
  const [selection, setSelection] = useState<ReadonlySet<string>>(EMPTY_SELECTION);
  const [batchConfirm, setBatchConfirm] = useState(false);
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchError, setBatchError] = useState<string | null>(null);

  const queries = useSpaceQueries();
  const queryClient = useQueryClient();
  // The space's bootstrap is where the shell keeps what it last loaded, bots included.
  const bots =
    useQuery({
      queryKey: queries.bootstrap.queryKey({ input: {} }),
      queryFn: () => takeInitialBootstrap(),
      select: (bootstrap) => bootstrap.bots,
    }).data ?? NO_BOTS;
  const listingOptions = queries.artifacts.listSpace.infiniteOptions({
    input: (cursor: string | undefined) => ({
      botId: activeBotId ?? undefined,
      ...(cursor ? { cursor } : {}),
      limit: LIST_PAGE_SIZE,
    }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
  const listing = useInfiniteQuery(listingOptions);
  const items = useMemo(
    () => listing.data?.pages.flatMap((page) => page.items) ?? null,
    [listing.data],
  );
  const nextCursor = listing.data?.pages.at(-1)?.nextCursor ?? null;
  const loadingMore = listing.isFetchingNextPage;
  const loadError =
    listing.error && !listing.data ? errorText(listing.error, t`Could not load artifacts.`) : null;
  // A failed refresh over the cached list is still said; a failed next page keeps Load more.
  const refreshError =
    listing.data && listing.isRefetchError
      ? errorText(listing.error, t`Could not load artifacts.`)
      : null;

  function loadMore() {
    // A failed page keeps what is shown so Load more can be retried.
    if (nextCursor && !listing.isFetchingNextPage) void listing.fetchNextPage();
  }

  useEffect(() => {
    setMaximized(false);
  }, [artifactId]);

  const botsById = useMemo(() => new Map(bots.map((bot) => [bot.id, bot])), [bots]);

  const filteredItems = useMemo(() => {
    if (!items) return null;
    const query = searchQuery.trim().toLowerCase();
    return items.filter((item) => {
      if (kindFilter && artifactKind(item.mimeType, item.name) !== kindFilter) return false;
      if (!query) return true;
      return (
        item.name.toLowerCase().includes(query) ||
        (item.description?.toLowerCase().includes(query) ?? false)
      );
    });
  }, [items, searchQuery, kindFilter]);

  const clientFilterActive = searchQuery.trim().length > 0 || kindFilter !== null;
  const autoFetchedCursorRef = useRef<string | null>(null);

  useEffect(() => {
    autoFetchedCursorRef.current = null;
  }, [searchQuery, kindFilter, activeBotId]);

  // Search and date filters only see loaded pages, so keep paging until something matches.
  useEffect(() => {
    if (!clientFilterActive || !nextCursor || loadingMore || items === null) return;
    if (filteredItems && filteredItems.length > 0) return;
    if (autoFetchedCursorRef.current === nextCursor) return;
    autoFetchedCursorRef.current = nextCursor;
    void loadMore();
  }, [clientFilterActive, nextCursor, loadingMore, items, filteredItems]);

  function setMode(mode: ViewMode) {
    setViewMode(mode);
    writeViewMode(mode);
  }

  const usedBytes = useMemo(
    () => (items ?? []).reduce((total, item) => total + item.size, 0),
    [items],
  );
  const countLabel = nextCursor ? `${items?.length ?? 0}+ 个文件` : `${items?.length ?? 0} 个文件`;
  const selectedArtifacts = useMemo(
    () => (items ?? []).filter((item) => selection.has(item.id)),
    [items, selection],
  );

  // A selection outlives a filter change it can no longer see, so prune what is gone.
  useEffect(() => {
    if (selection.size === 0) return;
    const live = new Set((items ?? []).map((item) => item.id));
    setSelection((current) => {
      const next = new Set([...current].filter((id) => live.has(id)));
      return next.size === current.size ? current : next;
    });
  }, [items, selection]);

  function toggleSelected(id: string) {
    setSelection((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function selectAllVisible() {
    setSelection(new Set((filteredItems ?? []).map((item) => item.id)));
  }

  /**
   * One deletion path for both dialogs: the rows leave the cache as soon as the service
   * confirms each file is gone, so a partial failure still shows what actually went.
   */
  async function removeArtifacts(targets: ArtifactSummary[]): Promise<string[]> {
    const gone: string[] = [];
    for (const artifact of targets) {
      if (localConnected()) await localRpc("artifacts.remove", { artifactId: artifact.id });
      else await rpc.artifacts.remove({ artifactId: artifact.id });
      gone.push(artifact.id);
    }
    return gone;
  }

  async function dropFromListing(ids: string[]) {
    const dropped = new Set(ids);
    await writeSaved(queryClient, listingOptions.queryKey, (current) => ({
      pages: (current?.pages ?? []).map((page) => ({
        ...page,
        items: page.items.filter((item) => !dropped.has(item.id)),
      })),
      pageParams: current?.pageParams ?? [],
    }));
    // Listings for other bots may hold them too; they refresh when next shown.
    void queryClient.invalidateQueries({
      queryKey: queries.artifacts.listSpace.key(),
      refetchType: "none",
    });
  }

  async function confirmDelete() {
    if (!pendingDelete) return;
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      if (localConnected()) {
        const receipt = (await localRpc("artifacts.remove", { artifactId: pendingDelete.id })) as {
          original: string;
          recovery: string;
        };
        setTrashReceipt(receipt);
        await dropFromListing([pendingDelete.id]);
      } else {
        await removeArtifacts([pendingDelete]);
        await dropFromListing([pendingDelete.id]);
      }
      if (artifactId === pendingDelete.id) navigate("/app/artifacts");
      setPendingDelete(null);
    } catch (error) {
      setDeleteError(errorText(error, t`Could not delete this artifact.`));
    } finally {
      setDeleteBusy(false);
    }
  }

  async function confirmBatchDelete() {
    if (selectedArtifacts.length === 0) return;
    setBatchBusy(true);
    setBatchError(null);
    let gone: string[] = [];
    try {
      gone = await removeArtifacts(selectedArtifacts);
      await dropFromListing(gone);
      setSelection(
        new Set(selectedArtifacts.filter((item) => !gone.includes(item.id)).map((item) => item.id)),
      );
      setBatchConfirm(false);
      toast.success(`已删除 ${gone.length} 个文件`);
      if (artifactId && gone.includes(artifactId)) navigate("/app/artifacts");
    } catch (error) {
      if (gone.length > 0) await dropFromListing(gone).catch(() => undefined);
      setSelection((current) => {
        const next = new Set(current);
        for (const id of gone) next.delete(id);
        return next;
      });
      setBatchError(errorText(error, "部分文件删除失败，请重试。"));
    } finally {
      setBatchBusy(false);
    }
  }

  /** Copy the file where the platform can, and its path where it cannot. */
  async function copyArtifact(artifact: ArtifactSummary) {
    try {
      const data = await rpc.artifacts.getById({ artifactId: artifact.id });
      const bytes = decodeArtifactBase64(data.contentBase64);
      if (!bytes) throw new Error("读取失败");
      if (artifact.mimeType.startsWith("text/")) {
        await copyText(new TextDecoder().decode(bytes));
        toast.success("已复制内容");
        return;
      }
      if (artifact.mimeType.startsWith("image/")) {
        const png = await toPngBlob(bytes, artifact.mimeType);
        await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
        toast.success("已复制图片");
        return;
      }
      throw new Error("unsupported");
    } catch {
      const path = await artifactLocalPath(artifact);
      if (!path) {
        toast.error("这个文件无法复制");
        return;
      }
      await copyText(path);
      toast.success("这类文件不能放进剪贴板，已复制路径");
    }
  }

  async function copyArtifactPath(artifact: ArtifactSummary) {
    const path = await artifactLocalPath(artifact);
    if (!path) {
      toast.error("这个文件没有本机路径");
      return;
    }
    await copyText(path);
    toast.success("已复制路径");
  }

  async function revealArtifact(artifact: ArtifactSummary) {
    if (!localConnected()) {
      toast.error("只有本机文件能打开所在文件夹");
      return;
    }
    try {
      await localRpc("artifacts.fileAction", { artifactId: artifact.id, action: "reveal" });
    } catch (error) {
      toast.error(errorText(error, "无法打开所在文件夹"));
    }
  }

  /** The menu speaks in verbs; the page decides what each one costs. */
  function openMenuAction(action: "copy" | "copyPath" | "reveal", artifact: ArtifactSummary) {
    if (action === "copy") void copyArtifact(artifact);
    else if (action === "copyPath") void copyArtifactPath(artifact);
    else void revealArtifact(artifact);
  }

  return (
    <div className="flex h-full min-w-0 bg-background text-foreground/90">
      <ArtifactShelf
        bots={bots}
        activeBotId={activeBotId}
        kindFilter={kindFilter}
        searchDraft={searchDraft}
        usedBytes={usedBytes}
        countLabel={countLabel}
        onSearchDraft={setSearchDraft}
        onSearch={() => setSearchQuery(searchDraft.trim())}
        onPickBot={(botId) => setActiveBotId((current) => (current === botId ? null : botId))}
        onPickKind={(kind) => setKindFilter((current) => (current === kind ? null : kind))}
        onPickAll={() => {
          setActiveBotId(null);
          setKindFilter(null);
        }}
      />
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="app-drag px-4 py-4 md:px-6">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
            <div className="flex items-center gap-2">
              {/* This route is the window's leading edge, so Electron window controls sit in the header. */}
              {!embedded && desktopBridge() ? <WindowChrome /> : null}
              {!embedded ? (
                <Link
                  to="/app"
                  className="app-no-drag flex shrink-0 items-center gap-0.5 rounded-lg py-1 pe-1.5 text-[13px] font-medium text-muted-foreground hover:bg-accent hover:text-accent-foreground"
                >
                  <ChevronLeft size={16} strokeWidth={1.9} aria-hidden="true" />
                  <Trans>Bots</Trans>
                </Link>
              ) : null}
              <h1 className={embedded ? "text-[15px] font-medium" : "text-heading2 font-semibold"}>
                {embedded ? "产出" : <Trans>Artifacts</Trans>}
              </h1>
            </div>
            <div className="app-no-drag flex shrink-0 items-center gap-2">
              {!artifactId ? (
                <ToggleGroup
                  value={[viewMode]}
                  onValueChange={([next]) => {
                    if (next) setMode(next as ViewMode);
                  }}
                  spacing={1}
                  size="sm"
                  className="rounded-lg border border-border p-0.5"
                >
                  <IconTooltip label={t`Card view`}>
                    <ToggleGroupItem
                      value="grid"
                      aria-label={t`Card view`}
                      className="size-7 min-w-7 rounded-md px-0 text-muted-foreground aria-pressed:bg-accent aria-pressed:text-accent-foreground"
                    >
                      <LayoutGrid size={15} strokeWidth={1.9} />
                    </ToggleGroupItem>
                  </IconTooltip>
                  <IconTooltip label={t`List view`}>
                    <ToggleGroupItem
                      value="list"
                      aria-label={t`List view`}
                      className="size-7 min-w-7 rounded-md px-0 text-muted-foreground aria-pressed:bg-accent aria-pressed:text-accent-foreground"
                    >
                      <List size={15} strokeWidth={1.9} />
                    </ToggleGroupItem>
                  </IconTooltip>
                </ToggleGroup>
              ) : null}
            </div>
          </div>
        </header>

        {refreshError ? (
          <p role="alert" className="px-6 py-2 text-sm text-destructive">
            {refreshError}
          </p>
        ) : null}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {artifactId ? (
            <>
              {!maximized ? (
                <IndexPane
                  items={filteredItems}
                  loadError={loadError}
                  botsById={botsById}
                  selectedId={artifactId}
                  onRequestDelete={setPendingDelete}
                  nextCursor={nextCursor}
                  loadingMore={loadingMore}
                  onLoadMore={loadMore}
                />
              ) : null}
              <PreviewPane
                key={artifactId}
                artifactId={artifactId}
                maximized={maximized}
                onToggleMaximize={() => setMaximized((value) => !value)}
              />
            </>
          ) : (
            <BrowsingPane
              items={filteredItems}
              loadError={loadError}
              viewMode={viewMode}
              botsById={botsById}
              onRequestDelete={setPendingDelete}
              onOpenMenuAction={openMenuAction}
              selection={selection}
              onPick={toggleSelected}
              onSelectAll={selectAllVisible}
              onStopPicking={() => setSelection(EMPTY_SELECTION)}
              onRequestBatchDelete={() => setBatchConfirm(true)}
              nextCursor={nextCursor}
              loadingMore={loadingMore}
              onLoadMore={loadMore}
            />
          )}
        </div>

        {trashReceipt ? (
          <p
            role="status"
            className="break-all border-t border-border px-5 py-3 text-sm text-muted-foreground"
          >
            已移入废纸篓：{trashReceipt.original}
            <br />
            恢复位置：{trashReceipt.recovery}
          </p>
        ) : null}
      </div>
      {pendingDelete ? (
        <AlertDialog
          open
          onOpenChange={(open) => {
            if (!open && !deleteBusy) setPendingDelete(null);
          }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                <Trans>Delete "{pendingDelete.name}"?</Trans>
              </AlertDialogTitle>
              <AlertDialogDescription>
                {localConnected() ? (
                  "文件将移入 macOS 废纸篓，可恢复。"
                ) : pendingDelete.versionCount > 1 ? (
                  <Trans>
                    This deletes all {pendingDelete.versionCount} versions of this artifact. This
                    can't be undone.
                  </Trans>
                ) : (
                  <Trans>This can't be undone.</Trans>
                )}
              </AlertDialogDescription>
            </AlertDialogHeader>
            {deleteError ? <p className="text-[13.5px] text-destructive">{deleteError}</p> : null}
            <AlertDialogFooter>
              <AlertDialogCancel disabled={deleteBusy}>
                <Trans>Cancel</Trans>
              </AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                disabled={deleteBusy}
                onClick={() => void confirmDelete()}
              >
                {deleteBusy ? <Trans>Deleting…</Trans> : <Trans>Delete</Trans>}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      ) : null}
      {batchConfirm ? (
        <AlertDialog
          open
          onOpenChange={(open) => {
            if (!open && !batchBusy) setBatchConfirm(false);
          }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{`删除选中的 ${selectedArtifacts.length} 个文件？`}</AlertDialogTitle>
              <AlertDialogDescription>
                {localConnected() ? "文件将移入 macOS 废纸篓，可恢复。" : "此操作无法撤销。"}
              </AlertDialogDescription>
            </AlertDialogHeader>
            {batchError ? <p className="text-[13.5px] text-destructive">{batchError}</p> : null}
            <AlertDialogFooter>
              <AlertDialogCancel disabled={batchBusy}>
                <Trans>Cancel</Trans>
              </AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                disabled={batchBusy}
                onClick={() => void confirmBatchDelete()}
              >
                {batchBusy ? <Trans>Deleting…</Trans> : <Trans>Delete</Trans>}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      ) : null}
    </div>
  );
}

function BrowsingPane({
  items,
  loadError,
  viewMode,
  botsById,
  onRequestDelete,
  onOpenMenuAction,
  selection,
  onPick,
  onSelectAll,
  onStopPicking,
  onRequestBatchDelete,
  nextCursor,
  loadingMore,
  onLoadMore,
}: {
  items: ArtifactSummary[] | null;
  loadError: string | null;
  viewMode: ViewMode;
  botsById: Map<string, Bot>;
  onRequestDelete: (artifact: ArtifactSummary) => void;
  onOpenMenuAction: (action: "copy" | "copyPath" | "reveal", artifact: ArtifactSummary) => void;
  selection: ReadonlySet<string>;
  onPick: (id: string) => void;
  onSelectAll: () => void;
  onStopPicking: () => void;
  onRequestBatchDelete: () => void;
  nextCursor: string | null;
  loadingMore: boolean;
  onLoadMore: () => void;
}) {
  if (items === null) {
    return (
      <div className="grid flex-1 place-items-center text-sm text-muted-foreground/80">
        {loadError ?? <Spinner aria-label={t`Loading…`} />}
      </div>
    );
  }
  if (items.length === 0) {
    return (
      <EmptyArtifacts
        className="grid flex-1 place-items-center text-sm text-muted-foreground/80"
        nextCursor={nextCursor}
        loadingMore={loadingMore}
        onLoadMore={onLoadMore}
      />
    );
  }
  const cardGrid = "grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-4";
  const picking = selection.size > 0;
  const allPicked = items.every((item) => selection.has(item.id));
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
      {picking ? (
        <div className="sticky top-0 z-10 -mx-4 mb-1 flex items-center gap-3 bg-background px-4 py-2 text-[12.5px]">
          <Checkbox
            checked={allPicked}
            onCheckedChange={(checked) => (checked ? onSelectAll() : onStopPicking())}
            aria-label={allPicked ? "取消全选" : "全选"}
          />
          <span className="text-muted-foreground">已选 {selection.size} 个</span>
          <span className="flex-1" />
          <Button variant="ghost" size="sm" onClick={onStopPicking}>
            取消
          </Button>
          <Button variant="destructive" size="sm" onClick={onRequestBatchDelete}>
            <Trash2 size={14} strokeWidth={1.9} />
            删除
          </Button>
        </div>
      ) : null}
      {viewMode === "grid" ? (
        <div className={cardGrid}>
          {items.map((item) => (
            <ArtifactCard
              key={item.id}
              artifact={item}
              bot={item.botId ? botsById.get(item.botId) : undefined}
              picking={picking}
              picked={selection.has(item.id)}
              onPick={onPick}
              onOpenMenuAction={onOpenMenuAction}
              onRequestDelete={onRequestDelete}
            />
          ))}
        </div>
      ) : (
        <div>
          {picking ? null : (
            <div className="sticky top-0 z-10 flex items-center gap-3 bg-background px-3 py-2 text-[11.5px] font-medium text-muted-foreground">
              <span className="min-w-0 flex-1">文件名</span>
              <span className={COL_BOT}>Bot</span>
              <span className={COL_TIME}>创建时间</span>
              <span className={COL_PATH}>位置</span>
              <span className={COL_SIZE}>大小</span>
              <span className="w-6 shrink-0" />
            </div>
          )}
          {items.map((item) => (
            <ArtifactTableRow
              key={item.id}
              artifact={item}
              bot={item.botId ? botsById.get(item.botId) : undefined}
              picking={picking}
              picked={selection.has(item.id)}
              onPick={onPick}
              onOpenMenuAction={onOpenMenuAction}
              onRequestDelete={onRequestDelete}
            />
          ))}
        </div>
      )}
      {nextCursor ? <LoadMoreButton loading={loadingMore} onClick={onLoadMore} /> : null}
    </div>
  );
}

function LoadMoreButton({ loading, onClick }: { loading: boolean; onClick: () => void }) {
  return (
    <div className="mt-4 flex justify-center">
      <Button
        variant="outline"
        size="sm"
        disabled={loading}
        onClick={onClick}
        aria-label={t`Load more`}
      >
        {loading ? <Spinner aria-label={t`Loading…`} /> : null}
        <Trans>Load more</Trans>
      </Button>
    </div>
  );
}

function EmptyArtifacts({
  className,
  nextCursor,
  loadingMore,
  onLoadMore,
}: {
  className: string;
  nextCursor: string | null;
  loadingMore: boolean;
  onLoadMore: () => void;
}) {
  if (!nextCursor) {
    return (
      <div className={className}>
        <Trans>No artifacts found.</Trans>
      </div>
    );
  }
  return (
    <div className={className}>
      <div className="flex flex-col items-center gap-3">
        <span>
          {loadingMore ? (
            <Spinner aria-label={t`Loading…`} />
          ) : (
            <Trans>No matching artifacts on this page.</Trans>
          )}
        </span>
        <LoadMoreButton loading={loadingMore} onClick={onLoadMore} />
      </div>
    </div>
  );
}

function IndexPane({
  items,
  loadError,
  botsById,
  selectedId,
  onRequestDelete,
  nextCursor,
  loadingMore,
  onLoadMore,
}: {
  items: ArtifactSummary[] | null;
  loadError: string | null;
  botsById: Map<string, Bot>;
  selectedId: string;
  onRequestDelete: (artifact: ArtifactSummary) => void;
  nextCursor: string | null;
  loadingMore: boolean;
  onLoadMore: () => void;
}) {
  return (
    <aside className="flex w-[320px] shrink-0 flex-col overflow-y-auto border-e border-border">
      {items === null ? (
        <div className="grid flex-1 place-items-center p-6 text-center text-sm text-muted-foreground/80">
          {loadError ?? <Spinner aria-label={t`Loading…`} />}
        </div>
      ) : items.length === 0 ? (
        <EmptyArtifacts
          className="grid flex-1 place-items-center p-6 text-center text-sm text-muted-foreground/80"
          nextCursor={nextCursor}
          loadingMore={loadingMore}
          onLoadMore={onLoadMore}
        />
      ) : (
        <div className="flex flex-col divide-y divide-border">
          {items.map((item) => (
            <ArtifactRow
              key={item.id}
              artifact={item}
              bot={item.botId ? botsById.get(item.botId) : undefined}
              active={item.id === selectedId}
              onRequestDelete={onRequestDelete}
            />
          ))}
          {nextCursor ? (
            <div className="p-3">
              <LoadMoreButton loading={loadingMore} onClick={onLoadMore} />
            </div>
          ) : null}
        </div>
      )}
    </aside>
  );
}

/**
 * The shelf beside the files: what to search for, which kind to show, whose work to show.
 * Picking the same row twice clears it, so a filter never needs a second control to undo.
 */
function ArtifactShelf({
  bots,
  activeBotId,
  kindFilter,
  searchDraft,
  usedBytes,
  countLabel,
  onSearchDraft,
  onSearch,
  onPickBot,
  onPickKind,
  onPickAll,
}: {
  bots: Bot[];
  activeBotId: string | null;
  kindFilter: KindFilter;
  searchDraft: string;
  usedBytes: number;
  countLabel: string;
  onSearchDraft: (value: string) => void;
  onSearch: () => void;
  onPickBot: (botId: string) => void;
  onPickKind: (kind: ArtifactKind) => void;
  onPickAll: () => void;
}) {
  return (
    <aside className="flex w-[260px] shrink-0 flex-col border-e border-border bg-background">
      <form
        className="flex items-center gap-1.5 p-3"
        onSubmit={(event) => {
          event.preventDefault();
          onSearch();
        }}
      >
        <div className="relative min-w-0 flex-1">
          <Search
            size={13}
            strokeWidth={2}
            className="pointer-events-none absolute start-2.5 top-1/2 -translate-y-1/2 text-muted-foreground"
          />
          <input
            type="search"
            value={searchDraft}
            onChange={(event) => onSearchDraft(event.target.value)}
            placeholder="搜索产出"
            aria-label="搜索产出"
            className="w-full rounded-lg border border-border bg-background py-1.5 ps-7 pe-2 text-[12.5px] outline-none focus:border-ring"
          />
        </div>
        {/* The button reads the same field, so Enter and the button agree on what was typed. */}
        <Button variant="outline" size="icon-sm" aria-label="搜索" onClick={onSearch}>
          <Search size={14} strokeWidth={2} />
        </Button>
      </form>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
        <ShelfRow active={activeBotId === null && kindFilter === null} onClick={onPickAll}>
          全部产出
        </ShelfRow>

        <ShelfHeading>分类</ShelfHeading>
        {KIND_FILTERS.map((entry) => (
          <ShelfRow
            key={entry.kind}
            active={kindFilter === entry.kind}
            onClick={() => onPickKind(entry.kind)}
          >
            {entry.label}
          </ShelfRow>
        ))}

        {bots.length > 0 ? (
          <>
            <ShelfHeading>按 Bot</ShelfHeading>
            {bots.map((bot) => (
              <ShelfRow
                key={bot.id}
                active={activeBotId === bot.id}
                onClick={() => onPickBot(bot.id)}
              >
                <BotAvatar
                  avatarSet={bot.avatarSet}
                  color={bot.color}
                  identity={bot.id}
                  size={14}
                />
                <span className="min-w-0 truncate">{bot.name}</span>
              </ShelfRow>
            ))}
          </>
        ) : null}
      </div>

      <p className="flex items-baseline justify-between gap-2 border-t border-border/70 px-3 py-2.5 text-[11.5px] text-muted-foreground">
        <span className="truncate">已使用 {formatFileSize(usedBytes)}</span>
        <span className="shrink-0">{countLabel}</span>
      </p>
    </aside>
  );
}

function ShelfHeading({ children }: { children: ReactNode }) {
  return <p className="px-2 pb-1 pt-4 text-[11px] font-medium text-muted-foreground">{children}</p>;
}

function ShelfRow({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-start text-[12.5px] ${
        active
          ? "bg-accent font-medium text-accent-foreground"
          : "text-foreground/85 hover:bg-accent/50"
      }`}
    >
      {children}
    </button>
  );
}

/** Loads a card's bytes only once the card is near the viewport. */
function useNearViewport<T extends HTMLElement>(): [RefObject<T | null>, boolean] {
  const ref = useRef<T | null>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (near) return;
    const node = ref.current;
    if (!node || typeof IntersectionObserver === "undefined") {
      setNear(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setNear(true);
          observer.disconnect();
        }
      },
      { rootMargin: "300px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [near]);
  return [ref, near];
}

/** A picture says what it is without being opened, so images get a real thumbnail. */
function ArtifactThumbnail({ artifact }: { artifact: ArtifactSummary }) {
  const queries = useSpaceQueries();
  const [ref, near] = useNearViewport<HTMLDivElement>();
  const query = useQuery(
    queries.artifacts.getById.queryOptions({
      input: near ? { artifactId: artifact.id } : skipToken,
    }),
  );
  const bytes = useMemo(
    () => (query.data ? (decodeArtifactBase64(query.data.contentBase64) ?? null) : null),
    [query.data],
  );
  return (
    <div ref={ref} className="relative aspect-[4/3] w-full overflow-hidden bg-muted">
      {bytes && bytes.byteLength > 0 ? (
        <ThumbnailImage bytes={bytes} mimeType={artifact.mimeType} name={artifact.name} />
      ) : (
        <span className="grid size-full place-items-center text-muted-foreground/50">
          <FileImage size={22} strokeWidth={1.6} aria-hidden="true" />
        </span>
      )}
    </div>
  );
}

function ThumbnailImage({
  bytes,
  mimeType,
  name,
}: {
  bytes: Uint8Array;
  mimeType: string;
  name: string;
}) {
  const url = useObjectUrl(bytes, mimeType);
  if (!url) return null;
  return <img src={url} alt={name} className="size-full object-cover" />;
}

function ArtifactCard({
  artifact,
  bot,
  picking,
  picked,
  onPick,
  onOpenMenuAction,
  onRequestDelete,
}: {
  artifact: ArtifactSummary;
  bot: Bot | undefined;
  picking?: boolean;
  picked?: boolean;
  onPick: (id: string) => void;
  onOpenMenuAction: (action: "copy" | "copyPath" | "reveal", artifact: ArtifactSummary) => void;
  onRequestDelete: (artifact: ArtifactSummary) => void;
}) {
  const { t } = useLingui();
  const isPicture = artifactKind(artifact.mimeType, artifact.name) === "image";
  const badges = (
    <div className="flex items-center gap-1.5">
      {artifact.versionCount > 1 ? (
        <span className="rounded-md bg-muted px-2 py-1 text-[11px] font-semibold text-muted-foreground">
          {`v${artifact.version}`}
        </span>
      ) : null}
      <span className="rounded-md bg-muted px-2 py-1 text-[11px] font-semibold text-muted-foreground">
        {artifactLabel(artifact.mimeType, artifact.name)}
      </span>
    </div>
  );
  return (
    <ArtifactContextMenu
      artifact={artifact}
      onOpenMenuAction={onOpenMenuAction}
      onRequestDelete={onRequestDelete}
      triggerClassName={`group relative block rounded-2xl ${picked ? "ring-2 ring-primary" : ""}`}
    >
      <Link
        to={`/app/artifacts/${artifact.id}`}
        onClick={(event) => {
          if (!picking) return;
          event.preventDefault();
          onPick(artifact.id);
        }}
        className="flex h-full flex-col overflow-hidden rounded-2xl border border-border bg-card text-foreground hover:bg-accent/40"
      >
        {isPicture ? (
          <div className="relative">
            <ArtifactThumbnail artifact={artifact} />
            <div className="absolute end-2 top-2">{badges}</div>
          </div>
        ) : (
          <div className="flex items-start justify-between px-4 pt-4">
            <span
              data-artifact-kind={artifactKind(artifact.mimeType, artifact.name)}
              className="artifact-icon grid h-9 w-9 place-items-center rounded-[10px]"
            >
              <ArtifactMimeIcon mimeType={artifact.mimeType} name={artifact.name} />
            </span>
            {badges}
          </div>
        )}
        <div className="min-w-0 px-4 pb-3 pt-3">
          <div className="truncate text-[14.5px] font-semibold">{artifact.name}</div>
          {artifact.description ? (
            <div className="mt-1 line-clamp-2 text-[13px] leading-relaxed text-muted-foreground">
              {artifact.description}
            </div>
          ) : null}
        </div>
        <div className="mt-auto flex items-center gap-2 px-4 pb-4 text-[12px] text-muted-foreground">
          {bot ? (
            <>
              <BotAvatar avatarSet={bot.avatarSet} color={bot.color} identity={bot.id} size={20} />
              <span className="min-w-0 flex-1 truncate">{bot.name}</span>
            </>
          ) : (
            <span className="flex-1" />
          )}
          <span className="shrink-0">{formatRelativeTime(artifact.createdAt)}</span>
        </div>
      </Link>
      {picking ? (
        <span className="pointer-events-none absolute start-3 top-3 grid size-5 place-items-center rounded-full bg-background/90">
          <Checkbox checked={Boolean(picked)} aria-label={`选择 ${artifact.name}`} />
        </span>
      ) : (
        <IconTooltip label={t`Delete ${artifact.name}`}>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t`Delete ${artifact.name}`}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onRequestDelete(artifact);
            }}
            className="absolute bottom-3 end-3 bg-card text-muted-foreground opacity-0 hover:bg-destructive/10 hover:text-destructive group-hover:opacity-100 group-focus-within:opacity-100"
          >
            <Trash2 strokeWidth={1.9} />
          </Button>
        </IconTooltip>
      )}
    </ArtifactContextMenu>
  );
}

/**
 * Right-clicking a file offers the same four things wherever it appears, so the menu wraps the
 * row or card instead of each layout growing its own copy.
 */
function ArtifactContextMenu({
  artifact,
  triggerClassName,
  triggerProps,
  onOpenMenuAction,
  onRequestDelete,
  children,
}: {
  artifact: ArtifactSummary;
  triggerClassName: string;
  triggerProps?: Omit<ComponentProps<typeof ContextMenuTrigger>, "className" | "children">;
  onOpenMenuAction: (action: "copy" | "copyPath" | "reveal", artifact: ArtifactSummary) => void;
  onRequestDelete: (artifact: ArtifactSummary) => void;
  children: ReactNode;
}) {
  const revealable = localConnected() || Boolean(artifact.localPath);
  return (
    <ContextMenu>
      <ContextMenuTrigger className={triggerClassName} {...triggerProps}>
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent className="min-w-44 whitespace-nowrap">
        <ContextMenuItem onClick={() => onOpenMenuAction("copy", artifact)}>
          <Copy />
          复制
        </ContextMenuItem>
        <ContextMenuItem onClick={() => onOpenMenuAction("copyPath", artifact)}>
          <Link2 />
          复制路径
        </ContextMenuItem>
        {revealable ? (
          <ContextMenuItem onClick={() => onOpenMenuAction("reveal", artifact)}>
            <FolderOpen />
            打开文件夹
          </ContextMenuItem>
        ) : null}
        <ContextMenuSeparator />
        <ContextMenuItem variant="destructive" onClick={() => onRequestDelete(artifact)}>
          <Trash2 />
          删除
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

/** The shelf's list: one line per file, with the columns the header promises. */
function ArtifactTableRow({
  artifact,
  bot,
  active,
  picked,
  picking,
  onPick,
  onOpenMenuAction,
  onRequestDelete,
}: {
  artifact: ArtifactSummary;
  bot: Bot | undefined;
  active?: boolean;
  picked?: boolean;
  picking?: boolean;
  onPick: (id: string) => void;
  onOpenMenuAction: (action: "copy" | "copyPath" | "reveal", artifact: ArtifactSummary) => void;
  onRequestDelete: (artifact: ArtifactSummary) => void;
}) {
  const { t } = useLingui();
  const path = artifact.localPath ?? "";
  const longPress = useLongPress(() => onPick(artifact.id));

  return (
    <ArtifactContextMenu
      artifact={artifact}
      onOpenMenuAction={onOpenMenuAction}
      onRequestDelete={onRequestDelete}
      triggerClassName={`group relative block rounded-lg ${
        picked || active ? "bg-accent/70" : "hover:bg-accent/50"
      }`}
      triggerProps={{
        onPointerDown: longPress.onPointerDown,
        onPointerUp: longPress.onPointerUp,
        onPointerLeave: longPress.onPointerCancel,
        onPointerCancel: longPress.onPointerCancel,
      }}
    >
      <Link
        to={`/app/artifacts/${artifact.id}`}
        onClick={(event) => {
          if (picking || longPress.consumeClick()) {
            event.preventDefault();
            if (picking) onPick(artifact.id);
          }
        }}
        className="flex items-center gap-3 py-2 ps-3 pe-10 text-[12.5px]"
      >
        {picking ? (
          <Checkbox
            checked={Boolean(picked)}
            aria-label={`选择 ${artifact.name}`}
            className="pointer-events-none shrink-0"
          />
        ) : null}
        <span className="flex min-w-0 flex-1 items-center gap-2">
          <span
            data-artifact-kind={artifactKind(artifact.mimeType, artifact.name)}
            className="artifact-icon grid size-6 shrink-0 place-items-center rounded-[7px]"
          >
            <ArtifactMimeIcon mimeType={artifact.mimeType} name={artifact.name} small />
          </span>
          <span className="min-w-0 truncate font-medium text-foreground">{artifact.name}</span>
          {artifact.versionCount > 1 ? (
            <span className="shrink-0 rounded-md bg-muted px-1.5 py-0.5 text-[10.5px] font-semibold text-muted-foreground">
              {`v${artifact.version}`}
            </span>
          ) : null}
        </span>
        <span className={`${COL_BOT} text-muted-foreground`}>
          {bot ? (
            <>
              <BotAvatar avatarSet={bot.avatarSet} color={bot.color} identity={bot.id} size={14} />
              <span className="min-w-0 truncate">{bot.name}</span>
            </>
          ) : (
            <span />
          )}
        </span>
        <span
          className={`${COL_TIME} text-muted-foreground`}
          title={absoluteTime(artifact.createdAt)}
        >
          {formatRelativeTime(artifact.createdAt)}
        </span>
        <span className={`${COL_PATH} text-muted-foreground`} title={path || undefined}>
          {path ? shortenPath(path) : "—"}
        </span>
        <span className={`${COL_SIZE} text-muted-foreground`}>{formatFileSize(artifact.size)}</span>
      </Link>
      {picking ? null : (
        <IconTooltip label={t`Delete ${artifact.name}`}>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t`Delete ${artifact.name}`}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onRequestDelete(artifact);
            }}
            className="absolute end-2 top-1/2 -translate-y-1/2 text-muted-foreground opacity-0 hover:bg-destructive/10 hover:text-destructive group-hover:opacity-100 group-focus-within:opacity-100"
          >
            <Trash2 strokeWidth={1.9} />
          </Button>
        </IconTooltip>
      )}
    </ArtifactContextMenu>
  );
}

/**
 * Press and hold to start picking. The click that ends the hold belongs to the gesture, not to
 * the row, so it is swallowed once rather than opening whatever was held down.
 */
function useLongPress(onLongPress: () => void) {
  const timer = useRef<number | null>(null);
  const fired = useRef(false);

  function cancel() {
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = null;
  }

  useEffect(() => cancel, []);

  return {
    onPointerDown() {
      fired.current = false;
      cancel();
      timer.current = window.setTimeout(() => {
        fired.current = true;
        onLongPress();
      }, 500);
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    consumeClick() {
      if (!fired.current) return false;
      fired.current = false;
      return true;
    },
  };
}

function ArtifactRow({
  artifact,
  bot,
  active,
  onRequestDelete,
}: {
  artifact: ArtifactSummary;
  bot: Bot | undefined;
  active?: boolean;
  onRequestDelete: (artifact: ArtifactSummary) => void;
}) {
  const { t } = useLingui();
  return (
    <div className={`group relative ${active ? "bg-accent/60" : "hover:bg-accent/40"}`}>
      <Link to={`/app/artifacts/${artifact.id}`} className="flex flex-col gap-1 px-4 py-3 pe-10">
        <div className="flex items-center gap-2">
          <span
            data-artifact-kind={artifactKind(artifact.mimeType, artifact.name)}
            className="artifact-icon grid h-6 w-6 shrink-0 place-items-center rounded-[7px]"
          >
            <ArtifactMimeIcon mimeType={artifact.mimeType} name={artifact.name} small />
          </span>
          <span className="min-w-0 flex-1 truncate text-[13.5px] font-medium">{artifact.name}</span>
          {artifact.versionCount > 1 ? (
            <span className="shrink-0 rounded-md bg-muted px-1.5 py-0.5 text-[10.5px] font-semibold text-muted-foreground">
              {`v${artifact.version}`}
            </span>
          ) : null}
        </div>
        {artifact.description ? (
          <div className="ps-8 text-[12.5px] leading-snug text-muted-foreground">
            {artifact.description}
          </div>
        ) : null}
        <div className="flex items-center gap-1.5 ps-8 text-[11.5px] text-muted-foreground">
          {bot ? (
            <>
              <BotAvatar avatarSet={bot.avatarSet} color={bot.color} identity={bot.id} size={14} />
              <span className="me-1 max-w-[140px] truncate">{bot.name}</span>
            </>
          ) : null}
          <span>{formatRelativeTime(artifact.createdAt)}</span>
        </div>
      </Link>
      <IconTooltip label={t`Delete ${artifact.name}`}>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t`Delete ${artifact.name}`}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            onRequestDelete(artifact);
          }}
          className="absolute inset-y-0 end-2 my-auto text-muted-foreground opacity-0 hover:bg-destructive/10 hover:text-destructive group-hover:opacity-100 group-focus-within:opacity-100"
        >
          <Trash2 strokeWidth={1.9} />
        </Button>
      </IconTooltip>
    </div>
  );
}

/** One glyph per kind of file, so the shelf is readable without opening anything. */
const ARTIFACT_ICONS: Record<ArtifactKind, typeof File> = {
  image: FileImage,
  pdf: FileText,
  word: FileType,
  sheet: FileSpreadsheet,
  slide: Presentation,
  code: FileCode,
  text: FileText,
  video: FileVideo,
  audio: FileAudio,
  archive: FileArchive,
  file: File,
};

function ArtifactMimeIcon({
  mimeType,
  name,
  small,
}: {
  mimeType: string;
  name: string;
  small?: boolean;
}) {
  const Icon = ARTIFACT_ICONS[artifactKind(mimeType, name)];
  return <Icon size={small ? 14 : 18} strokeWidth={1.9} aria-hidden="true" />;
}

function PreviewPane({
  artifactId,
  maximized,
  onToggleMaximize,
}: {
  artifactId: string;
  maximized: boolean;
  onToggleMaximize: () => void;
}) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const versionsQuery = useQuery(
    queries.artifacts.listVersions.queryOptions({
      input: { familyId: artifactId },
    }),
  );
  const versions = versionsQuery.data ?? null;
  const [pickedVersionId, setSelectedVersionId] = useState<string | null>(null);
  const selectedVersionId =
    pickedVersionId ??
    (versions ? (versions[0]?.id ?? artifactId) : versionsQuery.isError ? artifactId : null);
  const artifactQuery = useQuery(
    queries.artifacts.getById.queryOptions({
      input: selectedVersionId ? { artifactId: selectedVersionId } : skipToken,
    }),
  );
  const bytes = useMemo(
    () => (artifactQuery.data ? decodeArtifactBase64(artifactQuery.data.contentBase64) : null),
    [artifactQuery.data],
  );
  const state:
    | { status: "loading" }
    | { status: "ready"; artifact: Artifact; bytes: Uint8Array }
    | { status: "error"; message: string } =
    artifactQuery.data && bytes
      ? { status: "ready", artifact: artifactQuery.data, bytes }
      : artifactQuery.error
        ? {
            status: "error",
            message: errorText(artifactQuery.error, t`Could not load this artifact.`),
          }
        : { status: "loading" };

  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <header className="flex items-center gap-3 border-b border-border px-6 py-3">
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[16px] font-semibold">
            {state.status === "ready" ? state.artifact.name : null}
          </h2>
          {state.status === "ready" && state.artifact.description ? (
            <p className="truncate text-[12.5px] text-muted-foreground">
              {state.artifact.description}
            </p>
          ) : null}
        </div>
        {versions && versions.length > 1 && selectedVersionId ? (
          <NativeSelect
            aria-label={t`Version`}
            className="w-auto shrink-0 text-[13px]"
            value={selectedVersionId}
            onChange={(event) => setSelectedVersionId(event.target.value)}
          >
            {versions.map((entry) => (
              <NativeSelectOption key={entry.id} value={entry.id}>
                {`v${entry.version} (${formatRelativeTime(entry.createdAt)})`}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        ) : null}
        {state.status === "ready" ? (
          <>
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                downloadArtifactBytes(state.artifact.name, state.artifact.mimeType, state.bytes)
              }
            >
              <Download className="me-1.5" size={15} strokeWidth={1.9} />
              <Trans>Download</Trans>
            </Button>
            <IconTooltip label={maximized ? t`Show list` : t`Maximize`}>
              <Button
                variant="outline"
                size="icon"
                aria-label={maximized ? t`Show list` : t`Maximize`}
                onClick={onToggleMaximize}
                className="text-muted-foreground"
              >
                {maximized ? (
                  <Minimize2 size={15} strokeWidth={1.9} />
                ) : (
                  <Maximize2 size={15} strokeWidth={1.9} />
                )}
              </Button>
            </IconTooltip>
          </>
        ) : null}
      </header>

      <div className="min-h-0 flex-1 p-5">
        {state.status === "loading" ? (
          <div className="grid h-full place-items-center text-sm text-muted-foreground/80">
            <Spinner aria-label={t`Loading…`} />
          </div>
        ) : state.status === "error" ? (
          <div className="rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-destructive">
            {state.message}
          </div>
        ) : (
          <div className="relative h-full overflow-hidden rounded-2xl border border-border">
            <ArtifactPreview artifact={state.artifact} bytes={state.bytes} />
            {state.artifact.mimeType === "text/html" ? (
              <div className="absolute bottom-3 end-3 flex items-center gap-1.5 rounded-full bg-black/70 px-2.5 py-1.5 text-[11px] text-white">
                <Lock size={12} strokeWidth={2} />
                <span>
                  <Trans>Isolated preview — no access to your account</Trans>
                </span>
              </div>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}

function ArtifactPreview({ artifact, bytes }: { artifact: Artifact; bytes: Uint8Array }) {
  if (artifact.mimeType === "text/html") {
    const html = new TextDecoder("utf-8").decode(bytes);
    return <SandboxedHtmlViewer html={html} title={artifact.name} />;
  }
  if (artifact.mimeType === "text/markdown") {
    const text = new TextDecoder("utf-8").decode(bytes);
    return (
      <div className="h-full overflow-y-auto bg-background">
        <article className="mx-auto w-full max-w-[760px] px-8 py-10 text-[16px] leading-7 text-foreground">
          <ChatMarkdown>{text}</ChatMarkdown>
        </article>
      </div>
    );
  }
  if (artifact.mimeType === "application/pdf") {
    return <PdfViewer bytes={bytes} title={artifact.name} />;
  }
  if (isAttachmentImageMimeType(artifact.mimeType)) {
    return <ImagePreview bytes={bytes} mimeType={artifact.mimeType} name={artifact.name} />;
  }
  return (
    <div className="grid h-full place-items-center px-6 text-center text-sm text-muted-foreground/80">
      <Trans>Preview isn't available for this file type — download it to view it.</Trans>
    </div>
  );
}

function ImagePreview({
  bytes,
  mimeType,
  name,
}: {
  bytes: Uint8Array;
  mimeType: string;
  name: string;
}) {
  const url = useObjectUrl(bytes, mimeType);
  if (!url) return null;
  return (
    <div className="grid h-full place-items-center overflow-auto bg-muted/40 p-4">
      <img src={url} alt={name} className="max-h-full max-w-full rounded-lg shadow-sm" />
    </div>
  );
}
