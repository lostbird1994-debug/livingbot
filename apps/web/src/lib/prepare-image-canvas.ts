import {
  ATTACHMENT_IMAGE_MAX_EDGE,
  ATTACHMENT_IMAGE_QUALITY,
} from "@livingbot/contracts/attachments";
import { inferAttachmentMimeType } from "@livingbot/core/attachments";

const IMAGE_RECOMPRESS_BYTES = 5 * 1024 * 1024;

export function canPrepareImage(file: File): boolean {
  const mimeType = inferAttachmentMimeType(file.name, file.type);
  // Preserve formats that can contain animations instead of flattening them to one frame.
  return mimeType === "image/jpeg" || mimeType === "image/png";
}

/** The original preparation algorithm, shared by the worker and the browser fallback. */
export async function prepareImageOnCanvas(file: File): Promise<File> {
  if (!canPrepareImage(file)) return file;
  let image: ImageBitmap | undefined;
  try {
    image = await createImageBitmap(file);
    const edge = Math.max(image.width, image.height);
    if (edge <= ATTACHMENT_IMAGE_MAX_EDGE && file.size < IMAGE_RECOMPRESS_BYTES) return file;
    const scale = Math.min(1, ATTACHMENT_IMAGE_MAX_EDGE / edge);
    const canvas =
      typeof OffscreenCanvas !== "undefined"
        ? new OffscreenCanvas(1, 1)
        : document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const context = canvas.getContext("2d");
    if (!context) return file;
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const mimeType = inferAttachmentMimeType(file.name, file.type)!;
    const blob =
      "convertToBlob" in canvas
        ? await canvas.convertToBlob({ type: mimeType, quality: ATTACHMENT_IMAGE_QUALITY })
        : await new Promise<Blob | null>((resolve) =>
            canvas.toBlob(resolve, mimeType, ATTACHMENT_IMAGE_QUALITY),
          );
    if (!blob?.size || blob.type !== mimeType) return file;
    return new File([blob], file.name, { type: mimeType, lastModified: file.lastModified });
  } catch {
    return file;
  } finally {
    image?.close();
  }
}
