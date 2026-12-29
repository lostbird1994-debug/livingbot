import { useEffect, useRef } from "react";

export type PendingAttachmentPreview = {
  previewUrl?: string;
};

export function isFileDrag(dataTransfer: Pick<DataTransfer, "types" | "items"> | null): boolean {
  if (!dataTransfer) return false;
  return (
    Array.from(dataTransfer.types).includes("Files") ||
    Array.from(dataTransfer.items).some((item) => item.kind === "file")
  );
}

export function isFilePaste(
  clipboardData: Pick<DataTransfer, "files" | "items"> | null | undefined,
): boolean {
  if (!clipboardData) return false;
  // Require a non-empty FileList. Some browsers advertise file-kind items with
  // an empty files list; those must not intercept native text paste.
  return (clipboardData.files?.length ?? 0) > 0;
}

const PICTURE_NAME = /\.(png|jpe?g|gif|webp|bmp|avif|heic|heif|tiff?)$/i;

/**
 * Whether a pasted file is a picture. Some sources (spreadsheets, screenshot tools) hand the
 * browser a file with no usable MIME type, so the name has to answer for it.
 */
export function isPictureFile(file: File): boolean {
  return file.type.startsWith("image/") || PICTURE_NAME.test(file.name);
}

const IMAGE_HEADER_BYTES = 16;

/** The picture types a browser can draw, recognized by their first bytes alone. */
export function sniffImageMime(head: Uint8Array): string | null {
  const starts = (bytes: number[]) => bytes.every((byte, index) => head[index] === byte);
  const ascii = (from: number, to: number) => String.fromCharCode(...head.slice(from, to));
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (starts([0xff, 0xd8, 0xff])) return "image/jpeg";
  if (/^GIF8[79]a$/.test(ascii(0, 6))) return "image/gif";
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  if (ascii(0, 2) === "BM") return "image/bmp";
  return null;
}

const IMAGE_EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/bmp": "bmp",
};

/** One picture from HTML, as a file the composer can carry like any other. */
function fileFromDataUrl(src: string, index: number): File | null {
  const match = /^data:([^;,]+)((?:;[^,]*)*),([\s\S]*)$/i.exec(src.trim());
  if (!match) return null;
  const mime = (match[1] ?? "").toLowerCase();
  const extension = IMAGE_EXTENSIONS[mime];
  if (!extension) return null;
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    const payload = match[3] ?? "";
    bytes = /;base64/i.test(match[2] ?? "")
      ? Uint8Array.from(atob(payload), (char) => char.charCodeAt(0))
      : new TextEncoder().encode(decodeURIComponent(payload));
  } catch {
    return null;
  }
  if (!bytes.length) return null;
  const name = index === 0 ? `image.${extension}` : `image-${index + 1}.${extension}`;
  return new File([bytes], name, { type: mime });
}

const INLINE_IMAGE_LIMIT = 20;

/**
 * The pictures a page or a chat client leaves on the clipboard as HTML. Copying a picture out
 * of a browser window or a document hands over no file at all — only an `<img>` whose source is
 * inlined, which the plain file list cannot see.
 */
export function imageFilesFromHtml(html: string): File[] {
  if (!html || typeof DOMParser === "undefined") return [];
  let document: Document;
  try {
    document = new DOMParser().parseFromString(html, "text/html");
  } catch {
    return [];
  }
  const files: File[] = [];
  for (const image of Array.from(document.images)) {
    const file = fileFromDataUrl(image.getAttribute("src") ?? "", files.length);
    if (file) files.push(file);
    if (files.length >= INLINE_IMAGE_LIMIT) break;
  }
  return files;
}

/**
 * A file with neither an extension nor a type: the nameless marker a spreadsheet copy leaves
 * beside its picture. Real files next to a picture keep their names and are offered too.
 */
export function isUnnamedMarker(file: File): boolean {
  return !/\.[^./\\]+$/.test(file.name) && !file.type;
}

/**
 * Chat clients and spreadsheets put a picture on the clipboard as a file with no name and no
 * type — Feishu hands over `MFuIbEQ9…` rather than `image.png`. Its bytes still say what it
 * is, so it is renamed to a picture the picker accepts instead of being reported as skipped.
 */
export async function withSniffedImageType(file: File): Promise<File> {
  if (file.type.startsWith("image/") || !file.size) return file;
  const mime = sniffImageMime(
    new Uint8Array(await file.slice(0, IMAGE_HEADER_BYTES).arrayBuffer()),
  );
  if (!mime || !IMAGE_EXTENSIONS[mime]) return file;
  const name = /\.[^.]+$/.test(file.name) ? file.name : `image.${IMAGE_EXTENSIONS[mime]}`;
  return new File([file], name, { type: mime, lastModified: file.lastModified });
}

export function revokePendingAttachmentPreviews(
  attachments: readonly PendingAttachmentPreview[],
): void {
  for (const attachment of attachments) {
    if (attachment.previewUrl) URL.revokeObjectURL(attachment.previewUrl);
  }
}

/**
 * How many chats keep their pasted files in memory. Each one holds a File and a preview URL,
 * so the window stays small; the least recently opened chat is released when another takes
 * its place. A draft is not lost by switching chats — only by opening many more of them.
 */
export const ATTACHMENT_THREAD_MEMORY = 5;

/** The chats whose files are kept, most recently opened first. */
export function recentThreadKeys(
  opened: string | null | undefined,
  current: readonly string[],
): string[] {
  const next = opened ? [opened, ...current.filter((key) => key !== opened)] : [...current];
  return next.slice(0, ATTACHMENT_THREAD_MEMORY);
}

export function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const base64 = result.includes(",") ? (result.split(",")[1] ?? "") : result;
      resolve(base64);
    };
    reader.onerror = () => reject(reader.error ?? new Error("Failed to read file"));
    reader.readAsDataURL(file);
  });
}

/** Release the latest previews when the shell leaves, including space remounts. */
export function usePendingAttachmentPreviewCleanup(
  attachments: readonly PendingAttachmentPreview[],
): void {
  const latest = useRef(attachments);
  latest.current = attachments;
  useEffect(() => () => revokePendingAttachmentPreviews(latest.current), []);
}
