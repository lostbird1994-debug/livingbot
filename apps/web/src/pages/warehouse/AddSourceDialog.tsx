import type { Bot } from "@livingbot/contracts";
import { BotAvatar, Button, Input, toast } from "@livingbot/ui-web";
import { Loader2, Upload } from "lucide-react";
import { type ClipboardEvent, type DragEvent, useState } from "react";
import { addSource, inspectFolder, saveFeishuCredentials, selectFeishuBot } from "./api";
import { FeishuAccess } from "./FeishuAccess";
import { errorText, SOURCE_KINDS } from "./format";
import { SourceIcon } from "./icons";
import { classifyLinkInput } from "./link-input";
import { Modal } from "./Modal";
import { baseName, chooseDirectoryPath, pathForFile } from "./picker";
import type { AddSourceInput, SourceKind, WarehouseSource } from "./types";
import { useWarehouseIntegrations } from "./useWarehouse";

type Draft = {
  kind: SourceKind;
  name: string;
  locator?: string;
  link?: string;
  paths?: string[];
  feishu?: boolean;
  /** Markers found in a dropped folder (.git, package.json…), kept only to explain the guess. */
  markers?: string[];
};

function kindLabel(kind: SourceKind): string {
  return SOURCE_KINDS[kind]?.label ?? "";
}

