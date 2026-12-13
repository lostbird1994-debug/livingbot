// @vitest-environment jsdom
import type { ComponentProps, ReactNode } from "react";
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
  NativeSelect: (props: ComponentProps<"select">) => <select {...props} />,
  NativeSelectOption: (props: ComponentProps<"option">) => <option {...props} />,
  Spinner: () => <span data-spinner />,
}));

vi.mock("../../components/OfficeDocument", () => ({
  OfficeDocument: ({ name, bytes }: { name: string; bytes: Uint8Array }) => (
    <div data-office={name} data-bytes={bytes.length} />
  ),
}));

const get = vi.fn();
const listVersions = vi.fn();
const fileBytes = vi.fn();
const filePreview = vi.fn();
const downloadFile = vi.fn();
const rpc = {
  artifacts: { get, listVersions },
  threads: { filePreview, fileBytes },
  computer: { downloadFile },
} as unknown as RpcClient;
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
  listVersions.mockReset();
  listVersions.mockResolvedValue([]);
  fileBytes.mockReset();
  filePreview.mockReset();
  downloadFile.mockReset();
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

it("reads any version of the open file from the one tab", async () => {
  const now = Date.now();
  listVersions.mockResolvedValue([
    { id: "v2", version: 2, name: "notes.md", createdAt: new Date(now).toISOString() },
    { id: "v1", version: 1, name: "notes.md", createdAt: new Date(now - 86_400_000).toISOString() },
  ]);
  get.mockResolvedValue({ contentBase64: btoa("# newest") });
  await act(async () => root.render(<DocumentBody document={markdown} rpc={rpc} />));
  const select = host.querySelector("select");
  expect(select?.getAttribute("aria-label")).toBe("Version");
  expect(listVersions).toHaveBeenCalledWith({ familyId: "md" });

  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set?.call(select, "v1");
    select?.dispatchEvent(new Event("change", { bubbles: true }));
  });
  // The same tab reads the older copy: one file, one tab, whichever version is asked for.
  expect(get.mock.calls.at(-1)?.[0]).toEqual({ botId: "bot", artifactId: "v1" });
});

it("lays out a Word file the reply carried, from the bytes that message owns", async () => {
  fileBytes.mockResolvedValue({ name: "季度报告.docx", contentBase64: btoa("docx-bytes") });
  const word: DocumentTab = {
    id: "word",
    kind: "message",
    messageId: "m-1",
    path: "/Users/someone/Documents/季度报告.docx",
    name: "季度报告.docx",
    target: { botId: "bot" },
  };
  await act(async () => root.render(<DocumentBody document={word} rpc={rpc} />));
  expect(fileBytes).toHaveBeenCalledWith({
    botId: "bot",
    messageId: "m-1",
    path: "/Users/someone/Documents/季度报告.docx",
  });
  expect(host.querySelector("[data-office]")?.getAttribute("data-office")).toBe("季度报告.docx");
  // The decoded bytes reach the viewer intact, not just the file's name.
  expect(host.querySelector("[data-office]")?.getAttribute("data-bytes")).toBe(
    String("docx-bytes".length),
  );
});

it("lays out a Word file from the Bot folder, from that file's bytes", async () => {
  downloadFile.mockResolvedValue({
    path: "bots/bot/report.docx",
    contentBase64: btoa("docx-bytes"),
  });
  const word: DocumentTab = {
    id: "ws-word",
    kind: "workspace",
    botId: "bot",
    path: "bots/bot/report.docx",
    name: "report.docx",
    target: { botId: "bot" },
  };
  await act(async () => root.render(<DocumentBody document={word} rpc={rpc} />));
  expect(downloadFile).toHaveBeenCalledWith({ botId: "bot", path: "bots/bot/report.docx" });
  expect(host.querySelector("[data-office]")?.getAttribute("data-office")).toBe("report.docx");
});
