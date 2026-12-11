/** A picture's own pixel size. */
export type ImageSize = { width: number; height: number };

/**
 * Sizes already learned for an artifact in this session. A picture's upload gets an id only
 * after it is sent, so the composer records the picked file's size here once and the bubble
 * drawn from the transcript finds it again: the bubble is laid out at its final size from
 * its first frame instead of growing when the bytes arrive.
 */
const known = new Map<string, ImageSize>();

export function rememberImageSize(id: string, size: ImageSize): void {
  if (size.width > 0 && size.height > 0) known.set(id, size);
}

export function knownImageSize(id: string): ImageSize | undefined {
  return known.get(id);
}

/** Reads a picked file's own pixels, so a bubble can reserve the right box before it uploads. */
export async function measureImageFile(file: File): Promise<ImageSize | null> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file);
      const size = { width: bitmap.width, height: bitmap.height };
      bitmap.close();
      return size;
    } catch {
      // Fall through to an <img> when the browser refuses to decode this file.
    }
  }
  if (typeof Image === "undefined" || typeof URL.createObjectURL !== "function") return null;
  const url = URL.createObjectURL(file);
  try {
    return await new Promise<ImageSize | null>((resolve) => {
      const image = new Image();
      image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight });
      image.onerror = () => resolve(null);
      image.src = url;
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}
