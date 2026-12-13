import { useLingui } from "@lingui/react/macro";
import type { ArtifactVersion } from "@livingbot/contracts";
import { Button, NativeSelect, NativeSelectOption, Spinner } from "@livingbot/ui-web";
import { Download } from "lucide-react";
import { useEffect, useState } from "react";
import { ImagePreview, VideoPreview } from "../../components/ArtifactFileCard";
import { MarkdownDocumentView } from "../../components/MarkdownDocumentView";
import { OfficeDocument } from "../../components/OfficeDocument";
import { PdfViewer } from "../../components/PdfViewer";
import {
  decodeArtifactBase64,
  downloadArtifact,
  fetchArtifactBytes,
} from "../../lib/artifact-open";
import { documentFormat, formatReadsText } from "../../lib/document-format";
import type { DocumentTab } from "../../lib/document-tabs";
import { formatRelativeTime } from "../../lib/relative-time";
import type { RpcClient } from "../../lib/rpc";
import { errorText } from "../../lib/user-error";

/** Every version the open file has, so one tab can read any of them without a second tab. */
function useArtifactVersions(document: DocumentTab, rpc: RpcClient) {
  const familyId = document.kind === "artifact" ? document.artifactId : null;
  const [versions, setVersions] = useState<ArtifactVersion[]>([]);
  useEffect(() => {
    if (!familyId) {
      setVersions([]);
      return;
    }
    let cancelled = false;
    void rpc.artifacts
      .listVersions({ familyId })
      .then((list) => {
        if (!cancelled) setVersions(list);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [familyId, rpc]);
  return versions;
}

/** A file's content inside the panel. The tab that names it lives in the panel's tab strip. */
export function DocumentBody({ document, rpc }: { document: DocumentTab; rpc: RpcClient }) {
  const { t } = useLingui();
  const versions = useArtifactVersions(document, rpc);
  const [pickedVersionId, setPickedVersionId] = useState<string | null>(null);
  // The tab names the file, not the version: switching one only changes the copy it draws.
  const source: DocumentTab =
    document.kind === "artifact" && pickedVersionId && pickedVersionId !== document.artifactId
      ? { ...document, artifactId: pickedVersionId }
      : document;
  const format = documentFormat(source.name, source.mimeType);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {versions.length > 1 ? (
        <div className="flex shrink-0 items-center justify-end border-b border-border px-3 py-1.5">
          <NativeSelect
            aria-label={t`Version`}
            className="h-7 w-auto text-[12px]"
            value={source.kind === "artifact" ? source.artifactId : ""}
            onChange={(event) => setPickedVersionId(event.target.value)}
          >
            {versions.map((entry) => (
              <NativeSelectOption key={entry.id} value={entry.id}>
                {`v${entry.version} · ${formatRelativeTime(entry.createdAt)}`}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
      ) : null}
      {formatReadsText(format) ? (
        <MarkdownDocumentView
          document={source}
          rpc={rpc}
          variant={format === "markdown" ? "markdown" : format === "html" ? "html" : "text"}
        />
      ) : (
        <BinaryDocument document={source} format={format} rpc={rpc} />
      )}
    </div>
  );
}

/**
 * The bytes any tab can supply. An artifact carries its own copy, a workspace file comes from
 * the Bot folder, and a file the reply named comes back from the message that named it.
 */
async function documentBytes(document: DocumentTab, rpc: RpcClient): Promise<Uint8Array> {
  if (document.kind === "artifact") return fetchArtifactBytes(document.target, document.artifactId);
  if (document.kind === "workspace") {
    const file = await rpc.computer.downloadFile({ botId: document.botId, path: document.path });
    return decodeArtifactBase64(file.contentBase64);
  }
  const file = await rpc.threads.fileBytes({
    ...document.target,
    messageId: document.messageId,
    path: document.path,
  });
  return decodeArtifactBase64(file.contentBase64);
}

/**
 * Images, PDF, audio, video and Office files read the document's bytes from whichever source
 * the tab came from, so every one of them can be laid out here.
 */
function BinaryDocument({
  document,
  format,
  rpc,
}: {
  document: DocumentTab;
  format: ReturnType<typeof documentFormat>;
  rpc: RpcClient;
}) {
  const { t } = useLingui();
  const [state, setState] = useState<
    | { status: "loading" }
    | { status: "ready"; bytes: Uint8Array }
    | { status: "error"; message: string }
  >({ status: "loading" });

  useEffect(() => {
    let cancelled = false;
    void documentBytes(document, rpc)
      .then((bytes) => {
        if (!cancelled) setState({ status: "ready", bytes });
      })
      .catch((error: unknown) => {
        if (!cancelled)
          setState({ status: "error", message: errorText(error, t`Could not load this file.`) });
      });
    return () => {
      cancelled = true;
    };
  }, [document, rpc, t]);

  if (format === "unsupported") return <UnavailableDocument document={document} />;
  if (state.status === "loading")
    return (
      <div className="grid flex-1 place-items-center">
        <Spinner aria-label={t`Loading preview…`} />
      </div>
    );
  if (state.status === "error")
    return (
      <p role="alert" className="m-5 text-sm text-destructive">
        {state.message}
      </p>
    );
  const mimeType = document.mimeType ?? "";
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {format === "image" ? (
        <ImagePreview bytes={state.bytes} name={document.name} mimeType={mimeType} />
      ) : format === "pdf" ? (
        <PdfViewer bytes={state.bytes} title={document.name} />
      ) : format === "office" ? (
        <OfficeDocument
          name={document.name}
          bytes={state.bytes}
          fallback={<UnavailableDocument document={document} />}
        />
      ) : format === "video" ? (
        <VideoPreview bytes={state.bytes} name={document.name} />
      ) : (
        <AudioPreview bytes={state.bytes} mimeType={mimeType} name={document.name} />
      )}
    </div>
  );
}

function AudioPreview({
  bytes,
  mimeType,
  name,
}: {
  bytes: Uint8Array;
  mimeType: string;
  name: string;
}) {
  const [src, setSrc] = useState<string>();
  useEffect(() => {
    const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: mimeType }));
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [bytes, mimeType]);
  return (
    // biome-ignore lint/a11y/useMediaCaption: Attachment playback has no caption track supplied by the author.
    <audio src={src} controls preload="metadata" aria-label={name} className="mx-4 mt-4 w-auto" />
  );
}

/** The same answer the file card gives: this format has no viewer, but the file is still yours. */
function UnavailableDocument({ document }: { document: DocumentTab }) {
  const { t } = useLingui();
  const [error, setError] = useState("");
  return (
    <div className="m-5 space-y-3">
      <p className="text-sm text-muted-foreground">
        {t`No preview for this file type. Download it to open it in another app.`}
      </p>
      {document.kind === "artifact" ? (
        <Button
          variant="outline"
          size="sm"
          onClick={() =>
            void downloadArtifact(
              document.target,
              document.artifactId,
              document.name,
              document.mimeType ?? "application/octet-stream",
            ).catch(() => setError(t`Could not download ${document.name}. Try again.`))
          }
        >
          <Download size={14} aria-hidden="true" />
          {t`Download`}
        </Button>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
