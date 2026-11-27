import { prepareImageOnCanvas } from "./prepare-image-canvas";

// This worker reuses the same preparation function as the main-thread fallback.
const scope = self as unknown as {
  onmessage: ((event: MessageEvent<File>) => void) | null;
  postMessage: (file: File) => void;
};
scope.onmessage = async (event) => {
  scope.postMessage(await prepareImageOnCanvas(event.data));
};
