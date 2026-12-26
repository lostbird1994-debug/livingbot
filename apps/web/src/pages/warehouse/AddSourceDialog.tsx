import type { Bot } from "@livingbot/contracts";
import { BotAvatar, Button, Input, toast } from "@livingbot/ui-web";
import { Code2, Link2, Loader2, Upload } from "lucide-react";
import { type DragEvent, useState } from "react";
import { selectFeishuBot, addSource, saveFeishuCredentials } from "./api";
import { errorText, SOURCE_KINDS } from "./format";
import { SourceIcon } from "./icons";
import { classifyLinkInput } from "./link-input";
import { Modal } from "./Modal";
import { baseName, chooseDirectoryPath, pathForFile } from "./picker";
import { ScanProjects } from "./ScanProjects";
import type { AddSourceInput, SourceKind, WarehouseSource } from "./types";
import { useWarehouseIntegrations } from "./useWarehouse";

type Draft = {
  kind: SourceKind;
  name: string;
  locator?: string;
  link?: string;
  paths?: string[];
  feishu?: boolean;
};

function kindLabel(kind: SourceKind): string {
  return SOURCE_KINDS[kind]?.label ?? "";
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
  const [step, setStep] = useState<"pick" | "configure" | "projects">("pick");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [name, setName] = useState("");
  const [selectedBots, setSelectedBots] = useState<string[]>([]);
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
  const feishu = Boolean(draft?.feishu);
  const integrations = useWarehouseIntegrations(step === "configure" && feishu);
  const feishuIntegration = integrations.data?.feishu;
  const needsCredentials = feishu && feishuIntegration?.configured === false;
  const connectedApps = feishuIntegration?.connected ?? [];
  const showManualForm = manualOpen || connectedApps.length === 0;

  function configureFolder(path: string) {
    const clean = path.trim();
    if (!clean) return;
    setError("");
    setManual(null);
    setDraft({ kind: "local_dir", name: baseName(clean) || "本地文件夹", locator: clean });
    setName(baseName(clean) || "本地文件夹");
    setSelectedBots([]);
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
    setStep("configure");
  }

  async function pickFolder() {
    setError("");
    const picked = await chooseDirectoryPath("选择文件夹");
    if (!picked.supported) {
      setManual("folder");
      return;
    }
    if (picked.path) configureFolder(picked.path);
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
      configureFolder(paths[0]!);
      return;
    }
    configureFiles(paths);
  }

  function identifyLink() {
    setError("");
    const guess = classifyLinkInput(linkInput);
    if (!guess.ok) {
      setError(guess.error);
      return;
    }
    setDraft({
      kind: guess.kind,
      name: guess.name,
      link: linkInput.trim(),
      feishu: guess.kind === "feishu_bitable" || guess.kind === "feishu_doc",
    });
    setName(guess.name);
    setSelectedBots([]);
    setStep("configure");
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

  const title = step === "projects" ? "扫描本机项目" : "添加路径";

  return (
    <Modal
      title={title}
      onClose={onClose}
      footer={
        step === "pick" ? (
          <Button variant="ghost" onClick={onClose}>
            取消
          </Button>
        ) : step === "configure" ? (
          <>
            <Button variant="ghost" onClick={onClose}>
              取消
            </Button>
            <Button disabled={busy || !name.trim()} onClick={() => void confirm()}>
              {busy ? <Loader2 className="size-3.5 animate-spin" /> : null}
              添加
            </Button>
          </>
        ) : undefined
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
            <small className="text-[11.5px] text-muted-foreground">原地登记，不会移动文件</small>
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
                    onClick={() => configureFolder(manualPath)}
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

          <div className="mt-2 flex gap-2">
            <input
              aria-label="飞书链接"
              placeholder="贴链接：飞书文档、多维表格、任意网页都行"
              value={linkInput}
              onChange={(event) => setLinkInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  identifyLink();
                }
              }}
              className="h-[34px] min-w-0 flex-1 rounded-[10px] border border-border bg-background px-3 text-[13px] outline-none placeholder:text-muted-foreground focus:border-ring focus:shadow-[0_0_0_3px_rgba(30,134,252,0.13)]"
            />
            <Button variant="outline" onClick={identifyLink}>
              <Link2 className="size-4" />
              识别
            </Button>
          </div>

          <div className="my-3.5 flex items-center gap-2.5 text-xs text-muted-foreground">
            <span aria-hidden="true" className="h-px flex-1 bg-border" />
            或者
            <span aria-hidden="true" className="h-px flex-1 bg-border" />
          </div>

          <button
            type="button"
            onClick={() => {
              setError("");
              setStep("projects");
            }}
            className="flex w-full flex-col items-center gap-[5px] rounded-xl border-[1.5px] border-dashed border-border bg-muted/40 px-4 py-3.5 text-[13px] text-muted-foreground transition hover:bg-muted/70"
          >
            <span className="flex items-center gap-2 font-medium text-foreground">
              <Code2 aria-hidden="true" className="size-[18px]" strokeWidth={1.7} />
              扫代码目录，把本机项目收进来
            </span>
            <small className="text-center text-[11.5px] text-muted-foreground">
              选一个放代码的目录（也可以是项目本身的文件夹），自动找出带 .git 的项目，你勾选要收哪些
            </small>
          </button>

          {error ? (
            <p role="alert" className="mt-3 text-sm text-destructive">
              {error}
            </p>
          ) : null}
        </div>
      ) : null}

      {step === "projects" ? (
        <ScanProjects
          onClose={onClose}
          onAdded={async (count) => {
            await onAdded();
            toast.success(`已收进 ${count} 个项目，正在读分支和说明…`);
          }}
        />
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
            <span className="shrink-0 whitespace-nowrap rounded-full bg-muted px-2 py-[3px] text-[11.5px] text-muted-foreground">
              {kindLabel(draft.kind)}
            </span>
          </div>

          {draft.kind === "miaoda" ? (
            <div className="mt-3 rounded-xl border border-border bg-muted/40 p-3">
              <p className="m-0 text-xs leading-relaxed text-muted-foreground">
                这是飞书妙搭应用，需要登录飞书才能打开；收下后点开卡片直接看。
              </p>
            </div>
          ) : null}

          {needsCredentials ? (
            <div className="mt-3 rounded-xl border border-border bg-muted/40 p-3">
              <p className="m-0 text-xs leading-relaxed text-muted-foreground">
                {connectedApps.length
                  ? "还没配置飞书应用凭证。直接用已连接飞书的 Bot 的应用就行："
                  : "还没配置飞书应用凭证。到任意 Bot 的设置 → 渠道 里连接飞书，这里就能直接选用它的飞书应用；也可以手动填写 App ID 和 App Secret。"}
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
                      <span className="min-w-0 flex-1 truncate font-medium">{app.botName}</span>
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
            </div>
          ) : null}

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
