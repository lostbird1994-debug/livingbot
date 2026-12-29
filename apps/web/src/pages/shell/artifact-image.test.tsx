// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const get = vi.hoisted(() => vi.fn());
vi.mock("../../lib/rpc", () => ({
  rpc: { artifacts: { get } },
}));
vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (parts: TemplateStringsArray, ...values: unknown[]) =>
      parts.reduce((text, part, index) => text + (index ? values[index - 1] : "") + part, ""),
  }),
  Trans: ({ children }: { children: ReactNode }) => children,
}));

import { ArtifactImage } from "./message-cards";

const createObjectURL = vi.fn(() => "blob:photo");
const revokeObjectURL = vi.fn();
const artifact = { contentBase64: "AA==", mimeType: "image/png" };
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("URL", { createObjectURL, revokeObjectURL });
  get.mockResolvedValue(artifact);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("reloads a picture whose cached bytes failed to paint, then falls back gracefully", async () => {
  createObjectURL.mockReturnValueOnce("blob:stale");
  await act(async () =>
    root.render(<ArtifactImage target={{ botId: "bot" }} artifactId="pic" name="pic.jpg" />),
  );
  const first = host.querySelector("img");
  expect(first?.getAttribute("src")).toBe("blob:stale");
  expect(get).toHaveBeenCalledOnce();

  // The object URL was revoked under the <img>: throw the bad entry away and fetch again.
  await act(async () => {
    first?.dispatchEvent(new Event("error", { bubbles: false }));
  });
  expect(revokeObjectURL).toHaveBeenCalledWith("blob:stale");
  expect(get).toHaveBeenCalledTimes(2);
  const second = host.querySelector("img");
  expect(second?.getAttribute("src")).toBe("blob:photo");

  // A second failure is final: keep the placeholder instead of a broken picture.
  await act(async () => {
    second?.dispatchEvent(new Event("error", { bubbles: false }));
  });
  expect(host.querySelector("img")).toBeNull();
  expect(host.querySelector('[role="img"][aria-label="pic.jpg"]')).not.toBeNull();
  expect(get).toHaveBeenCalledTimes(2);
});
