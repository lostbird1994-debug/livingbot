// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  fetch: vi.fn(),
  download: vi.fn(),
  create: vi.fn(),
  revoke: vi.fn(),
  fileAction: vi.fn(),
  fileInfo: vi.fn(),
}));
vi.mock("../lib/rpc", () => ({
  rpc: { artifacts: { fileAction: mocks.fileAction, fileInfo: mocks.fileInfo } },
}));
vi.mock("../lib/artifact-open", () => ({
  fetchArtifactBytes: mocks.fetch,
  downloadArtifact: mocks.download,
  downloadArtifactBytes: vi.fn(),
}));
vi.mock("@lingui/react/macro", () => {
  const t = (strings: TemplateStringsArray, ...values: unknown[]) =>
    strings.reduce((text, part, index) => text + part + (values[index] ?? ""), "");
  return { useLingui: () => ({ t }), Trans: ({ children }: { children: ReactNode }) => children };
});
vi.mock("@lingui/core/macro", () => ({
  t: (strings: TemplateStringsArray, ...values: unknown[]) =>
    `«${strings.reduce((text, part, index) => text + part + (values[index] ?? ""), "")}»`,
}));
vi.mock("./PdfViewer", () => ({ PdfViewer: () => null }));
vi.mock("@livingbot/chat-ui/web", () => ({ ChatMarkdown: () => null }));

import { DocumentTabsProvider } from "../lib/document-tabs";
import { setFileOpenMode } from "../lib/opening-prefs";
import { ArtifactFileCard } from "./ArtifactFileCard";

