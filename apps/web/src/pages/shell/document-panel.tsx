import { useLingui } from "@lingui/react/macro";
import { Button, Spinner } from "@livingbot/ui-web";
import { Download } from "lucide-react";
import { useEffect, useState } from "react";
import { ImagePreview, VideoPreview } from "../../components/ArtifactFileCard";
import { MarkdownDocumentView } from "../../components/MarkdownDocumentView";
import { PdfViewer } from "../../components/PdfViewer";
import { downloadArtifact, fetchArtifactBytes } from "../../lib/artifact-open";
import { documentFormat, formatReadsText } from "../../lib/document-format";
import type { DocumentTab } from "../../lib/document-tabs";
import type { RpcClient } from "../../lib/rpc";
import { errorText } from "../../lib/user-error";

/** A file's content inside the panel. The tab that names it lives in the panel's tab strip. */
export function DocumentBody({ document, rpc }: { document: DocumentTab; rpc: RpcClient }) {
  const format = documentFormat(document.name, document.mimeType);
  if (formatReadsText(format))
    return (
      <MarkdownDocumentView
        document={document}
        rpc={rpc}
        variant={format === "markdown" ? "markdown" : format === "html" ? "html" : "text"}
      />
    );
  return <BinaryDocument document={document} format={format} />;
}

/**
 * Images, PDF, audio and video read the artifact's bytes. A file attached to a message only
 * arrives as text, so those formats explain themselves instead of showing an empty frame.
 */
function BinaryDocument({
  document,
  format,
}: {
  document: DocumentTab;
  format: ReturnType<typeof documentFormat>;
}) {
  const { t } = useLingui();
  const [state, setState] = useState<
    | { status: "loading" }
    | { status: "ready"; bytes: Uint8Array }
    | { status: "error"; message: string }
  >({ status: "loading" });

  useEffect(() => {
    if (document.kind !== "artifact") return;
    let cancelled = false;
    void fetchArtifactBytes(document.target, document.artifactId)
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
  }, [document, t]);

  if (document.kind !== "artifact" || format === "unsupported")
    return <UnavailableDocument document={document} />;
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
