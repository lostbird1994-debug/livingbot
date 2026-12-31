import { plural, t } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type { Artifact, ArtifactKind, Bot } from "@livingbot/contracts";
import { artifactKind, artifactLabel } from "@livingbot/contracts";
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
  Presentation,
  Search,
  Trash2,
} from "lucide-react";
import type { ComponentProps, ReactNode, RefObject } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { IconTooltip } from "../components/IconTooltip";
import { decodeArtifactBase64 } from "../lib/artifact-open";
import { takeInitialBootstrap } from "../lib/bootstrap";
import { copyText } from "../lib/copy-text";
import { desktopBridge } from "../lib/desktop";
import { useOpenDocument } from "../lib/document-tabs";
import { localConnected, localRpc } from "../lib/local-workbench";
import { useSpaceQueries } from "../lib/query";
import { formatRelativeTime } from "../lib/relative-time";
import { rpc } from "../lib/rpc";
import { useObjectUrl } from "../lib/use-object-url";
import { errorText } from "../lib/user-error";
import { WindowChrome } from "./WindowChrome";

type ViewMode = "grid" | "list";
type KindFilter = ArtifactKind | null;
const VIEW_MODE_STORAGE_KEY = "livingbot:artifacts-view-mode";
const LIST_PAGE_SIZE = 60;
/** Long enough to finish a word, short enough that the list feels like it answers on its own. */
const SEARCH_DELAY_MS = 250;

type ArtifactSummary = Artifact & { versionCount: number };

const NO_BOTS: Bot[] = [];

