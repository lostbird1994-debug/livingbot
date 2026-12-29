import { i18n } from "@lingui/core";
import { t as translate } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { ChatMarkdown } from "@livingbot/chat-ui/web";
import { isAttachmentAudioMimeType } from "@livingbot/contracts";
import { attachmentFileName, fileSizeParts } from "@livingbot/core";
import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Spinner,
  toast,
} from "@livingbot/ui-web";
import { cn } from "@livingbot/ui-web/lib/utils";
import { Download, ExternalLink, FolderOpen, MoreHorizontal, Play, X } from "lucide-react";
import type { RefObject } from "react";
import { useEffect, useRef, useState } from "react";
import type { ArtifactTarget } from "../lib/artifact-open";
import { downloadArtifact, downloadArtifactBytes, fetchArtifactBytes } from "../lib/artifact-open";
import { copyText } from "../lib/copy-text";
import { documentFormat, formatReadsText, previewsInPanel } from "../lib/document-format";
import { useOpenDocument } from "../lib/document-tabs";
import { getFileOpenMode } from "../lib/opening-prefs";
import { rpc } from "../lib/rpc";
import { errorText } from "../lib/user-error";
import { BuiCard } from "./ai/primitives";
import { DeliveryFileCard } from "./DeliveryFileCard";
import { FileTypeIcon, fileTypeColor } from "./FileTypeIcon";
import { IconTooltip } from "./IconTooltip";
import { OfficeDocument } from "./OfficeDocument";
import { PdfViewer } from "./PdfViewer";
import { SandboxedHtmlViewer } from "./SandboxedHtmlViewer";

type ArtifactFileCardProps = {
  target: ArtifactTarget;
  artifactId: string;
  name: string;
  mimeType: string;
  size?: number;
  compact?: boolean;
  sourceAvailable?: boolean;
  /** The card shows a file from an earlier turn, so a click opens the copy that turn stored. */
  opensStoredCopy?: boolean;
  nameHighlight?: string;
  wrapName?: boolean;
};

