// @vitest-environment jsdom
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ArtifactTarget } from "./artifact-open";
import { rpc } from "./rpc";
import { forgetArtifactImage, primeArtifactImage, useArtifactImage } from "./use-artifact-image";

vi.mock("./rpc", () => ({ rpc: { artifacts: { get: vi.fn() } } }));

let container: HTMLDivElement;
let root: Root;
const createObjectURL = vi.fn(() => "blob:photo");
const revokeObjectURL = vi.fn();
const artifact = { contentBase64: "AA==", mimeType: "image/png" };

function Image({
  target,
  enabled = true,
  id = "photo",
}: {
  target: ArtifactTarget;
  enabled?: boolean;
  id?: string;
}) {
  const src = useArtifactImage(target, id, enabled);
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

it("shares pending and completed downloads until the last consumer leaves", async () => {
  let finish!: (value: never) => void;
  vi.mocked(rpc.artifacts.get).mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  act(() =>
    root.render(
      <>
        <Image target={{ botId: "share" }} id="shared" />
        <Image target={{ botId: "share" }} id="shared" />
      </>,
    ),
  );
  expect(rpc.artifacts.get).toHaveBeenCalledOnce();
  await act(async () => finish(artifact as never));
  expect(createObjectURL).toHaveBeenCalledOnce();
  expect(container.querySelectorAll("img")).toHaveLength(2);
  await act(async () =>
    root.render(
      <>
        <Image target={{ botId: "share" }} id="shared" />
        <Image target={{ botId: "share" }} id="shared" />
        <Image target={{ botId: "share" }} id="shared" />
      </>,
    ),
  );
  expect(rpc.artifacts.get).toHaveBeenCalledOnce();
  act(() => root.render(<Image target={{ botId: "share" }} id="shared" />));
  expect(revokeObjectURL).not.toHaveBeenCalled();
});

it("keeps a finished picture so a rebuilt row paints at once", async () => {
  await act(async () => root.render(<Image target={{ botId: "rebuild" }} id="kept" />));
  expect(container.querySelector("img")).not.toBeNull();
  act(() => root.render(null));
  // Leaving the view must not throw the bytes away: the next mount draws the same picture.
  expect(revokeObjectURL).not.toHaveBeenCalled();
  await act(async () => root.render(<Image target={{ botId: "rebuild" }} id="kept" />));
  expect(rpc.artifacts.get).toHaveBeenCalledOnce();
  expect(container.querySelector("img")?.getAttribute("src")).toBe("blob:photo");
});

it("separates bot and group scopes and skips disabled consumers", async () => {
  await act(async () =>
    root.render(
      <>
        <Image target={{ botId: "same" }} id="scoped" />
        <Image target={{ groupId: "same" }} id="scoped" />
        <Image target={{ botId: "other" }} id="scoped" enabled={false} />
      </>,
    ),
  );
  expect(rpc.artifacts.get).toHaveBeenCalledTimes(2);
  expect(rpc.artifacts.get).toHaveBeenCalledWith({ botId: "same", artifactId: "scoped" });
  expect(rpc.artifacts.get).toHaveBeenCalledWith({ groupId: "same", artifactId: "scoped" });
});

it("allows retrying a failed download after its consumers leave", async () => {
  vi.mocked(rpc.artifacts.get).mockRejectedValueOnce(new Error("unavailable"));
  await act(async () => root.render(<Image target={{ botId: "retry" }} id="failed" />));
  expect(container.querySelector("img")).toBeNull();
  act(() => root.render(null));
  await act(async () => root.render(<Image target={{ botId: "retry" }} id="failed" />));
  expect(container.querySelector("img")).not.toBeNull();
  expect(rpc.artifacts.get).toHaveBeenCalledTimes(2);
});

it("retries a failed download while its original consumer stays mounted", async () => {
  vi.mocked(rpc.artifacts.get).mockRejectedValueOnce(new Error("unavailable"));
  await act(async () => root.render(<Image key="first" target={{ botId: "retry" }} id="again" />));
  expect(container.querySelector("img")).toBeNull();
  expect(rpc.artifacts.get).toHaveBeenCalledOnce();

  await act(async () =>
    root.render(
      <>
        <Image key="first" target={{ botId: "retry" }} id="again" />
        <Image key="second" target={{ botId: "retry" }} id="again" />
      </>,
    ),
  );
  expect(rpc.artifacts.get).toHaveBeenCalledTimes(2);
  expect(container.querySelectorAll("img")).toHaveLength(1);
  expect(container.querySelector("img")?.getAttribute("src")).toBe("blob:photo");
});

it("paints a primed picture at once without fetching the server copy", async () => {
  primeArtifactImage({ botId: "primed" }, "just-sent", new Blob(["x"], { type: "image/png" }));
  await act(async () => root.render(<Image target={{ botId: "primed" }} id="just-sent" />));
  expect(container.querySelector("img")?.getAttribute("src")).toBe("blob:photo");
  expect(rpc.artifacts.get).not.toHaveBeenCalled();
  // Another chat's copy of the same id still downloads its own bytes.
  await act(async () => root.render(<Image target={{ botId: "other" }} id="just-sent" />));
  expect(rpc.artifacts.get).toHaveBeenCalledOnce();
});

it("keeps a just-sent picture through its grace period and drops it once the grace ends", () => {
  const now = vi.spyOn(Date, "now");
  try {
    createObjectURL.mockReturnValueOnce("blob:fresh");
    now.mockReturnValue(1_000);
    primeArtifactImage({ botId: "grace" }, "fresh", new Blob(["x"], { type: "image/png" }));
    // More pictures pour in before the bubble mounts; the fresh one is still waiting for it.
    now.mockReturnValue(31_000);
    for (let index = 0; index < 60; index += 1) {
      primeArtifactImage({ botId: "grace" }, `later-${index}`, new Blob(["x"], { type: "image/png" }));
    }
    expect(revokeObjectURL).not.toHaveBeenCalledWith("blob:fresh");
    // Once the grace is over the same entry is ordinary idle weight and is let go.
    now.mockReturnValue(62_000);
    primeArtifactImage({ botId: "grace" }, "last", new Blob(["x"], { type: "image/png" }));
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:fresh");
  } finally {
    now.mockRestore();
  }
});

it("holds a consumer for a loaded picture that leaves the viewport", async () => {
  createObjectURL.mockReturnValueOnce("blob:held");
  await act(async () => root.render(<Image target={{ botId: "hold" }} id="held" />));
  expect(container.querySelector("img")?.getAttribute("src")).toBe("blob:held");
  // Scrolled out of view: the picture keeps its bytes so it cannot be revoked under the img.
  await act(async () => root.render(<Image target={{ botId: "hold" }} id="held" enabled={false} />));
  for (let index = 0; index < 61; index += 1) {
    await act(async () =>
      root.render(
        <>
          <Image target={{ botId: "hold" }} id="held" enabled={false} />
          <Image key={`pile-${index}`} target={{ botId: "pile" }} id={`pile-${index}`} />
        </>,
      ),
    );
  }
  await act(async () => root.render(<Image target={{ botId: "hold" }} id="held" enabled={false} />));
  expect(revokeObjectURL).not.toHaveBeenCalledWith("blob:held");
});

it("forgets a cached picture so the next read fetches its bytes again", async () => {
  primeArtifactImage({ botId: "forget" }, "broken", new Blob(["x"], { type: "image/png" }));
  forgetArtifactImage({ botId: "forget" }, "broken");
  expect(revokeObjectURL).toHaveBeenCalledWith("blob:photo");
  await act(async () => root.render(<Image target={{ botId: "forget" }} id="broken" />));
  expect(rpc.artifacts.get).toHaveBeenCalledOnce();
  expect(container.querySelector("img")?.getAttribute("src")).toBe("blob:photo");
});