/** A pasted URL, including when it comes wrapped in share text; null for ordinary words. */
function extractUrl(text: string): string | null {
  const match = /https?:\/\/[^\s<>"']+/i.exec(text);
  if (match) return match[0];
  const trimmed = text.trim();
  if (/^[\w-]+(\.[\w-]+)+(\/\S*)?$/i.test(trimmed)) return trimmed;
  return null;
}

/** Two-step add flow: pick or paste something, then name it and pick who may use it. */
export function AddSourceDialog({
  bots,
  onClose,
  onAdded,
}: {
  bots: Bot[];
  onClose: () => void;
  onAdded: (source?: WarehouseSource) => Promise<void> | void;
}) {
  const [step, setStep] = useState<"pick" | "configure">("pick");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [name, setName] = useState("");
  const [selectedBots, setSelectedBots] = useState<string[]>([]);
  const [note, setNote] = useState("");
  const [linkInput, setLinkInput] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [manual, setManual] = useState<"folder" | "files" | null>(null);
  const [manualPath, setManualPath] = useState("");
  const [appId, setAppId] = useState("");
  const [appSecret, setAppSecret] = useState("");
  const [credError, setCredError] = useState("");
  const [savingCred, setSavingCred] = useState(false);
  const [usingBot, setUsingBot] = useState<string | null>(null);
  const [manualOpen, setManualOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const feishu = Boolean(draft?.feishu);
  const integrations = useWarehouseIntegrations(step === "configure" && feishu);
  const feishuIntegration = integrations.data?.feishu;
  const connectedApps = feishuIntegration?.connected ?? [];
  const showManualForm = manualOpen || connectedApps.length === 0;

  /**
   * Open a local folder in the confirm step. Inspecting only suggests a kind; the user sees
   * the guess and may switch it back to a plain folder (or up to a project) before adding.
   */
  async function openFolder(path: string) {
    const clean = path.trim();
    if (!clean) return;
    setError("");
    setManual(null);
    let markers: string[] = [];
    try {
      markers = (await inspectFolder(clean)).markers;
    } catch {
      // The guess is optional; a bad path still reaches the server and gets its own message.
    }
    const kind: SourceKind = markers.length ? "project" : "local_dir";
    const label = baseName(clean) || kindLabel(kind);
    setDraft({ kind, name: label, locator: clean, markers });
    setName(label);
    setSelectedBots([]);
    setNote("");
    setStep("configure");
  }

  function configureFiles(paths: string[]) {
    const clean = paths.map((path) => path.trim()).filter(Boolean);
    if (!clean.length) return;
    const label =
      clean.length === 1
        ? baseName(clean[0]!) || "文件集"
        : `${baseName(clean[0]!) || "文件"} 等 ${clean.length} 个文件`;
    setError("");
    setManual(null);
    setDraft({ kind: "files", name: label, paths: clean });
    setName(label);
    setSelectedBots([]);
    setNote("");
    setStep("configure");
  }

  async function pickFolder() {
    setError("");
    const picked = await chooseDirectoryPath("选择文件夹");
    if (!picked.supported) {
      setManual("folder");
      return;
    }
    if (picked.path) await openFolder(picked.path);
  }

  function handleDrop(event: DragEvent<HTMLElement>) {
    event.preventDefault();
    setDragOver(false);
    const files = Array.from(event.dataTransfer.files ?? []);
    if (!files.length) return;
    const items = Array.from(event.dataTransfer.items ?? []);
    const firstEntry =
      items.length && typeof items[0]!.webkitGetAsEntry === "function"
        ? items[0]!.webkitGetAsEntry()
        : null;
    const paths = files.map(pathForFile);
    if (paths.some((path) => !path)) {
      setManual("files");
      setError("浏览器里拿不到拖入文件的完整路径，请手动填写文件路径");
      return;
    }
    if (files.length === 1 && firstEntry?.isDirectory) {
      void openFolder(paths[0]!);
      return;
    }
    configureFiles(paths);
  }

  function identifyLink(raw: string) {
    setError("");
    const guess = classifyLinkInput(raw);
    if (!guess.ok) {
      setError(guess.error);
      return;
    }
    setDraft({
      kind: guess.kind,
      name: guess.name,
      link: raw.trim(),
      feishu: guess.kind === "feishu_bitable" || guess.kind === "feishu_doc",
    });
    setName(guess.name);
    setSelectedBots([]);
    setNote("");
    setStep("configure");
  }

  /** Pasting a link moves straight to the confirm step; ordinary words paste normally. */
  function handlePaste(event: ClipboardEvent<HTMLInputElement>) {
    const pasted = event.clipboardData?.getData("text") ?? "";
    const link = extractUrl(pasted);
    if (!link) return;
    event.preventDefault();
    setLinkInput(link);
    identifyLink(link);
  }

  function switchKind(kind: "local_dir" | "project") {
    setDraft((current) => (current ? { ...current, kind } : current));
  }

  function backToPick() {
    setError("");
    setDraft(null);
    setStep("pick");
  }

  async function chooseFeishuBot(botId: string, botName: string) {
    if (usingBot) return;
    setUsingBot(botId);
    setCredError("");
    try {
      await selectFeishuBot(botId);
      await integrations.refetch();
      toast.success(`已选用「${botName}」的飞书应用`);
    } catch (cause) {
      setCredError(errorText(cause));
    } finally {
      setUsingBot(null);
    }
  }

  async function saveCredentials() {
    if (!appId.trim() || !appSecret.trim()) {
      setCredError("App ID 和 App Secret 都要填");
      return;
    }
    setSavingCred(true);
    setCredError("");
    try {
      await saveFeishuCredentials(appId.trim(), appSecret.trim());
      await integrations.refetch();
      setAppId("");
      setAppSecret("");
      toast.success("飞书凭证已保存");
    } catch (cause) {
      setCredError(errorText(cause));
    } finally {
      setSavingCred(false);
    }
  }

  async function confirm() {
    if (!draft || busy) return;
    const chosen = name.trim() || draft.name;
    const input: AddSourceInput = { name: chosen, botIds: selectedBots };
    const trimmedNote = note.trim();
    if (trimmedNote) input.note = trimmedNote;
    if (draft.link) input.link = draft.link;
    else if (draft.paths) {
      input.kind = "files";
      input.paths = draft.paths;
    } else {
      input.kind = draft.kind;
      input.locator = draft.locator;
    }
    setBusy(true);
    setError("");
    try {
      const source = await addSource(input);
      await onAdded(source);
      onClose();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  function toggleBot(botId: string) {
    setSelectedBots((current) =>
      current.includes(botId) ? current.filter((id) => id !== botId) : [...current, botId],
    );
  }

  const isFolderDraft =
    Boolean(draft?.locator) && (draft?.kind === "local_dir" || draft?.kind === "project");

  return (
    <Modal
      title="添加资料"
      onClose={onClose}
      footer={
        step === "pick" ? (
          <Button variant="ghost" onClick={onClose}>
            取消
          </Button>
        ) : (
          <>
            <Button variant="ghost" onClick={backToPick}>
              返回
            </Button>
            <Button variant="ghost" onClick={onClose}>
              取消
            </Button>
            <Button disabled={busy || !name.trim()} onClick={() => void confirm()}>
              {busy ? <Loader2 className="size-3.5 animate-spin" /> : null}
              添加
            </Button>
          </>
        )
      }
    >
      {step === "pick" ? (
        <div>
          <button
            type="button"
            onClick={() => void pickFolder()}
            onDragOver={(event) => {
              event.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={handleDrop}
            className={`mt-4 flex w-full cursor-pointer flex-col items-center gap-[7px] rounded-xl border-[1.5px] border-dashed px-4 py-6 text-[13px] text-muted-foreground transition ${
              dragOver ? "border-ring bg-accent" : "border-border bg-muted/40 hover:bg-muted/70"
            }`}
          >
            <Upload
              aria-hidden="true"
              className="size-[22px] text-muted-foreground"
              strokeWidth={1.6}
            />
            <span>把文件夹或文件拖到这里</span>
            <small className="text-[11.5px] text-muted-foreground">
              或点击选择文件夹 · 原地登记，不会移动文件
            </small>
          </button>

          <div className="my-3.5 flex items-center gap-2.5 text-xs text-muted-foreground">
            <span aria-hidden="true" className="h-px flex-1 bg-border" />
            或者
            <span aria-hidden="true" className="h-px flex-1 bg-border" />
          </div>

          {manual ? (
            <div className="mt-2">
              {manual === "folder" ? (
                <div className="flex items-center gap-2">
                  <input
                    aria-label="文件夹路径"
                    placeholder="输入文件夹的绝对路径"
                    value={manualPath}
                    onChange={(event) => setManualPath(event.target.value)}
                    className="h-8 min-w-0 flex-1 rounded-lg border border-border bg-background px-2.5 text-sm outline-none focus:border-ring"
                  />
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={!manualPath.trim()}
                    onClick={() => void openFolder(manualPath)}
                  >
                    确定
                  </Button>
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  <textarea
                    aria-label="文件路径（每行一个）"
                    placeholder="每行输入一个文件的绝对路径"
                    rows={3}
                    value={manualPath}
                    onChange={(event) => setManualPath(event.target.value)}
                    className="w-full rounded-lg border border-border bg-background px-2.5 py-2 text-sm outline-none focus:border-ring"
                  />
                  <Button
                    variant="outline"
                    size="sm"
                    className="self-end"
                    disabled={!manualPath.trim()}
                    onClick={() =>
                      configureFiles(manualPath.split(/\r?\n/).map((line) => line.trim()))
                    }
                  >
                    确定
                  </Button>
                </div>
              )}
            </div>
          ) : null}

          <div className="mt-2">
            <input
              aria-label="链接"
              placeholder="贴链接：飞书文档、多维表格、网页，粘进来就识别"
              value={linkInput}
              onChange={(event) => {
                setLinkInput(event.target.value);
                if (error) setError("");
              }}
              onPaste={handlePaste}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                const link = extractUrl(linkInput) ?? linkInput.trim();
                if (link) identifyLink(link);
              }}
              className="h-[34px] w-full min-w-0 rounded-[10px] border border-border bg-background px-3 text-[13px] outline-none placeholder:text-muted-foreground focus:border-ring focus:shadow-[0_0_0_3px_rgba(30,134,252,0.13)]"
            />
          </div>

          {error ? (
            <p role="alert" className="mt-3 text-sm text-destructive">
              {error}
            </p>
          ) : null}
        </div>
      ) : null}

      {step === "configure" && draft ? (
        <div>
          <div className="mt-4 flex items-center gap-2.5 rounded-xl border border-border p-2.5">
            <SourceIcon kind={draft.kind} />
            <Input
              aria-label="名称"
              value={name}
              onChange={(event) => setName(event.target.value)}
              className="h-[30px] min-w-0 flex-1 border-0 bg-transparent px-1 text-[13.5px] font-medium shadow-none focus-visible:ring-0"
            />
            {isFolderDraft ? (
              // biome-ignore lint/a11y/useSemanticElements: 这一组是分段切换按钮，用 fieldset 会带进默认表单样式。
              <div
                role="group"
                aria-label="收录方式"
                className="inline-flex shrink-0 rounded-full bg-muted p-[2px] text-[11.5px]"
              >
                {(["local_dir", "project"] as const).map((option) => (
                  <button
                    key={option}
                    type="button"
                    aria-pressed={draft.kind === option}
                    onClick={() => switchKind(option)}
                    className={`h-[22px] rounded-full px-2 transition ${
                      draft.kind === option
                        ? "bg-background font-medium text-foreground shadow-sm"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {kindLabel(option)}
                  </button>
                ))}
              </div>
            ) : (
              <span className="shrink-0 whitespace-nowrap rounded-full bg-muted px-2 py-[3px] text-[11.5px] text-muted-foreground">
                {kindLabel(draft.kind)}
              </span>
            )}
          </div>

          {isFolderDraft ? (
            <p className="mb-0 mt-2.5 text-xs leading-relaxed text-muted-foreground">
              {draft.kind === "project"
                ? draft.markers?.length
                  ? `认出 ${draft.markers.slice(0, 3).join("、")}，按本机项目收：多读分支和启动命令，卡片上可以一键启动。`
                  : "按本机项目收：会读分支和启动命令；没看到 .git 或 package.json，可能认不出启动命令。"
                : draft.markers?.length
                  ? `只当资料读，不启动。这里面看起来是个代码项目（有 ${draft.markers[0]}），想启动就切到「本机项目」。`
                  : "只当资料读：Bot 能翻目录、看文件，不会启动任何东西。"}
            </p>
          ) : null}

          {draft.kind === "miaoda" ? (
            <div className="mt-3 rounded-xl border border-border bg-muted/40 p-3">
              <p className="m-0 text-xs leading-relaxed text-muted-foreground">
                这是飞书妙搭应用，需要登录飞书才能打开；收下后点开卡片直接看。
              </p>
            </div>
          ) : null}

          {draft.feishu ? (
            <>
              <div className="mt-3 rounded-xl border border-border bg-muted/40 p-3">
                <FeishuAccess
                  integration={feishuIntegration}
                  onChanged={async () => {
                    await integrations.refetch();
                  }}
                  missingAppHint="还没有可用的飞书应用：先到任意 Bot 的设置 → 渠道 里连接飞书，或展开下面「高级 · 用应用身份访问」填写 App ID / App Secret。"
                />
              </div>
              <div className="mt-2 rounded-xl border border-border bg-muted/40 p-3">
                <button
                  type="button"
                  aria-expanded={advancedOpen}
                  onClick={() => setAdvancedOpen((open) => !open)}
                  className="text-xs text-muted-foreground underline-offset-2 hover:underline"
                >
                  {advancedOpen ? "▾" : "▸"} 高级 · 用应用身份访问
                </button>
                {advancedOpen ? (
                  <>
                    <p className="mb-0 mt-2 text-xs leading-relaxed text-muted-foreground">
                      用飞书应用自己的身份读，能读到哪些文档取决于应用被授权了哪些；不用登录你的飞书账号。
                    </p>
                    {connectedApps.length ? (
                      <div className="mt-2 flex flex-col gap-1.5">
                        {connectedApps.map((app) => (
                          <button
                            key={app.botId}
                            type="button"
                            aria-label={`用 ${app.botName} 的飞书应用`}
                            disabled={usingBot !== null}
                            onClick={() => void chooseFeishuBot(app.botId, app.botName)}
                            className="flex h-9 items-center gap-2 rounded-lg border border-border bg-background px-2.5 text-left text-[13px] transition hover:border-foreground/25 disabled:opacity-60"
                          >
                            <span className="min-w-0 flex-1 truncate font-medium">
                              {app.botName}
                            </span>
                            <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
                              {app.appId}
                            </span>
                            <span className="shrink-0 text-[12.5px] text-primary">
                              {usingBot === app.botId ? "选用中…" : "用这个"}
                            </span>
                          </button>
                        ))}
                      </div>
                    ) : null}
                    {connectedApps.length ? (
                      <button
                        type="button"
                        onClick={() => setManualOpen((open) => !open)}
                        className="mt-2 text-xs text-muted-foreground underline-offset-2 hover:underline"
                      >
                        {manualOpen ? "▾" : "▸"} 手动填写 App ID / App Secret
                      </button>
                    ) : null}
                    {showManualForm ? (
                      <div className="mt-2 flex gap-2">
                        <input
                          aria-label="App ID"
                          placeholder="App ID"
                          value={appId}
                          onChange={(event) => setAppId(event.target.value)}
                          className="h-8 min-w-0 flex-1 rounded-lg border border-border bg-background px-2.5 text-sm outline-none focus:border-ring"
                        />
                        <input
                          aria-label="App Secret"
                          placeholder="App Secret"
                          type="password"
                          value={appSecret}
                          onChange={(event) => setAppSecret(event.target.value)}
                          className="h-8 min-w-0 flex-1 rounded-lg border border-border bg-background px-2.5 text-sm outline-none focus:border-ring"
                        />
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={savingCred}
                          onClick={() => void saveCredentials()}
                        >
                          {savingCred ? <Loader2 className="size-3.5 animate-spin" /> : null}
                          保存凭证
                        </Button>
                      </div>
                    ) : null}
                    {credError ? (
                      <p role="alert" className="mt-2 text-sm text-destructive">
                        {credError}
                      </p>
                    ) : null}
                  </>
                ) : null}
              </div>
            </>
          ) : null}

          <p className="mb-0 mt-4 text-xs text-muted-foreground">备注（可选）</p>
          <textarea
            aria-label="备注（可选）"
            placeholder="写点背景：这份资料的来历、权威性、什么时候该用它……"
            rows={2}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            className="mt-2 w-full resize-y rounded-xl border border-border bg-background px-3 py-2 text-[13px] leading-relaxed outline-none placeholder:text-muted-foreground focus:border-ring focus:shadow-[0_0_0_3px_rgba(30,134,252,0.13)]"
          />

          <p className="mb-0 mt-4 text-xs text-muted-foreground">谁能用</p>
          <div className="mt-2 flex flex-wrap gap-[7px]">
            {bots.map((bot) => {
              const on = selectedBots.includes(bot.id);
              return (
                <button
                  key={bot.id}
                  type="button"
                  aria-pressed={on}
                  aria-label={bot.name}
                  onClick={() => toggleBot(bot.id)}
                  className={`inline-flex h-[30px] items-center gap-1.5 rounded-full border px-2.5 pl-1.5 text-[12.5px] transition ${
                    on
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-background hover:border-foreground/25"
                  }`}
                >
                  <BotAvatar
                    color={bot.color}
                    avatarSet={bot.avatarSet}
                    identity={bot.id}
                    size={20}
                  />
                  {bot.name}
                </button>
              );
            })}
            {!bots.length ? (
              <span className="text-xs text-muted-foreground">还没有 Bot</span>
            ) : null}
          </div>

          <p className="mb-0 mt-3 text-[11.5px] text-muted-foreground">
            {draft.kind === "miaoda"
              ? "添加后保存链接，不会移动或修改你的文件。"
              : "添加后立刻建立目录，不会移动或修改你的文件。"}
          </p>

          {error ? (
            <p role="alert" className="mt-3 text-sm text-destructive">
              {error}
            </p>
          ) : null}
        </div>
      ) : null}
    </Modal>
  );
}
