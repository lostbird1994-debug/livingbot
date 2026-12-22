import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { RemoteCachedMessage } from "../../../../../packages/workbench/src/contracts";
import {
  createRemoteInvite,
  downloadFromLocal,
  formatClock,
  forgetRemoteGroup,
  getRemoteGroup,
  joinRemoteGroup,
  leaveRemoteGroup,
  listRemoteGroups,
  remoteFilePath,
  renameRemoteMember,
  requestInviteRenewal,
  sendRemoteMessage,
  RemoteUiError,
  type RemoteGroupDetailResponse,
  type RemoteGroupSummary,
  type RemoteMemberInvite,
} from "../../lib/remote-collab";

const DISPLAY_NAME_KEY = "livingbot.remote.displayName";

function errText(cause: unknown, fallback: string): string {
  return cause instanceof Error && cause.message ? cause.message : fallback;
}

function readSavedName(): string {
  try {
    return window.localStorage.getItem(DISPLAY_NAME_KEY) ?? "";
  } catch {
    return "";
  }
}

function saveName(name: string): void {
  try {
    window.localStorage.setItem(DISPLAY_NAME_KEY, name);
  } catch {
    // storage unavailable
  }
}

/** Pull an 8-character invite code out of a pasted invite message. */
function extractCode(raw: string): string {
  const labelled = raw.match(/(?:邀请码|code)[：:\s]*([A-Za-z2-9]{8})\b/i);
  if (labelled) return labelled[1]!.toUpperCase();
  const standalone = raw.match(/(?:^|\s)([A-Za-z2-9]{8})(?:\s|$)/);
  return standalone ? standalone[1]!.toUpperCase() : "";
}

function hasUsableGroup(group: RemoteGroupSummary): boolean {
  const state = group.state ?? "active";
  return state === "active";
}

function fileBlocks(message: RemoteCachedMessage) {
  return message.blocks.filter((block) => block.kind === "file" && Boolean(block.fileId));
}

