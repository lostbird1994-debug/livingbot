// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DocumentTab } from "../../lib/document-tabs";
import type { RpcClient } from "../../lib/rpc";
import { DocumentBody } from "./document-panel";

vi.mock("@lingui/react/macro", () => {
  const t = (strings: TemplateStringsArray) => strings.join("");
  return { useLingui: () => ({ t }) };
});
vi.mock("@livingbot/chat-ui/web", () => ({
  ChatMarkdown: ({ children }: { children: ReactNode }) => <div data-markdown>{children}</div>,
}));
vi.mock("@livingbot/ui-web", () => ({
  Button: ({ children, ...props }: { children?: ReactNode }) => (
    <button {...props}>{children}</button>
  ),
  Spinner: () => <span data-spinner />,
}));

const get = vi.fn();
const rpc = { artifacts: { get }, threads: { filePreview: vi.fn() } } as unknown as RpcClient;
const markdown: DocumentTab = {
  id: "md",
  kind: "artifact",
  artifactId: "md",
  name: "notes.md",
  mimeType: "text/markdown",
  target: { botId: "bot" },
};
const csv: DocumentTab = {
  id: "csv",
  kind: "artifact",
  artifactId: "csv",
  name: "shipping.csv",
  mimeType: "text/csv",
  target: { botId: "bot" },
};
const zip: DocumentTab = {
  id: "zip",
  kind: "artifact",
  artifactId: "zip",
  name: "archive.zip",
  mimeType: "application/zip",
  target: { botId: "bot" },
};

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  get.mockReset();
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it("renders Markdown through the chat renderer", async () => {
  get.mockResolvedValue({ contentBase64: btoa("# Report") });
  await act(async () => root.render(<DocumentBody document={markdown} rpc={rpc} />));
  expect(host.querySelector("[role=tabpanel]")?.getAttribute("aria-label")).toBe("notes.md");
  expect(host.textContent).toBe("# Report");
});

it("shows a plain text file as monospace text, not rendered markdown", async () => {
  get.mockResolvedValue({ contentBase64: btoa("a,b\n1,2") });
  await act(async () => root.render(<DocumentBody document={csv} rpc={rpc} />));
  expect(host.querySelector("pre")?.textContent).toBe("a,b\n1,2");
  expect(host.querySelector("[data-markdown]")).toBeNull();
});

it("explains a format it cannot render and offers the download", async () => {
  await act(async () => root.render(<DocumentBody document={zip} rpc={rpc} />));
  expect(host.textContent).toContain("No preview for this file type.");
  const download = [...host.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("Download"),
  );
  expect(download).toBeDefined();
  expect(get).not.toHaveBeenCalled();
});