// A list is what the shelf usually wants: the name, who made it, when, and how big, one line
// each. Cards stay one click away for whoever prefers them, and that choice is remembered.
function readViewMode(): ViewMode {
  try {
    return window.localStorage.getItem(VIEW_MODE_STORAGE_KEY) === "grid" ? "grid" : "list";
  } catch {
    return "list";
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
const KIND_FILTERS: ArtifactKind[] = [
  "image",
  "pdf",
  "word",
  "sheet",
  "slide",
  "text",
  "code",
  "video",
  "audio",
  "archive",
  "file",
];

function absoluteTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString();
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
// The list sits beside an open file, so its columns answer the width it is given rather than
// the window's: a narrow shelf keeps the name and size, a wide one earns the rest back.
const COL_BOT = "hidden w-[118px] shrink-0 items-center gap-1.5 @lg:flex";
const COL_TIME = "hidden w-[104px] shrink-0 truncate @md:block";
const COL_SIZE = "w-[68px] shrink-0 text-end tabular-nums";

const EMPTY_SELECTION: ReadonlySet<string> = new Set();

export function ArtifactsPage({
  embedded = false,
  lockedBotId,
}: { embedded?: boolean; lockedBotId?: string } = {}) {
  const { artifactId } = useParams<{ artifactId?: string }>();
  const navigate = useNavigate();
  const { t } = useLingui();
  const [activeBotId, setActiveBotId] = useState<string | null>(lockedBotId ?? null);
  const [viewMode, setViewMode] = useState<ViewMode>(readViewMode);
  const [searchDraft, setSearchDraft] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [kindFilter, setKindFilter] = useState<KindFilter>(null);
  // A file is opened beside the list, not instead of it: the shelf keeps its rows and scroll.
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
      ...(searchQuery ? { query: searchQuery } : {}),
      ...(kindFilter ? { kind: kindFilter } : {}),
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
  // A failed refresh over the cached list is still said; a failed next page is said where the
  // next rows would have gone, so the bottom of the list never goes quiet about it.
  const refreshError =
    listing.data && listing.isRefetchError
      ? errorText(listing.error, t`Could not load artifacts.`)
      : null;
  const loadMoreError = listing.isFetchNextPageError
    ? errorText(listing.error, t`Could not load more artifacts.`)
    : null;

  const loadMore = useCallback(() => {
    // A failed page keeps what is shown, so the same call both pages and retries.
    if (listing.hasNextPage && !listing.isFetchingNextPage) void listing.fetchNextPage();
  }, [listing.hasNextPage, listing.isFetchingNextPage, listing.fetchNextPage]);

  // Opening a file is a route, so the panel and the address agree: a reload, a link and the
  // back button all land on the same document. The tab it opens lives in the shell's panel.
  const openDocument = useOpenDocument();
  const openedIdRef = useRef<string | null>(null);
  // Beside a chat the file opens as a panel tab, so the address stays on the conversation.
  const openArtifact = useCallback(
    (artifact: ArtifactSummary) => {
      if (!openDocument) return;
      const target = artifact.groupId
        ? { groupId: artifact.groupId }
        : artifact.botId
          ? { botId: artifact.botId }
          : null;
      if (!target) return;
      openDocument({
        kind: "artifact",
        artifactId: artifact.id,
        name: artifact.name,
        mimeType: artifact.mimeType,
        target,
      });
    },
    [openDocument],
  );
  useEffect(() => {
    if (!artifactId) {
      openedIdRef.current = null;
      return;
    }
    if (!openDocument || openedIdRef.current === artifactId) return;
    const file = items?.find((item) => item.id === artifactId);
    if (!file) return;
    const target = file.groupId
      ? { groupId: file.groupId }
      : file.botId
        ? { botId: file.botId }
        : null;
    if (!target) return;
    openedIdRef.current = artifactId;
    openDocument({
      kind: "artifact",
      artifactId,
      name: file.name,
      mimeType: file.mimeType,
      target,
    });
  }, [artifactId, items, openDocument]);

  // A file reached by address may sit past the loaded page; its row still opens from the list.
  const routeArtifact = useQuery(
    queries.artifacts.getById.queryOptions({
      input:
        artifactId && !items?.some((item) => item.id === artifactId) ? { artifactId } : skipToken,
    }),
  );
  useEffect(() => {
    if (!artifactId || !routeArtifact.data || !openDocument) return;
    if (openedIdRef.current === artifactId) return;
    const file = routeArtifact.data;
    const target = file.groupId
      ? { groupId: file.groupId }
      : file.botId
        ? { botId: file.botId }
        : null;
    if (!target) return;
    openedIdRef.current = artifactId;
    openDocument({
      kind: "artifact",
      artifactId,
      name: file.name,
      mimeType: file.mimeType,
      target,
    });
  }, [artifactId, routeArtifact.data, openDocument]);

  // Typing is the search: the box narrows the list on its own, a beat after the last key, so a
  // word written whole is one request rather than one per letter.
  useEffect(() => {
    const typed = searchDraft.trim();
    if (typed === searchQuery) return;
    const timer = window.setTimeout(() => setSearchQuery(typed), SEARCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [searchDraft, searchQuery]);

  const botsById = useMemo(() => new Map(bots.map((bot) => [bot.id, bot])), [bots]);

  function setMode(mode: ViewMode) {
    setViewMode(mode);
    writeViewMode(mode);
  }

  const usedBytes = useMemo(
    () => (items ?? []).reduce((total, item) => total + item.size, 0),
    [items],
  );
  const count = items?.length ?? 0;
  const countLabel = nextCursor
    ? t`${count}+ files`
    : t`${plural(count, { one: "# file", other: "# files" })}`;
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
    setSelection(new Set((items ?? []).map((item) => item.id)));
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
      toast.success(t`${plural(gone.length, { one: "Deleted # file", other: "Deleted # files" })}`);
      if (artifactId && gone.includes(artifactId)) navigate("/app/artifacts");
    } catch (error) {
      if (gone.length > 0) await dropFromListing(gone).catch(() => undefined);
      setSelection((current) => {
        const next = new Set(current);
        for (const id of gone) next.delete(id);
        return next;
      });
      setBatchError(errorText(error, t`Some files could not be deleted. Try again.`));
    } finally {
      setBatchBusy(false);
    }
  }

  /** Copy the file where the platform can, and its path where it cannot. */
  async function copyArtifact(artifact: ArtifactSummary) {
    try {
      const data = await rpc.artifacts.getById({ artifactId: artifact.id });
      const bytes = decodeArtifactBase64(data.contentBase64);
      if (!bytes) throw new Error(t`Could not read this file.`);
      if (artifact.mimeType.startsWith("text/")) {
        await copyText(new TextDecoder().decode(bytes));
        toast.success(t`Copied the contents`);
        return;
      }
      if (artifact.mimeType.startsWith("image/")) {
        const png = await toPngBlob(bytes, artifact.mimeType);
        await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
        toast.success(t`Copied the image`);
        return;
      }
      throw new Error("unsupported");
    } catch {
      const path = await artifactLocalPath(artifact);
      if (!path) {
        toast.error(t`This file can't be copied.`);
        return;
      }
      await copyText(path);
      toast.success(t`This kind of file can't go on the clipboard. Copied its path instead.`);
    }
  }

  async function copyArtifactPath(artifact: ArtifactSummary) {
    const path = await artifactLocalPath(artifact);
    if (!path) {
      toast.error(t`This file has no path on this Mac.`);
      return;
    }
    await copyText(path);
    toast.success(t`Copied the path`);
  }

  async function revealArtifact(artifact: ArtifactSummary) {
    if (!localConnected()) {
      toast.error(t`Only a file on this Mac can show its folder.`);
      return;
    }
    try {
      await localRpc("artifacts.fileAction", { artifactId: artifact.id, action: "reveal" });
    } catch (error) {
      toast.error(errorText(error, t`Could not open the folder.`));
    }
  }

  /** The menu speaks in verbs; the page decides what each one costs. */
  function openMenuAction(action: "copy" | "copyPath" | "reveal", artifact: ArtifactSummary) {
    if (action === "copy") void copyArtifact(artifact);
    else if (action === "copyPath") void copyArtifactPath(artifact);
    else void revealArtifact(artifact);
  }

  return (
    <div className="flex h-full min-w-0 flex-col bg-background text-foreground/90">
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
              <Trans>Artifacts</Trans>
            </h1>
          </div>
          <div className="app-no-drag flex shrink-0 items-center gap-2">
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
          </div>
        </div>
      </header>

      <ArtifactFilters
        bots={lockedBotId ? NO_BOTS : bots}
        activeBotId={activeBotId}
        kindFilter={kindFilter}
        searchDraft={searchDraft}
        usedBytes={usedBytes}
        countLabel={countLabel}
        onSearchDraft={setSearchDraft}
        onSearch={(value) => setSearchQuery(value.trim())}
        onPickBot={setActiveBotId}
        onPickKind={setKindFilter}
      />

      {refreshError ? (
        <p role="alert" className="px-6 py-2 text-sm text-destructive">
          {refreshError}
        </p>
      ) : null}
      <div className="@container flex min-h-0 flex-1 overflow-hidden">
        <BrowsingPane
          items={items}
          loadError={loadError}
          viewMode={viewMode}
          botsById={botsById}
          activeId={artifactId}
          onOpenArtifact={lockedBotId ? openArtifact : undefined}
          onRequestDelete={setPendingDelete}
          onOpenMenuAction={openMenuAction}
          selection={selection}
          onPick={toggleSelected}
          onSelectAll={selectAllVisible}
          onStopPicking={() => setSelection(EMPTY_SELECTION)}
          onRequestBatchDelete={() => setBatchConfirm(true)}
          hasMore={listing.hasNextPage}
          loadingMore={loadingMore}
          loadMoreError={loadMoreError}
          onLoadMore={loadMore}
        />
      </div>

      {trashReceipt ? (
        <p
          role="status"
          className="break-all border-t border-border px-5 py-3 text-sm text-muted-foreground"
        >
          <Trans>Moved to the Trash: {trashReceipt.original}</Trans>
          <br />
          <Trans>Can be recovered to: {trashReceipt.recovery}</Trans>
        </p>
      ) : null}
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
                  t`The file goes to the macOS Trash and can be recovered.`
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
              <AlertDialogTitle>
                {t`Delete ${plural(selectedArtifacts.length, {
                  one: "# selected file",
                  other: "# selected files",
                })}?`}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {localConnected()
                  ? t`The file goes to the macOS Trash and can be recovered.`
                  : t`This can't be undone.`}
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
  activeId,
  onOpenArtifact,
  onRequestDelete,
  onOpenMenuAction,
  selection,
  onPick,
  onSelectAll,
  onStopPicking,
  onRequestBatchDelete,
  hasMore,
  loadingMore,
  loadMoreError,
  onLoadMore,
}: {
  items: ArtifactSummary[] | null;
  loadError: string | null;
  viewMode: ViewMode;
  botsById: Map<string, Bot>;
  /** The file showing beside the list, marked so the two panes agree on what is open. */
  activeId?: string;
  /** Opens the file in the panel's document tabs instead of navigating to the shelf route. */
  onOpenArtifact?: (artifact: ArtifactSummary) => void;
  onRequestDelete: (artifact: ArtifactSummary) => void;
  onOpenMenuAction: (action: "copy" | "copyPath" | "reveal", artifact: ArtifactSummary) => void;
  selection: ReadonlySet<string>;
  onPick: (id: string) => void;
  onSelectAll: () => void;
  onStopPicking: () => void;
  onRequestBatchDelete: () => void;
  hasMore: boolean;
  loadingMore: boolean;
  loadMoreError: string | null;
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
      <EmptyArtifacts className="grid flex-1 place-items-center text-sm text-muted-foreground/80" />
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
            aria-label={allPicked ? t`Deselect all` : t`Select all`}
          />
          <span className="text-muted-foreground">{t`${selection.size} selected`}</span>
          <span className="flex-1" />
          <Button variant="ghost" size="sm" onClick={onStopPicking}>
            <Trans>Cancel</Trans>
          </Button>
          <Button variant="destructive" size="sm" onClick={onRequestBatchDelete}>
            <Trash2 size={14} strokeWidth={1.9} />
            <Trans>Delete</Trans>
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
              active={item.id === activeId}
              picking={picking}
              picked={selection.has(item.id)}
              onPick={onPick}
              onOpen={onOpenArtifact}
              onOpenMenuAction={onOpenMenuAction}
              onRequestDelete={onRequestDelete}
            />
          ))}
        </div>
      ) : (
        <div>
          {picking ? null : (
            <div className="sticky top-0 z-10 flex items-center gap-3 bg-background px-3 py-2 text-[11.5px] font-medium text-muted-foreground">
              <span className="min-w-0 flex-1">{t`File`}</span>
              <span className={COL_BOT}>Bot</span>
              <span className={COL_TIME}>{t`Created`}</span>
              <span className={COL_SIZE}>{t`Size`}</span>
              <span className="w-6 shrink-0" />
            </div>
          )}
          {items.map((item) => (
            <ArtifactTableRow
              key={item.id}
              artifact={item}
              bot={item.botId ? botsById.get(item.botId) : undefined}
              active={item.id === activeId}
              picking={picking}
              picked={selection.has(item.id)}
              onPick={onPick}
              onOpen={onOpenArtifact}
              onOpenMenuAction={onOpenMenuAction}
              onRequestDelete={onRequestDelete}
            />
          ))}
        </div>
      )}
      <EndOfList
        hasMore={hasMore}
        loading={loadingMore}
        error={loadMoreError}
        onLoadMore={onLoadMore}
      />
    </div>
  );
}