export function RemoteJoinDialog({
  open,
  onClose,
  onJoined,
}: {
  open: boolean;
  onClose: () => void;
  onJoined: (group: RemoteGroupSummary) => void;
}) {
  const [displayName, setDisplayName] = useState(readSavedName);
  const [inviteText, setInviteText] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expired, setExpired] = useState(false);
  const [renewalState, setRenewalState] = useState<"idle" | "waiting">("idle");
  const retryTimer = useRef<number | null>(null);
  const deadlineRef = useRef(0);
  const pendingJoin = useRef<{ address: string; code: string; displayName: string } | null>(null);
  const retrying = useRef(false);
  const mounted = useRef(true);
  const stopRetry = useCallback(() => {
    if (retryTimer.current !== null) {
      window.clearInterval(retryTimer.current);
      retryTimer.current = null;
    }
    pendingJoin.current = null;
    retrying.current = false;
  }, []);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      stopRetry();
    };
  }, [stopRetry]);
  useEffect(() => {
    stopRetry();
    setExpired(false);
    setRenewalState("idle");
    if (!open) {
      setError(null);
      return;
    }
    setError(null);
    setDisplayName(readSavedName());
  }, [open, stopRetry]);
  if (!open) return null;

  function validateTarget(): { address: string; code: string; displayName: string } | null {
    const name = displayName.trim();
    if (!name) {
      setError("请填写你的显示名");
      return null;
    }
    const raw = inviteText.trim();
    if (!raw) {
      setError("请粘贴邀请消息，或填写群主的地址和邀请码");
      return null;
    }
    const finalCode = code.trim().toUpperCase() || extractCode(raw);
    if (!/^[A-Z2-9]{8}$/.test(finalCode)) {
      setError("没有找到 8 位邀请码，请检查是否粘贴完整");
      return null;
    }
    return { address: raw, code: finalCode, displayName: name };
  }

  function finishJoin(target: { displayName: string }, group: RemoteGroupSummary) {
    saveName(target.displayName);
    stopRetry();
    if (mounted.current) {
      setInviteText("");
      setCode("");
      setExpired(false);
      setRenewalState("idle");
    }
    onJoined(group);
  }

  async function attemptJoin(target: { address: string; code: string; displayName: string }) {
    try {
      const result = await joinRemoteGroup(target);
      if (mounted.current) finishJoin(target, result.group);
    } catch (cause) {
      if (!mounted.current) return;
      if (cause instanceof RemoteUiError && cause.code === "invite-expired") {
        setExpired(true);
        setError(cause.message || "邀请已过期");
        return;
      }
      if (pendingJoin.current) {
        // Still retrying after a renewal request: keep waiting unless the invite is definitely gone.
        if (cause instanceof RemoteUiError && (cause.code === "invite-invalid" || cause.code === "group-missing")) {
          stopRetry();
          setRenewalState("idle");
          setError(errText(cause, "加入失败"));
        }
        return;
      }
      setExpired(false);
      setError(errText(cause, "加入失败"));
    }
  }

  async function submit() {
    if (busy) return;
    const target = validateTarget();
    if (!target) return;
    stopRetry();
    setRenewalState("idle");
    setBusy(true);
    setError(null);
    try {
      await attemptJoin(target);
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  async function applyRenewal() {
    if (renewalState === "waiting") return;
    const target = validateTarget();
    if (!target) return;
    setError(null);
    try {
      await requestInviteRenewal(target);
    } catch (cause) {
      if (mounted.current) setError(errText(cause, "无法通知群主，请稍后再试"));
      return;
    }
    if (!mounted.current) return;
    pendingJoin.current = target;
    deadlineRef.current = Date.now() + 120_000;
    setRenewalState("waiting");
    retryTimer.current = window.setInterval(() => {
      if (Date.now() >= deadlineRef.current) {
        stopRetry();
        if (mounted.current) {
          setRenewalState("idle");
          setError("群主暂未处理，可稍后再试");
        }
        return;
      }
      if (retrying.current || !pendingJoin.current) return;
      retrying.current = true;
      void attemptJoin(pendingJoin.current).finally(() => {
        retrying.current = false;
      });
    }, 5000);
  }

  // The sidebar creates its own stacking context and clips overflow, so mount the
  // dialog on <body> to keep it above the rest of the app.
  return createPortal(
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-overlay/40 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="加入远程群"
        className="flex w-full max-w-md flex-col gap-3 rounded-2xl border border-border bg-background p-5 shadow-xl"
      >
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold text-foreground">加入远程群</h2>
          <button
            type="button"
            aria-label="关闭"
            className="rounded-md px-2 py-1 text-sm text-muted-foreground hover:bg-accent"
            onClick={onClose}
          >
            ✕
          </button>
        </div>
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        {expired ? (
          renewalState === "waiting" ? (
            <p className="text-sm text-muted-foreground">已通知群主，等待续期中…</p>
          ) : (
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void applyRenewal()}
                className="rounded-lg border border-border px-2.5 py-1.5 text-xs text-foreground hover:bg-accent disabled:opacity-50"
              >
                申请续期
              </button>
              <span className="text-xs text-muted-foreground">校验通过后会自动加入</span>
            </div>
          )
        ) : null}
        <label className="flex flex-col gap-1 text-sm text-muted-foreground">
          你的显示名
          <input
            value={displayName}
            onChange={(event) => setDisplayName(event.target.value)}
            maxLength={40}
            placeholder="例如：小明"
            className="rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm text-foreground outline-none focus:border-ring"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm text-muted-foreground">
          邀请消息
          <textarea
            value={inviteText}
            onChange={(event) => setInviteText(event.target.value)}
            rows={4}
            placeholder="把群主发你的邀请消息整段粘贴到这里"
            className="resize-none rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm text-foreground outline-none focus:border-ring"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm text-muted-foreground">
          邀请码（粘贴整段消息时会自动识别，可不填）
          <input
            value={code}
            onChange={(event) => setCode(event.target.value.toUpperCase())}
            maxLength={8}
            placeholder="8 位邀请码"
            className="rounded-lg border border-border bg-background px-2.5 py-1.5 font-mono text-sm tracking-wider text-foreground outline-none focus:border-ring"
          />
        </label>
        <p className="text-xs text-muted-foreground">
          两台电脑都需要安装并登录 Tailscale；群主的 LivingBot 需要保持在线。
        </p>
        <button
          type="button"
          disabled={busy}
          onClick={() => void submit()}
          className="w-full rounded-xl bg-primary px-3 py-2 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
        >
          {busy ? "正在加入…" : "加入群"}
        </button>
      </div>
    </div>,
    document.body,
  );
}

