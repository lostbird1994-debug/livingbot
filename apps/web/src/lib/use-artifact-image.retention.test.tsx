// @vitest-environment jsdom
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { rpc } from "./rpc";
import { useArtifactImage } from "./use-artifact-image";

// Its own file: the kept pictures live in module state, so this test needs an empty cache.
vi.mock("./rpc", () => ({ rpc: { artifacts: { get: vi.fn() } } }));

let container: HTMLDivElement;
let root: Root;
const createObjectURL = vi.fn(() => "blob:photo");
const revokeObjectURL = vi.fn();
const artifact = { contentBase64: "AA==", mimeType: "image/png" };

function Image({ id }: { id: string }) {
  const src = useArtifactImage({ botId: "trim" }, id);
  return src ? <img src={src} alt="" /> : null;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("URL", { createObjectURL, revokeObjectURL });
  vi.mocked(rpc.artifacts.get).mockResolvedValue(artifact as never);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("drops the oldest idle picture once the kept set is full", async () => {
  for (let index = 0; index < 61; index += 1) {
    await act(async () => root.render(<Image id={`pile-${index}`} />));
  }
  expect(rpc.artifacts.get).toHaveBeenCalledTimes(61);
  expect(revokeObjectURL).toHaveBeenCalledTimes(1);
});