/**
 * The list keeps going by itself: when the end comes into view the next page is asked for, so
 * scrolling is the only thing the reader has to do. A page that failed says so in place and can
 * be asked for again, rather than leaving the bottom of the list silently short.
 */
function EndOfList({
  hasMore,
  loading,
  error,
  onLoadMore,
}: {
  hasMore: boolean;
  loading: boolean;
  error: string | null;
  onLoadMore: () => void;
}) {
  const sentinel = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const node = sentinel.current;
    if (!node || !hasMore || error) return;
    if (typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) onLoadMore();
      },
      { rootMargin: "600px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasMore, error, onLoadMore]);

  if (error) {
    return (
      <div
        role="alert"
        className="mt-4 flex flex-col items-center gap-1 pb-2 text-[12.5px] text-muted-foreground"
      >
        <span>{error}</span>
        <Button variant="text" size="sm" onClick={onLoadMore}>
          <Trans>Try again</Trans>
        </Button>
      </div>
    );
  }
  if (!hasMore) return null;
  return (
    <div ref={sentinel} className="mt-4 grid place-items-center pb-2">
      {loading ? <Spinner aria-label={t`Loading…`} /> : null}
    </div>
  );
}

function EmptyArtifacts({ className }: { className: string }) {
  return (
    <div className={className}>
      <Trans>No artifacts found.</Trans>
    </div>
  );
}