export function RemoteGroupSidebarSection({
  activeId,
  onNavigate,
  mini,
}: {
  activeId?: string;
  onNavigate: (id: string | null) => void;
  mini?: boolean;
}) {
  const [groups, setGroups] = useState<RemoteGroupSummary[]>([]);
  const [joinOpen, setJoinOpen] = useState(false);

  const load = useCallback(async () => {
    try {
      const result = await listRemoteGroups();
      setGroups(result.groups);
    } catch {
      // local service not ready yet
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, 3000);
    return () => window.clearInterval(timer);
  }, [load]);

  if (mini) return null;
  return (
    <div className="mt-2 flex flex-col gap-1 px-1">
      <div className="flex items-center justify-between px-1.5 pb-1 text-xs text-muted-foreground">
        <span>远程群</span>
        <button
          type="button"
          aria-label="加入远程群"
          title="加入远程群"
          className="rounded-md px-1.5 text-sm leading-5 hover:bg-accent"
          onClick={() => setJoinOpen(true)}
        >
          +
        </button>
      </div>
      {groups.length === 0 ? (
        <button
          type="button"
          onClick={() => setJoinOpen(true)}
          className="rounded-lg border border-dashed border-border px-2.5 py-2 text-start text-xs text-muted-foreground hover:bg-accent"
        >
          ＋ 加入群
        </button>
      ) : (
        <ul className="flex flex-col gap-0.5">
          {groups.map((group) => {
            const active = group.id === activeId;
            const state = group.state ?? "active";
            const badge =
              state === "removed"
                ? "已被移出"
                : state === "disbanded"
                  ? "群已解散"
                  : state === "left"
                    ? "已退出"
                    : !hasUsableGroup(group) || group.online === false
                      ? "离线"
                      : undefined;
            return (
              <li key={group.id}>
                <button
                  type="button"
                  onClick={() => onNavigate(group.id)}
                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-start text-sm ${
                    active ? "bg-accent text-foreground" : "text-foreground/90 hover:bg-accent/60"
                  }`}
                >
                  <span className="min-w-0 truncate">{group.groupTitle}</span>
                  {badge ? (
                    <span className="shrink-0 text-[11px] text-muted-foreground">{badge}</span>
                  ) : null}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <RemoteJoinDialog
        open={joinOpen}
        onClose={() => setJoinOpen(false)}
        onJoined={(group) => {
          setJoinOpen(false);
          void load();
          onNavigate(group.id);
        }}
      />
    </div>
  );
}

function ChatBubble({
  message,
  groupId,
  selfMemberId,
  group,
}: {
  message: RemoteCachedMessage;
  groupId: string;
  selfMemberId: string | undefined;
  group: RemoteGroupSummary;
}) {
  const author = message.author;
  const fromSelf =
    author?.kind !== "bot" && selfMemberId !== undefined && author.memberId === selfMemberId;
  if (author?.kind === "system" || message.role === "system") {
    return (
      <div className="my-1 text-center text-xs text-muted-foreground">{message.text}</div>
    );
  }
  const isBot = author?.kind === "bot" || message.role === "assistant";
  const files = fileBlocks(message);
  const textBlocks = message.blocks.filter((block) => block.kind === "text");
  const body = textBlocks.length > 0 ? textBlocks.map((block) => block.text ?? "").join("\n") : message.text;
  const authorName =
    author?.name ??
    (isBot ? group.bots?.find((bot) => bot.id === message.author?.botId)?.name ?? "Bot" : "成员");
  return (
    <div className={`flex flex-col gap-1 ${fromSelf ? "items-end" : "items-start"}`}>
      <div className="flex items-center gap-1.5 px-1 text-xs text-muted-foreground">
        <span>{fromSelf ? "我" : authorName}</span>
        {isBot ? (
          <span className="rounded bg-accent px-1 text-[10px] text-muted-foreground">Bot</span>
        ) : null}
        <span>{formatClock(message.createdAt)}</span>
        {message.pending ? (
          <span role="status" className="text-[11px] text-amber-600">
            待发送
          </span>
        ) : null}
      </div>
      <div
        className={`max-w-[min(84%,40rem)] whitespace-pre-wrap break-words rounded-2xl px-3.5 py-2 text-[15px] leading-relaxed ${
          isBot
            ? "bg-card text-foreground ring-1 ring-border"
            : fromSelf
              ? "bg-primary text-primary-foreground"
              : "bg-accent text-accent-foreground"
        }`}
      >
        {body}
        {message.notice ? (
          <div className="mt-1.5 text-xs opacity-70">{message.notice}</div>
        ) : null}
        {files.map((block) => (
          <div
            key={block.id}
            className="mt-2 flex items-center justify-between gap-3 rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground"
          >
            <span className="flex min-w-0 flex-col">
              <span className="truncate font-medium">{block.name ?? "文件"}</span>
              {block.size !== undefined ? (
                <span className="text-xs text-muted-foreground">
                  {block.size < 1024
                    ? `${block.size} B`
                    : block.size < 1024 * 1024
                      ? `${(block.size / 1024).toFixed(1)} KB`
                      : `${(block.size / 1024 / 1024).toFixed(1)} MB`}
                </span>
              ) : null}
            </span>
            <button
              type="button"
              className="shrink-0 rounded-lg border border-border px-2.5 py-1 text-xs hover:bg-accent"
              onClick={() =>
                void downloadFromLocal(remoteFilePath(groupId, block.fileId!), block.name ?? "文件").catch(
                  (cause) => window.alert(errText(cause, "下载失败")),
                )
              }
            >
              下载
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

export function RemoteGroupPage({
  remoteGroupId,
  onNavigate,
}: {
  remoteGroupId: string;
  onNavigate: (path: string) => void;
}) {
  const [detail, setDetail] = useState<RemoteGroupDetailResponse | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [renameDraft, setRenameDraft] = useState("");
  const [invite, setInvite] = useState<RemoteMemberInvite | undefined>(undefined);
  const [inviteDays, setInviteDays] = useState(0);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const listRef = useRef<HTMLDivElement | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    try {
      const next = await getRemoteGroup(remoteGroupId);
      if (!mounted.current) return;
      setDetail(next);
      setLoadError(null);
      setRenameDraft((current) => current || next.group.displayName);
    } catch (cause) {
      if (!mounted.current) return;
      setLoadError(errText(cause, "读取远程群失败"));
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, [remoteGroupId]);

  useEffect(() => {
    setLoading(true);
    setDetail(undefined);
    setInvite(undefined);
    setSettingsOpen(false);
    setDraft("");
    void load();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, 500);
    return () => window.clearInterval(timer);
  }, [load]);

  const messages = detail?.messages ?? [];
  const lastMessageKey = messages.at(-1)?.id;
  useEffect(() => {
    const node = listRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [lastMessageKey]);

  const group = detail?.group;
  const mentionMatch = useMemo(() => {
    const match = draft.match(/(?:^|\s)@([^\s@]*)$/);
    if (!match) return null;
    return { query: match[1] ?? "", start: draft.length - match[0].length + match[0].indexOf("@") };
  }, [draft]);
  const mentionOptions = useMemo(() => {
    if (!mentionMatch || !group?.bots) return [];
    const needle = mentionMatch.query.toLowerCase();
    return group.bots.filter((bot) => bot.name.toLowerCase().includes(needle));
  }, [mentionMatch, group?.bots]);

  async function send() {
    const text = draft.trim();
    if (!text || sending || !group) return;
    setSending(true);
    setSendError(null);
    try {
      await sendRemoteMessage(group.id, text);
      if (mounted.current) setDraft("");
      await load();
    } catch (cause) {
      if (mounted.current) setSendError(errText(cause, "发送失败"));
    } finally {
      if (mounted.current) setSending(false);
    }
  }

  function insertMention(name: string) {
    if (!mentionMatch) return;
    const before = draft.slice(0, mentionMatch.start);
    setDraft(`${before}@${name} `);
  }

  async function runAction(action: () => Promise<void>, fallback: string) {
    if (busy) return;
    setBusy(true);
    setActionError(null);
    try {
      await action();
    } catch (cause) {
      if (mounted.current) setActionError(errText(cause, fallback));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  const state = group?.state ?? "active";
  const usable = state === "active";
  const offline = usable && group?.online === false;
  const stateText =
    state === "removed"
      ? "你已被移出该群，无法继续查看或发送消息。"
      : state === "disbanded"
        ? "群主已解散这个群。"
        : state === "left"
          ? "你已退出这个群。"
          : null;

  return (
    <div className="flex h-full min-h-0 w-full bg-background text-foreground">
      <aside className="hidden w-60 shrink-0 flex-col border-e border-sidebar-border bg-sidebar md:flex">
        <div className="p-2.5">
          <button
            type="button"
            onClick={() => onNavigate("/app")}
            className="w-full rounded-lg px-2.5 py-1.5 text-start text-sm text-muted-foreground hover:bg-accent"
          >
            ← 返回我的 LivingBot
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-2.5 pb-2.5">
          <RemoteGroupSidebarSection activeId={remoteGroupId} onNavigate={(id) => id && onNavigate(`/app/r/${id}`)} />
        </div>
      </aside>
      <main className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              aria-label="返回"
              className="rounded-md px-2 py-1 text-sm text-muted-foreground hover:bg-accent md:hidden"
              onClick={() => onNavigate("/app")}
            >
              ←
            </button>
            <div className="min-w-0">
              <h1 className="truncate text-base font-semibold">{group?.groupTitle ?? "远程群"}</h1>
              {group ? (
                <p className="truncate text-xs text-muted-foreground">
                  {group.online === false ? "群主离线" : "群主在线"} ·{" "}
                  {(group.members ?? []).filter((member) => member.status === "active").length} 位成员 ·{" "}
                  {group.bots?.length ?? 0} 个 Bot
                </p>
              ) : null}
            </div>
          </div>
          {group ? (
            <button
              type="button"
              className="shrink-0 rounded-lg border border-border px-2.5 py-1.5 text-xs hover:bg-accent"
              aria-expanded={settingsOpen}
              onClick={() => setSettingsOpen((open) => !open)}
            >
              群设置
            </button>
          ) : null}
        </header>

        {offline ? (
          <div className="border-b border-amber-500/30 bg-amber-500/10 px-4 py-2 text-sm text-amber-700 dark:text-amber-400">
            {group?.lastError ?? "群主当前离线，你的消息会在对方上线后补发"}
          </div>
        ) : null}
        {stateText ? (
          <div className="border-b border-destructive/30 bg-destructive/10 px-4 py-2 text-sm text-destructive">
            {stateText}
          </div>
        ) : null}
        {loadError ? (
          <div className="px-4 py-3 text-sm text-destructive">{loadError}</div>
        ) : null}

        {settingsOpen && group ? (
          <div className="flex flex-col gap-4 border-b border-border bg-card/50 px-4 py-4 text-sm">
            {actionError ? <p className="text-destructive">{actionError}</p> : null}
            <section className="flex flex-col gap-1">
              <span className="font-medium">成员</span>
              <ul className="flex flex-col gap-1">
                {(group.members ?? [])
                  .filter((member) => member.status === "active")
                  .map((member) => (
                    <li key={member.id} className="flex items-center gap-2 text-xs text-muted-foreground">
                      <span
                        className={`inline-block size-2 rounded-full ${member.online ? "bg-emerald-500" : "bg-muted-foreground/40"}`}
                      />
                      <span className="text-foreground">{member.displayName}</span>
                      <span>{member.role === "owner" ? "群主" : "成员"}</span>
                      {member.id === group.memberId ? <span>（我）</span> : null}
                    </li>
                  ))}
              </ul>
            </section>
            <section className="flex flex-col gap-1">
              <span className="font-medium">我的显示名</span>
              <div className="flex gap-2">
                <input
                  value={renameDraft}
                  onChange={(event) => setRenameDraft(event.target.value)}
                  maxLength={40}
                  className="min-w-0 flex-1 rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm outline-none focus:border-ring"
                />
                <button
                  type="button"
                  disabled={busy || !renameDraft.trim() || renameDraft.trim() === group.displayName}
                  className="rounded-lg border border-border px-2.5 py-1 text-xs hover:bg-accent disabled:opacity-50"
                  onClick={() =>
                    void runAction(async () => {
                      await renameRemoteMember(group.id, renameDraft.trim());
                      await load();
                    }, "改名失败")
                  }
                >
                  改名
                </button>
              </div>
            </section>
            <section className="flex flex-col gap-1">
              <span className="font-medium">邀请同事入群</span>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="邀请有效期"
                  value={inviteDays}
                  onChange={(event) => setInviteDays(Number(event.target.value))}
                  className="rounded-lg border border-border bg-background px-2 py-1 text-xs outline-none focus:border-ring"
                >
                  <option value={0}>永久有效</option>
                  <option value={1}>1 天</option>
                  <option value={7}>7 天</option>
                  <option value={30}>30 天</option>
                </select>
                <button
                  type="button"
                  disabled={busy || !usable}
                  className="self-start rounded-lg border border-border px-2.5 py-1.5 text-xs hover:bg-accent disabled:opacity-50"
                  onClick={() =>
                    void runAction(async () => {
                      const result = await createRemoteInvite(group.id, inviteDays);
                      if (mounted.current) setInvite(result.invite);
                    }, "生成邀请失败")
                  }
                >
                  生成邀请
                </button>
              </div>
              {invite ? (
                <div className="rounded-xl border border-border bg-background p-3">
                  <pre className="whitespace-pre-wrap break-all font-sans text-xs">{invite.text}</pre>
                  <button
                    type="button"
                    className="mt-2 rounded-lg border border-border px-2.5 py-1 text-xs hover:bg-accent"
                    onClick={() =>
                      void navigator.clipboard.writeText(invite.text).then(
                        () => setActionError(null),
                        () => setActionError("复制失败，请手动复制"),
                      )
                    }
                  >
                    复制
                  </button>
                </div>
              ) : null}
            </section>
            <section className="flex flex-wrap gap-2">
              {state !== "left" ? (
                <button
                  type="button"
                  disabled={busy || !usable}
                  className="rounded-lg border border-border px-2.5 py-1.5 text-xs hover:bg-accent disabled:opacity-50"
                  onClick={() =>
                    void runAction(async () => {
                      await leaveRemoteGroup(group.id);
                      await load();
                    }, "退出失败")
                  }
                >
                  退出群
                </button>
              ) : null}
              <button
                type="button"
                disabled={busy}
                className="rounded-lg border border-destructive/40 px-2.5 py-1.5 text-xs text-destructive hover:bg-destructive/10 disabled:opacity-50"
                onClick={() =>
                  void runAction(async () => {
                    await forgetRemoteGroup(group.id);
                    onNavigate("/app");
                  }, "删除失败")
                }
              >
                从列表移除
              </button>
            </section>
          </div>
        ) : null}

        <div ref={listRef} className="rk-scroll flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-4 sm:px-6">
          {loading ? (
            <p className="text-sm text-muted-foreground">正在读取消息…</p>
          ) : messages.length === 0 ? (
            <p className="text-sm text-muted-foreground">还没有消息，发一句试试。</p>
          ) : (
            messages.map((message) => (
              <ChatBubble
                key={message.pending ? message.id : message.hostMessageId || message.id}
                message={message}
                groupId={group?.id ?? remoteGroupId}
                selfMemberId={group?.memberId}
                group={group!}
              />
            ))
          )}
        </div>

        <div className="relative border-t border-border px-4 py-3 sm:px-6">
          {sendError ? <p className="mb-2 text-sm text-destructive">{sendError}</p> : null}
          {mentionOptions.length > 0 ? (
            <ul className="absolute bottom-full start-4 mb-1 w-56 overflow-hidden rounded-xl border border-border bg-background shadow-lg">
              {mentionOptions.map((bot) => (
                <li key={bot.id}>
                  <button
                    type="button"
                    className="w-full px-3 py-1.5 text-start text-sm hover:bg-accent"
                    onClick={() => insertMention(bot.name)}
                  >
                    @{bot.name}
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          <div className="flex items-end gap-2">
            <textarea
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                  if (mentionOptions.length > 0) return;
                  event.preventDefault();
                  void send();
                }
              }}
              disabled={!usable || sending}
              rows={2}
              placeholder={usable ? "输入消息，按 @ 可以叫群里的 Bot" : "当前无法发送消息"}
              aria-label="输入消息"
              className="max-h-40 min-h-[42px] flex-1 resize-none rounded-xl border border-border bg-background px-3 py-2 text-sm outline-none focus:border-ring disabled:opacity-60"
            />
            <button
              type="button"
              disabled={!usable || sending || !draft.trim()}
              onClick={() => void send()}
              className="rounded-xl bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
            >
              {sending ? "发送中…" : "发送"}
            </button>
          </div>
        </div>
      </main>
    </div>
  );
}
