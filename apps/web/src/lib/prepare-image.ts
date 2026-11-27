import { canPrepareImage, prepareImageOnCanvas } from "./prepare-image-canvas";

export { canPrepareImage } from "./prepare-image-canvas";

/** The existing resize/encode path runs in a disposable worker on supported browsers. */
export async function prepareImage(file: File): Promise<File> {
  if (!canPrepareImage(file)) return file;
  if (typeof Worker !== "undefined" && typeof OffscreenCanvas !== "undefined") {
    try {
      return await new Promise<File>((resolve, reject) => {
        const worker = new Worker(new URL("./prepare-image.worker.ts", import.meta.url), {
          type: "module",
        });
        worker.onmessage = (event: MessageEvent<File>) => {
          worker.terminate();
          resolve(event.data);
        };
        worker.onerror = (event) => {
          event.preventDefault();
          worker.terminate();
          reject(new Error("Image worker failed"));
        };
        worker.onmessageerror = () => {
          worker.terminate();
          reject(new Error("Image worker response could not be read"));
        };
        try {
          worker.postMessage(file);
        } catch (error) {
          worker.terminate();
          reject(error);
        }
      });
    } catch {
      // Keep the existing browser canvas path when workers are unavailable or blocked.
    }
  }
  return prepareImageOnCanvas(file);
}