/**
 * What to show, chosen in one row above the files: a search field, a kind, a Bot. Two selects
 * ask the same questions the shelf used to, without taking a column away from the document.
 */
function ArtifactFilters({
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
}: {
  bots: Bot[];
  activeBotId: string | null;
  kindFilter: KindFilter;
  searchDraft: string;
  usedBytes: number;
  countLabel: string;
  onSearchDraft: (value: string) => void;
  onSearch: (value: string) => void;
  onPickBot: (botId: string | null) => void;
  onPickKind: (kind: KindFilter) => void;
}) {
  const { t } = useLingui();
  const kindLabels: Record<ArtifactKind, string> = {
    image: t`Image`,
    pdf: "PDF",
    word: t`Document`,
    sheet: t`Spreadsheet`,
    slide: t`Presentation`,
    text: t`Text`,
    code: t`Code`,
    video: t`Video`,
    audio: t`Audio`,
    archive: t`Archive`,
    file: t`Other`,
  };
  return (
    <div className="flex flex-wrap items-center gap-2 px-4 pb-3 md:px-6">
      <form
        className="relative min-w-[160px] max-w-[280px] flex-1"
        onSubmit={(event) => {
          event.preventDefault();
          // What is in the box now, not what the last render knew: Enter right after a key
          // must search for the word that key completed.
          const field = event.currentTarget.querySelector("input");
          onSearch(field?.value ?? "");
        }}
      >
        <button
          type="submit"
          aria-label={t`Search`}
          className="absolute start-2 top-1/2 -translate-y-1/2 text-muted-foreground"
        >
          <Search size={13} strokeWidth={2} />
        </button>
        <input
          type="search"
          value={searchDraft}
          onChange={(event) => onSearchDraft(event.target.value)}
          placeholder={t`Search artifacts`}
          aria-label={t`Search artifacts`}
          className="w-full rounded-lg border border-border bg-background py-1.5 ps-7 pe-2 text-[12.5px] outline-none focus:border-ring"
        />
      </form>
      <NativeSelect
        aria-label={t`Category`}
        className="w-auto shrink-0 text-[12.5px]"
        value={kindFilter ?? ""}
        onChange={(event) => onPickKind((event.target.value || null) as KindFilter)}
      >
        <NativeSelectOption value="">{t`All categories`}</NativeSelectOption>
        {KIND_FILTERS.map((kind) => (
          <NativeSelectOption key={kind} value={kind}>
            {kindLabels[kind]}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      {bots.length > 0 ? (
        <NativeSelect
          aria-label={t`By bot`}
          className="w-auto max-w-[160px] shrink-0 text-[12.5px]"
          value={activeBotId ?? ""}
          onChange={(event) => onPickBot(event.target.value || null)}
        >
          <NativeSelectOption value="">{t`All bots`}</NativeSelectOption>
          {bots.map((bot) => (
            <NativeSelectOption key={bot.id} value={bot.id}>
              {bot.name}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      ) : null}
      <p className="ms-auto shrink-0 text-[11.5px] text-muted-foreground">
        {t`Used ${formatFileSize(usedBytes)}`} · {countLabel}
      </p>
    </div>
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
  active,
  onPick,
  onOpen,
  onOpenMenuAction,
  onRequestDelete,
}: {
  artifact: ArtifactSummary;
  bot: Bot | undefined;
  picking?: boolean;
  picked?: boolean;
  /** Showing beside the list right now. */
  active?: boolean;
  onPick: (id: string) => void;
  onOpen?: (artifact: ArtifactSummary) => void;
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
        aria-current={active ? "true" : undefined}
        onClick={(event) => {
          if (picking) {
            event.preventDefault();
            onPick(artifact.id);
            return;
          }
          if (onOpen) {
            event.preventDefault();
            onOpen(artifact);
          }
        }}
        className={`flex h-full flex-col overflow-hidden rounded-2xl border bg-card text-foreground hover:bg-accent/40 ${active ? "border-primary/50 bg-accent/40" : "border-border"}`}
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
          <Checkbox checked={Boolean(picked)} aria-label={t`Select ${artifact.name}`} />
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
          <Trans>Copy</Trans>
        </ContextMenuItem>
        <ContextMenuItem onClick={() => onOpenMenuAction("copyPath", artifact)}>
          <Link2 />
          <Trans>Copy path</Trans>
        </ContextMenuItem>
        {revealable ? (
          <ContextMenuItem onClick={() => onOpenMenuAction("reveal", artifact)}>
            <FolderOpen />
            <Trans>Show in folder</Trans>
          </ContextMenuItem>
        ) : null}
        <ContextMenuSeparator />
        <ContextMenuItem variant="destructive" onClick={() => onRequestDelete(artifact)}>
          <Trash2 />
          <Trans>Delete</Trans>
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
  onOpen,
  onOpenMenuAction,
  onRequestDelete,
}: {
  artifact: ArtifactSummary;
  bot: Bot | undefined;
  active?: boolean;
  picked?: boolean;
  picking?: boolean;
  onPick: (id: string) => void;
  onOpen?: (artifact: ArtifactSummary) => void;
  onOpenMenuAction: (action: "copy" | "copyPath" | "reveal", artifact: ArtifactSummary) => void;
  onRequestDelete: (artifact: ArtifactSummary) => void;
}) {
  const { t } = useLingui();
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
        aria-current={active ? "true" : undefined}
        onClick={(event) => {
          if (picking || longPress.consumeClick()) {
            event.preventDefault();
            if (picking) onPick(artifact.id);
            return;
          }
          if (onOpen) {
            event.preventDefault();
            onOpen(artifact);
          }
        }}
        className="flex items-center gap-3 py-2 ps-3 pe-10 text-[12.5px]"
      >
        {picking ? (
          <Checkbox
            checked={Boolean(picked)}
            aria-label={t`Select ${artifact.name}`}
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