let root: ReturnType<typeof createRoot> | undefined;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "URL",
    class extends URL {
      static override createObjectURL = mocks.create;
      static override revokeObjectURL = mocks.revoke;
    },
  );
  mocks.create.mockReset().mockReturnValue("blob:audio-preview");
  mocks.revoke.mockReset();
  mocks.fetch.mockReset().mockResolvedValue(new Uint8Array([1, 2, 3]));
  mocks.download.mockReset().mockResolvedValue(undefined);
  mocks.fileAction.mockReset().mockResolvedValue({ ok: true });
  mocks.fileInfo.mockReset().mockResolvedValue({ sourcePath: null });
  setFileOpenMode("preview");
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
it("copies this Mac's path for a delivered file from the card menu", async () => {
  const path = "/workspace/tasks/t-1/deliveries/a-1/科目明细表.xlsx";
  mocks.fileInfo.mockResolvedValue({ sourcePath: path, size: 4096 });
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  await act(async () =>
    root?.render(
      <ArtifactFileCard
        compact
        target={{ botId: "bot-1" }}
        artifactId="a-1"
        name="科目明细表.xlsx"
        mimeType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        size={4096}
      />,
    ),
  );
  const trigger = container.querySelector<HTMLButtonElement>(
    'button[aria-label="科目明细表.xlsx 的操作"]',
  );
  expect(trigger).not.toBeNull();
  await act(async () => trigger?.click());
  const copy = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (item) => item.textContent === "复制文件路径",
  );
  expect(copy).toBeTruthy();
  await act(async () => copy!.click());
  expect(mocks.fileInfo).toHaveBeenCalledExactlyOnceWith({ artifactId: "a-1" });
  expect(writeText).toHaveBeenCalledExactlyOnceWith(path);
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

it("recognizes a legacy dotted spreadsheet title and previews it beside the chat", async () => {
  const title = "季度报表.1115（修订版）";
  const openDocument = vi.fn();
  await act(async () =>
    root?.render(
      <DocumentTabsProvider value={openDocument}>
        <ArtifactFileCard
          compact
          target={{ botId: "bot-1" }}
          artifactId="legacy-sheet"
          name={title}
          mimeType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          size={4096}
        />
      </DocumentTabsProvider>,
    ),
  );
  expect(container.querySelector("svg.text-file-sheet")).not.toBeNull();
  const button = container.querySelector<HTMLButtonElement>(`button[title="${title}.xlsx"]`);
  expect(button).not.toBeNull();
  await act(async () => button?.click());
  // The setting says "preview", and an Office file has a viewer, so it opens here.
  expect(openDocument).toHaveBeenCalledWith({
    kind: "artifact",
    artifactId: "legacy-sheet",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    name: `${title}.xlsx`,
    target: { botId: "bot-1" },
  });
  expect(mocks.fileAction).not.toHaveBeenCalled();
  expect(mocks.fetch).not.toHaveBeenCalled();
  expect(mocks.download).not.toHaveBeenCalled();
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

it("hands a Word file to this Mac when the setting says the system app", async () => {
  setFileOpenMode("system");
  const openDocument = vi.fn();
  await act(async () =>
    root?.render(
      <DocumentTabsProvider value={openDocument}>
        <ArtifactFileCard
          compact
          target={{ botId: "bot-1" }}
          artifactId="word-1"
          name="季度报告.docx"
          mimeType="application/vnd.openxmlformats-officedocument.wordprocessingml.document"
          size={4096}
        />
      </DocumentTabsProvider>,
    ),
  );
  const button = container.querySelector<HTMLButtonElement>('button[title="季度报告.docx"]');
  expect(button).not.toBeNull();
  await act(async () => button?.click());
  expect(mocks.fileAction).toHaveBeenCalledExactlyOnceWith({
    artifactId: "word-1",
    action: "open",
    version: "source",
  });
  expect(openDocument).not.toHaveBeenCalled();
});
it.each([
  ["audio/mpeg", "mp3"],
  ["audio/wav", "wav"],
  ["audio/ogg", "ogg"],
  ["audio/mp4", "m4a"],
])("renders %s controls, keeps download, and revokes playback URL", async (mimeType, extension) => {
  await act(async () =>
    root?.render(
      <ArtifactFileCard
        target={{ botId: "bot-1" }}
        artifactId="audio-1"
        name="clip"
        mimeType={mimeType}
        size={3}
      />,
    ),
  );
  expect(mocks.fetch).not.toHaveBeenCalled();
  expect(container.querySelector("audio")).toBeNull();
  await act(async () =>
    container.querySelector<HTMLButtonElement>('button[aria-label="Play clip"]')?.click(),
  );
  const audio = container.querySelector("audio");
  expect(audio?.hasAttribute("controls")).toBe(true);
  expect(audio?.getAttribute("preload")).toBe("metadata");
  expect(audio?.getAttribute("aria-label")).toBe("clip");
  expect(audio?.getAttribute("src")).toBe("blob:audio-preview");
  expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1);
  expect(mocks.create.mock.calls[0]?.[0].type).toBe(mimeType);
  expect(mocks.fetch).toHaveBeenCalledWith({ botId: "bot-1" }, "audio-1");
  const download = container.querySelector<HTMLButtonElement>('button[aria-label="Download clip"]');
  expect(download).not.toBeNull();
  await act(async () => download?.click());
  expect(mocks.download).toHaveBeenCalledWith(
    { botId: "bot-1" },
    "audio-1",
    `clip.${extension}`,
    mimeType,
  );
  await act(async () => root?.unmount());
  root = undefined;
  expect(mocks.revoke).toHaveBeenCalledExactlyOnceWith("blob:audio-preview");
});
it("retains the download control when playback bytes fail to load", async () => {
  mocks.fetch.mockRejectedValueOnce(new Error("unavailable"));
  await act(async () =>
    root?.render(
      <ArtifactFileCard
        target={{ groupId: "group-1" }}
        artifactId="audio-1"
        name="clip"
        mimeType="audio/mpeg"
        size={3}
      />,
    ),
  );
  await act(async () =>
    container.querySelector<HTMLButtonElement>('button[aria-label="Play clip"]')?.click(),
  );
  expect(container.querySelector("audio")).toBeNull();
  expect(container.querySelector('[role="alert"]')).not.toBeNull();
  expect(container.querySelector('button[aria-label="Download clip"]')).not.toBeNull();
  expect(mocks.create).not.toHaveBeenCalled();
  await act(async () =>
    container.querySelector<HTMLButtonElement>('button[aria-label="Download clip"]')?.click(),
  );
  expect(mocks.download).toHaveBeenCalledWith(
    { groupId: "group-1" },
    "audio-1",
    "clip.mp3",
    "audio/mpeg",
  );
});

function renderClip(artifactId = "audio-1") {
  root?.render(
    <ArtifactFileCard
      target={{ groupId: "group-1" }}
      artifactId={artifactId}
      name="clip"
      mimeType="audio/mpeg"
      size={3}
    />,
  );
}

it("downloads independently before playback", async () => {
  await act(async () => renderClip());
  await act(async () =>
    container.querySelector<HTMLButtonElement>('button[aria-label="Download clip"]')?.click(),
  );
  expect(mocks.download).toHaveBeenCalledTimes(1);
  expect(mocks.fetch).not.toHaveBeenCalled();
  expect(container.querySelector("audio")).toBeNull();
});

it.each(["unmount", "change"])(
  "ignores pending bytes after %s and suppresses duplicate play",
  async (cleanup) => {
    let resolve!: (bytes: Uint8Array) => void;
    mocks.fetch.mockReturnValueOnce(
      new Promise<Uint8Array>((done) => {
        resolve = done;
      }),
    );
    await act(async () => renderClip());
    const play = container.querySelector<HTMLButtonElement>('button[aria-label="Play clip"]')!;
    await act(async () => {
      play.click();
      play.click();
    });
    expect(mocks.fetch).toHaveBeenCalledExactlyOnceWith({ groupId: "group-1" }, "audio-1");
    expect(container.querySelector('[role="status"]')).not.toBeNull();
    await act(async () => {
      if (cleanup === "change") renderClip("audio-2");
      else {
        root?.unmount();
        root = undefined;
      }
    });
    await act(async () => resolve(new Uint8Array([1])));
    expect(mocks.create).not.toHaveBeenCalled();
    expect(container.querySelector("audio")).toBeNull();
  },
);

it("stops playback and revokes the old URL on artifact change", async () => {
  await act(async () => renderClip());
  await act(async () =>
    container.querySelector<HTMLButtonElement>('button[aria-label="Play clip"]')?.click(),
  );
  await act(async () => renderClip("audio-2"));
  expect(mocks.revoke).toHaveBeenCalledExactlyOnceWith("blob:audio-preview");
  expect(HTMLMediaElement.prototype.pause).toHaveBeenCalledTimes(1);
  expect(container.querySelector("audio")).toBeNull();
  expect(mocks.fetch).toHaveBeenCalledTimes(1);
});

it("keeps controls when automatic playback is rejected", async () => {
  vi.mocked(HTMLMediaElement.prototype.play).mockRejectedValueOnce(new Error("blocked"));
  await act(async () => renderClip());
  await act(async () =>
    container.querySelector<HTMLButtonElement>('button[aria-label="Play clip"]')?.click(),
  );
  expect(container.querySelector("audio")?.hasAttribute("controls")).toBe(true);
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

it("translates every size unit and rolls up instead of 1,024.0 KB or 1,536.0 MB", async () => {
  await act(async () =>
    root?.render(
      [512, 1024, 1048575, 1610612736, 1.5 * 1024 ** 4].map((size) => (
        <ArtifactFileCard
          key={size}
          target={{ botId: "b" }}
          artifactId={`a${size}`}
          name={`f${size}.zip`}
          mimeType="application/zip"
          size={size}
        />
      )),
    ),
  );
  const sizes = [...container.querySelectorAll('[data-testid="artifact-file-size"]')].map(
    (el) => el.textContent,
  );
  expect(sizes).toEqual(["«512 B»", "«1 KB»", "«1 MB»", "«1.5 GB»", "«1.5 TB»"]);
});

it.each([true, false])(
  "opens Markdown in a document tab (compact=%s) without fetching a modal",
  async (compact) => {
    const openDocument = vi.fn();
    const target = { botId: "bot", taskSessionId: "task" };
    await act(async () =>
      root?.render(
        <DocumentTabsProvider value={openDocument}>
          <ArtifactFileCard
            compact={compact}
            target={target}
            artifactId="md"
            name="report.md"
            mimeType="text/markdown"
          />
        </DocumentTabsProvider>,
      ),
    );
    const button = container.querySelector<HTMLButtonElement>(
      compact ? 'button[title="report.md"]' : 'button[aria-label="Preview report.md"]',
    );
    expect(button).not.toBeNull();
    await act(async () => button!.click());
    expect(openDocument).toHaveBeenCalledWith({
      kind: "artifact",
      artifactId: "md",
      mimeType: "text/markdown",
      name: "report.md",
      target,
    });
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(document.querySelector("[role=dialog]")).toBeNull();
  },
);