export function ArtifactFileCard(props: ArtifactFileCardProps) {
  const { t } = useLingui();
  const openDocument = useOpenDocument();
  const fileName = attachmentFileName(props.name, props.mimeType);
  // One answer to "can this be shown here" for the card, the dialog and the panel.
  const previewable = previewsInPanel(documentFormat(fileName, props.mimeType));
  const previewButton = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  // Opening a file on this Mac writes it into Downloads first, so it has its own busy
  // state: a failed open must not look like a failed download.
  const [fileBusy, setFileBusy] = useState(false);
  const [fileError, setFileError] = useState("");

  function preview() {
    // The panel keeps the conversation visible, so a preview opens there whenever one is available.
    if (openDocument && previewable) {
      openDocument({
        kind: "artifact",
        name: fileName,
        target: props.target,
        artifactId: props.artifactId,
        mimeType: props.mimeType,
      });
    } else setPreviewOpen(true);
  }

  async function startDownload() {
    setDownloadError(null);
    try {
      await downloadArtifact(props.target, props.artifactId, fileName, props.mimeType);
    } catch {
      setDownloadError(t`Could not download ${props.name}. Try again.`);
    }
  }

  /**
   * `source` is the file the reply named; `attachment` is the copy this turn wrote. A click on
   * the card means "this turn's version", but the menu means "that file", so the two answer
   * with different targets and neither is silently the other.
   */
  async function openOnThisMac(
    action: "open" | "reveal",
    version: "source" | "attachment" = "source",
  ) {
    if (fileBusy) return;
    setFileBusy(true);
    setFileError("");
    try {
      await rpc.artifacts.fileAction({ artifactId: props.artifactId, action, version });
    } catch (error) {
      setFileError(errorText(error));
    } finally {
      setFileBusy(false);
    }
  }

  // History replays what that turn produced, so its click opens the copy it stored.
  const fromHistory =
    props.opensStoredCopy === true ? ("attachment" as const) : ("source" as const);

  if (props.compact)
    return (
      <>
        <DeliveryFileCard
          name={fileName}
          mimeType={props.mimeType}
          size={props.size}
          nameHighlight={props.nameHighlight}
          wrapName={props.wrapName}
          onOpen={async () => {
            // The setting decides, and any format the panel can draw is drawn there.
            if (getFileOpenMode() === "preview" && previewable) preview();
            else await openOnThisMac("open", fromHistory);
          }}
          onOpenFile={() => openOnThisMac("open", "source")}
          onReveal={
            props.sourceAvailable === false ? undefined : () => openOnThisMac("reveal", "source")
          }
          onCopy={async () => {
            const { sourcePath } = await rpc.artifacts.fileInfo({
              artifactId: props.artifactId,
            });
            if (!sourcePath) throw new Error("这个文件没有本机路径，可改用「下载」保存");
            await copyText(sourcePath);
            toast.success("已复制文件路径");
          }}
          onDownload={startDownload}
          error={fileError || downloadError || undefined}
        />
        <Dialog open={previewOpen} onOpenChange={setPreviewOpen}>
          <DialogContent
            showCloseButton={false}
            initialFocus={closeButton}
            className="flex h-[min(88vh,900px)] w-[min(960px,94vw)] flex-col gap-0 overflow-hidden p-0 sm:max-w-none"
          >
            <FilePreview {...props} closeButtonRef={closeButton} />
          </DialogContent>
        </Dialog>
      </>
    );

  if (isAttachmentAudioMimeType(props.mimeType)) {
    return (
      <BuiCard className="min-w-[280px] p-4 text-foreground">
        <AudioArtifactPreview
          key={JSON.stringify([props.target, props.artifactId, props.mimeType])}
          {...props}
          onDownload={startDownload}
        />
        {downloadError ? <DownloadError message={downloadError} /> : null}
      </BuiCard>
    );
  }

  const sizeText = formatSize(props.size);
  const actionsMenu = (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            disabled={fileBusy}
            aria-label={`${fileName} 的操作`}
          />
        }
      >
        <MoreHorizontal />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-52 whitespace-nowrap">
        {props.sourceAvailable === false ? null : (
          <DropdownMenuItem onClick={() => void openOnThisMac("reveal")}>
            <FolderOpen />
            在 Finder 中显示
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onClick={() => void openOnThisMac("open", fromHistory)}>
          <ExternalLink />
          在默认应用打开
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => void startDownload()}>
          <Download />
          下载
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
  // One row, the same height as a single-line bubble: the size rides beside the name instead of
  // stacking a second line, so an attachment never stands taller than the message it belongs to.
  const row = (
    onPrimary: () => void,
    buttonAriaLabel: string | undefined,
    buttonRef?: RefObject<HTMLButtonElement | null>,
  ) => (
    <div className="flex min-w-0 max-w-full items-center gap-1 rounded-[14px] border border-border/60 bg-muted/60 py-2 pr-1.5 pl-2 text-foreground transition-colors hover:border-foreground/20 hover:bg-muted">
      <button
        ref={buttonRef}
        type="button"
        disabled={fileBusy}
        aria-label={buttonAriaLabel}
        title={fileName}
        onClick={onPrimary}
        className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg text-left disabled:opacity-60"
      >
        <span
          className={cn(
            "grid size-7 shrink-0 place-items-center rounded-[8px] bg-current/10",
            fileTypeColor(props.name, props.mimeType),
          )}
        >
          <FileTypeIcon name={props.name} mimeType={props.mimeType} size={15} />
        </span>
        <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
          <span className="truncate text-[13px] leading-5 font-medium">{fileName}</span>
          {sizeText ? (
            <span
              data-testid="artifact-file-size"
              className="shrink-0 text-[11px] leading-4 text-muted-foreground"
            >
              {sizeText}
            </span>
          ) : null}
        </span>
      </button>
      {actionsMenu}
    </div>
  );

  if (!previewable) {
    return (
      <div>
        {row(() => void openOnThisMac("open", fromHistory), undefined)}
        {fileError ? <DownloadError message={fileError} /> : null}
        {downloadError ? <DownloadError message={downloadError} /> : null}
      </div>
    );
  }

  return (
    <>
      <div>
        {row(
          () => {
            // The setting decides, and any format the panel can draw is drawn there.
            if (getFileOpenMode() === "preview") preview();
            else void openOnThisMac("open", fromHistory);
          },
          t`Preview ${props.name}`,
          previewButton,
        )}
        {fileError ? <DownloadError message={fileError} /> : null}
        {downloadError ? <DownloadError message={downloadError} /> : null}
      </div>
      <Dialog open={previewOpen} onOpenChange={setPreviewOpen}>
        <DialogContent
          showCloseButton={false}
          initialFocus={closeButton}
          finalFocus={previewButton}
          className="flex h-[min(88vh,900px)] w-[min(960px,94vw)] flex-col gap-0 overflow-hidden p-0 sm:max-w-none"
        >
          <FilePreview {...props} closeButtonRef={closeButton} />
        </DialogContent>
      </Dialog>
    </>
  );
}

function FilePreview({
  target,
  artifactId,
  name,
  mimeType,
  closeButtonRef,
}: ArtifactFileCardProps & { closeButtonRef: RefObject<HTMLButtonElement | null> }) {
  const { t } = useLingui();
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [state, setState] = useState<
    | { status: "loading" }
    | { status: "ready"; bytes: Uint8Array; text?: string }
    | { status: "error"; message: string }
  >({ status: "loading" });
  const targetBotId = "botId" in target ? target.botId : undefined;
  const targetGroupId = "groupId" in target ? target.groupId : undefined;

  useEffect(() => {
    let cancelled = false;
    const artifactTarget: ArtifactTarget =
      targetBotId !== undefined ? { botId: targetBotId } : { groupId: targetGroupId! };
    void fetchArtifactBytes(artifactTarget, artifactId)
      .then((bytes) => {
        if (cancelled) return;
        if (!formatReadsText(documentFormat(name, mimeType))) {
          setState({ status: "ready", bytes });
          return;
        }
        try {
          const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
          setState({ status: "ready", bytes, text });
        } catch {
          setState({ status: "error", message: t`This file is not valid UTF-8 text.` });
        }
      })
      .catch((error) => {
        if (cancelled) return;
        setState({
          status: "error",
          message: errorText(error, t`Could not load this file.`),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [artifactId, targetBotId, targetGroupId, mimeType, t]);

  return (
    <>
      <header className="flex h-14 shrink-0 items-center gap-1 border-b border-border px-5">
        <DialogTitle className="min-w-0 flex-1 truncate text-[14px] leading-5 font-medium text-foreground">
          {name}
        </DialogTitle>
        <IconTooltip label={t`Download ${name}`}>
          <Button
            variant="ghost"
            size="icon-lg"
            className="rounded-full text-muted-foreground"
            aria-label={t`Download ${name}`}
            onClick={() =>
              void (async () => {
                setDownloadError(null);
                try {
                  if (state.status === "ready") downloadArtifactBytes(name, mimeType, state.bytes);
                  else await downloadArtifact(target, artifactId, name, mimeType);
                } catch {
                  setDownloadError(t`Could not download ${name}. Try again.`);
                }
              })()
            }
          >
            <Download />
          </Button>
        </IconTooltip>
        <DialogClose
          ref={closeButtonRef}
          aria-label={t`Close preview`}
          render={
            <Button variant="ghost" size="icon-lg" className="rounded-full text-muted-foreground" />
          }
        >
          <X />
        </DialogClose>
      </header>
      {downloadError ? (
        <div className="shrink-0 px-5 pt-4">
          <DownloadError message={downloadError} />
        </div>
      ) : null}
      <div className="relative min-h-0 flex-1 overflow-y-auto">
        {state.status === "loading" ? (
          <div className="absolute inset-0 grid place-items-center text-muted-foreground">
            <Spinner aria-label={t`Loading preview…`} />
          </div>
        ) : state.status === "error" ? (
          <div className="m-5 rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-destructive">
            {state.message}
          </div>
        ) : mimeType === "text/html" && state.text !== undefined ? (
          <SandboxedHtmlViewer html={state.text} title={name} />
        ) : mimeType.startsWith("image/") ? (
          <ImagePreview bytes={state.bytes} name={name} mimeType={mimeType} />
        ) : mimeType === "video/mp4" ? (
          <VideoPreview bytes={state.bytes} name={name} />
        ) : mimeType === "application/pdf" ? (
          <PdfViewer bytes={state.bytes} title={name} />
        ) : documentFormat(name, mimeType) === "office" ? (
          <OfficeDocument
            name={name}
            bytes={state.bytes}
            fallback={
              <p className="m-5 text-sm text-muted-foreground">
                {t`No preview for this file type. Download it to open it in another app.`}
              </p>
            }
          />
        ) : state.text !== undefined ? (
          <article className="mx-auto w-full max-w-[760px] px-8 py-10 text-[16px] leading-7 text-foreground sm:px-12 sm:py-12">
            <ChatMarkdown>{state.text}</ChatMarkdown>
          </article>
        ) : null}
      </div>
    </>
  );
}

function AudioArtifactPreview({
  target,
  artifactId,
  name,
  mimeType,
  onDownload,
}: ArtifactFileCardProps & { onDownload: () => Promise<void> }) {
  const { t } = useLingui();
  const [state, setState] = useState<
    { status: "idle" | "loading" } | { status: "ready"; src: string } | { status: "error" }
  >({ status: "idle" });
  const lifetime = useRef<{ cancelled: boolean; started: boolean; url?: string }>(null);
  const audio = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    const current = { cancelled: false, started: false, url: undefined as string | undefined };
    lifetime.current = current;
    return () => {
      current.cancelled = true;
      if (current.url) URL.revokeObjectURL(current.url);
    };
  }, []);
  useEffect(() => {
    if (state.status !== "ready") return;
    const player = audio.current;
    void player?.play().catch(() => {});
    return () => player?.pause();
  }, [state]);

  async function startPlayback() {
    const current = lifetime.current;
    if (!current || current.cancelled || current.started) return;
    current.started = true;
    setState({ status: "loading" });
    try {
      const bytes = await fetchArtifactBytes(target, artifactId);
      if (current.cancelled) return;
      if (!isAttachmentAudioMimeType(mimeType)) throw new Error("Unsupported audio type");
      current.url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: mimeType }));
      setState({ status: "ready", src: current.url });
    } catch {
      if (!current.cancelled) setState({ status: "error" });
    }
  }

  return (
    <>
      <div className="flex items-center gap-3">
        {state.status === "idle" || state.status === "loading" ? (
          <Button
            variant="ghost"
            size="icon-lg"
            aria-label={t`Play ${name}`}
            aria-busy={state.status === "loading"}
            disabled={state.status === "loading"}
            onClick={() => void startPlayback()}
          >
            <Play />
          </Button>
        ) : null}
        <span className="min-w-0 flex-1 truncate text-[14px] font-medium">{name}</span>
        <Button
          variant="ghost"
          size="icon-lg"
          aria-label={t`Download ${name}`}
          onClick={() => void onDownload()}
          className="text-muted-foreground"
        >
          <Download strokeWidth={1.8} className="size-[19px]" />
        </Button>
      </div>
      {state.status === "loading" ? (
        <span className="text-sm text-muted-foreground">
          <Spinner aria-label={t`Loading preview…`} />
        </span>
      ) : state.status === "error" ? (
        <DownloadError message={t`Could not load this file.`} />
      ) : state.status === "ready" ? (
        // biome-ignore lint/a11y/useMediaCaption: Attachment playback has no caption track supplied by the author.
        <audio
          ref={audio}
          src={state.src}
          controls
          preload="metadata"
          aria-label={name}
          className="mt-3 w-full"
        />
      ) : null}
    </>
  );
}

export function VideoPreview({ bytes, name }: { bytes: Uint8Array; name: string }) {
  const [src, setSrc] = useState<string>();
  useEffect(() => {
    const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: "video/mp4" }));
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [bytes]);
  return (
    // biome-ignore lint/a11y/useMediaCaption: Attachment playback has no caption track supplied by the author.
    <video
      src={src}
      controls
      playsInline
      preload="metadata"
      aria-label={name}
      className="h-full w-full object-contain"
    />
  );
}

function DownloadError({ message }: { message: string }) {
  return (
    <div role="alert" className="mt-2 text-left text-[13px] text-destructive">
      {message}
    </div>
  );
}

function formatSize(bytes: number | undefined): string {
  if (bytes === undefined) return "";
  const parts = fileSizeParts(bytes, i18n.locale || "en");
  if (!parts) return "";
  const size = parts.amount;
  switch (parts.unit) {
    case "B":
      return translate`${size} B`;
    case "KB":
      return translate`${parts.amount} KB`;
    case "MB":
      return translate`${parts.amount} MB`;
    case "GB":
      return translate`${parts.amount} GB`;
    case "TB":
      return translate`${parts.amount} TB`;
  }
}

export function ImagePreview({
  bytes,
  name,
  mimeType,
}: {
  bytes: Uint8Array;
  name: string;
  mimeType: string;
}) {
  const [src, setSrc] = useState<string>();
  useEffect(() => {
    const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: mimeType }));
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [bytes, mimeType]);
  return <img src={src} alt={name} className="mx-auto h-full max-w-full object-contain p-4" />;
}
