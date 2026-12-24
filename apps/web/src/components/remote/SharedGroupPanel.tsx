import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { authClient } from "../../lib/auth";
import { useLocalSession } from "../../lib/local-workbench";
import {
  clearSharedMessages,
  createSharedGroup,
  createSharedInvite,
  disbandSharedGroup,
  dismissRenewalRequest,
  formatClock,
  getSharedGroup,
  listSharedGroups,
  openTailscaleApp,
  removeSharedMember,
  renewSharedInvite,
  revokeSharedInvite,
  updateSharedGroup,
  type CreatedInvite,
  type RemoteStatus,
  type SharedGroupDetail,
  type SharedGroupListItem,
} from "../../lib/remote-collab";
import { notifyThreadHiddenChanged, writeThreadHiddenThrough } from "../../lib/thread-view-hide";

function errorText(cause: unknown, fallback: string): string {
  return cause instanceof Error && cause.message ? cause.message : fallback;
}

const inputClass =
  "w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm text-foreground outline-none focus:border-ring";
const smallButtonClass =
  "rounded-lg border border-border px-2.5 py-1 text-xs text-foreground hover:bg-accent disabled:opacity-50";
const primaryButtonClass =
  "w-full rounded-xl bg-primary px-3 py-2 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50";

const DAY_MS = 24 * 60 * 60_000;
const HOUR_MS = 60 * 60_000;

function formatUntil(value: number): string {
  const date = new Date(value);
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${date.getMonth() + 1}月${date.getDate()}日 ${hh}:${mm}`;
}

function remainingLabel(expiresAt: number, now: number): string {
  const left = expiresAt - now;
  if (left < HOUR_MS) return "即将过期";
  if (left >= DAY_MS) return `还剩 ${Math.floor(left / DAY_MS)} 天`;
  return `还剩 ${Math.floor(left / HOUR_MS)} 小时`;
}

function inviteSummary(invite: { expiresAt: number }, now: number): string {
  if (invite.expiresAt === 0) return "永久有效";
  return `${formatUntil(invite.expiresAt)} 前有效 · ${remainingLabel(invite.expiresAt, now)}`;
}

function RenewChoices({
  busy,
  onPick,
}: {
  busy: boolean;
  onPick: (days: 0 | 1 | 7 | 30) => void;
}) {
  return (
    <span className="flex flex-wrap items-center gap-1">
      {([1, 7, 30] as const).map((days) => (
        <button
          key={days}
          type="button"
          className={smallButtonClass}
          disabled={busy}
          onClick={() => onPick(days)}
        >
          {days} 天
        </button>
      ))}
      <button type="button" className={smallButtonClass} disabled={busy} onClick={() => onPick(0)}>
        永久
      </button>
    </span>
  );
}

function RemotePortCard({
  status,
  busy,
  onOpenTailscale,
}: {
  status: RemoteStatus | undefined;
  busy: boolean;
  onOpenTailscale: () => void;
}) {
  const enabled = status?.enabled ? status : undefined;
  const state = status?.tailscaleState ?? (enabled ? "ready" : "checking");
  const label = enabled
    ? "已就绪"
    : state === "not-installed"
      ? "未安装"
      : state === "not-connected"
        ? "未连接"
        : state === "checking"
          ? "检测中"
          : "未就绪";
  const statusError =
    status?.error ?? (status && !status.enabled ? "远程端口尚未就绪，请确认已连接 Tailscale" : undefined);
  return (
    <section className="rounded-xl border border-border bg-card/60 p-3 text-sm">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium text-foreground">远程端口</span>
        <span
          className={
            enabled
              ? "text-emerald-600"
              : state === "checking"
                ? "text-muted-foreground"
                : "text-destructive"
          }
        >
          {label}
        </span>
      </div>
      {enabled ? (
        <p className="mt-1 text-muted-foreground">
          成员填写地址：<span className="select-all text-foreground">{enabled.origin}</span>
        </p>
      ) : state === "not-installed" ? (
        <div className="mt-1 flex flex-col gap-2">
          <p className="text-muted-foreground">还没安装 Tailscale</p>
          <a
            href="https://tailscale.com/download/mac"
            target="_blank"
            rel="noreferrer"
            className={smallButtonClass + " self-start py-1.5"}
          >
            下载 Tailscale
          </a>
          <p className="text-xs text-muted-foreground">
            安装并登录与同事相同的账号后，这里会自动就绪。
          </p>
        </div>
      ) : state === "not-connected" ? (
        <div className="mt-1 flex flex-col gap-2">
          <p className="text-muted-foreground">Tailscale 已安装，但还没连接</p>
          <button
            type="button"
            className={smallButtonClass + " self-start py-1.5"}
            disabled={busy}
            onClick={onOpenTailscale}
          >
            打开 Tailscale
          </button>
          <p className="text-xs text-muted-foreground">
            打开并登录与群主相同的账号，连上后会自动就绪。
          </p>
        </div>
      ) : state === "checking" ? (
        <p className="mt-1 text-muted-foreground">正在检测 Tailscale…</p>
      ) : (
        <p className="mt-1 text-destructive">{statusError ?? "远程端口尚未就绪"}</p>
      )}
    </section>
  );
}

export function SharedGroupPanel({
  conversationId,
  groupName,
  memberBotIds,
}: {
  conversationId: string;
  groupName: string;
  memberBotIds: string[];
}) {
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<RemoteStatus | undefined>(undefined);
  const [shared, setShared] = useState<SharedGroupListItem | undefined>(undefined);
  const [detail, setDetail] = useState<SharedGroupDetail | undefined>(undefined);
  const [folders, setFolders] = useState<string[]>([]);
  const [folderDraft, setFolderDraft] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const [inviteDays, setInviteDays] = useState(0);
  const [createdInvite, setCreatedInvite] = useState<CreatedInvite | undefined>(undefined);
  const [copied, setCopied] = useState(false);
  const [renewKey, setRenewKey] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<"disband" | null>(null);
  const [clearOpen, setClearOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [clearError, setClearError] = useState<string | null>(null);
  const [clearNotice, setClearNotice] = useState<string | null>(null);
  const session = useLocalSession(() => authClient.useSession());
  const userId = session.data?.user.id;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const load = useCallback(
    async (showSpinner: boolean) => {
      if (showSpinner) setLoading(true);
      try {
        const list = await listSharedGroups();
        if (!mounted.current) return;
        setStatus(list.status);
        const found = list.groups.find(
          (group) => group.conversationId === conversationId && !group.disbandedAt,
        );
        setShared(found);
        if (found) {
          const result = await getSharedGroup(found.id);
          if (!mounted.current) return;
          setDetail(result);
          setStatus(result.status);
          setFolders(result.group.readFolders);
        } else {
          setDetail(undefined);
        }
        setNow(Date.now());
        setError(null);
      } catch (cause) {
        if (mounted.current) setError(errorText(cause, "读取共享状态失败"));
      } finally {
        if (mounted.current) setLoading(false);
      }
    },
    [conversationId],
  );

  useEffect(() => {
    void load(true);
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void load(false);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [load]);

  async function run(action: () => Promise<void>, fallback: string) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (cause) {
      if (mounted.current) setError(errorText(cause, fallback));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  function enableSharing() {
    void run(async () => {
      await createSharedGroup({
        title: groupName,
        botIds: memberBotIds,
        readFolders: [],
        conversationId,
      });
      await load(false);
    }, "开启共享失败");
  }

  function addFolder() {
    const next = folderDraft.trim();
    if (!next) return;
    if (folders.includes(next)) {
      setFolderDraft("");
      return;
    }
    setFolders([...folders, next]);
    setFolderDraft("");
  }

  function saveSettings() {
    if (!shared) return;
    void run(async () => {
      await updateSharedGroup(shared.id, {
        title: groupName,
        botIds: memberBotIds,
        readFolders: folders,
      });
      await load(false);
    }, "保存失败");
  }

  function openTailscale() {
    void run(async () => {
      const result = await openTailscaleApp();
      if (!result.ok) setError(result.error ?? "没有找到 Tailscale，请先安装");
    }, "打开 Tailscale 失败");
  }

  function renewInvite(inviteId: string, days: 0 | 1 | 7 | 30) {
    if (!shared) return;
    setRenewKey(null);
    void run(async () => {
      await renewSharedInvite(shared.id, inviteId, days);
      await load(false);
    }, "续期失败");
  }

  async function copyInvite() {
    if (!createdInvite) return;
    try {
      await navigator.clipboard.writeText(createdInvite.text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setError("复制失败，请手动选中复制");
    }
  }

  function openClearDialog() {
    setClearError(null);
    setClearNotice(null);
    setClearOpen(true);
  }

  function closeClearDialog() {
    if (deleting) return;
    setClearOpen(false);
    setClearError(null);
  }

  /** Fold the group chat away on this computer only; data, Bots and members are untouched. */
  function hideGroupChat() {
    const throughSeq = detail?.group.messageSeq ?? 0;
    writeThreadHiddenThrough(userId, conversationId, throughSeq);
    notifyThreadHiddenChanged(conversationId);
    setClearOpen(false);
    setClearError(null);
    setClearNotice("已在这台电脑上隐藏；在聊天页顶部点「显示已隐藏的消息」可以找回。");
  }

  async function removeGroupChat() {
    if (!shared || deleting) return;
    setDeleting(true);
    setClearError(null);
    try {
      const result = await clearSharedMessages(shared.id);
      if (!mounted.current) return;
      setClearOpen(false);
      setClearNotice(`已永久删除 ${result.removed} 条聊天记录，并重置了群内 Bot 的上下文。`);
      await load(false);
    } catch (cause) {
      if (mounted.current) setClearError(errorText(cause, "清空聊天记录失败"));
    } finally {
      if (mounted.current) setDeleting(false);
    }
  }

  if (loading) {
    return <p className="mt-4 text-sm text-muted-foreground">正在读取共享状态…</p>;
  }

  if (!shared) {
    return (
      <div className="mt-4 flex flex-col gap-3">
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        <RemotePortCard status={status} busy={busy} onOpenTailscale={openTailscale} />
        <p className="text-sm text-muted-foreground">
          开启后，同事可以安装自己的 LivingBot，通过 Tailscale 加入这个群，和群里的 Bot
          聊天。Bot 只能读取你指定的资料文件夹，不能改动你的任何文件。
        </p>
        <button
          type="button"
          className={primaryButtonClass}
          disabled={busy}
          onClick={enableSharing}
        >
          {busy ? "正在开启…" : "共享给同事"}
        </button>
      </div>
    );
  }

  const info = detail?.info;
  const members = (info?.members ?? []).filter((member) => member.status === "active");
  const invites = detail?.invites ?? [];
  const activeInvites = invites.filter((invite) => invite.active);
  const renewalRequests = detail?.renewalRequests ?? [];
  const audit = detail?.audit ?? [];

  return (
    <div className="mt-4 flex flex-col gap-4 pb-4">
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}

      <RemotePortCard status={status} busy={busy} onOpenTailscale={openTailscale} />

      <section className="flex flex-col gap-2 text-sm">
        <label className="text-muted-foreground" htmlFor="shared-folders">
          只读资料文件夹
        </label>
        <p className="text-xs text-muted-foreground">
          填写本机文件夹的绝对路径。Bot 只能读这些文件夹里的内容，不能写入或删除。
        </p>
        {folders.length > 0 ? (
          <ul className="flex flex-col gap-1">
            {folders.map((folder) => (
              <li
                key={folder}
                className="flex items-center justify-between gap-2 rounded-lg bg-accent/50 px-2 py-1"
              >
                <span className="min-w-0 flex-1 truncate text-xs" title={folder}>
                  {folder}
                </span>
                <button
                  type="button"
                  className={smallButtonClass}
                  onClick={() => setFolders(folders.filter((entry) => entry !== folder))}
                >
                  移除
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-muted-foreground">尚未添加资料文件夹（Bot 只能回答问题，不能读文件）。</p>
        )}
        <div className="flex gap-2">
          <input
            id="shared-folders"
            value={folderDraft}
            onChange={(event) => setFolderDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                addFolder();
              }
            }}
            placeholder="/Users/你的用户名/Documents/资料"
            className={inputClass}
          />
          <button type="button" className={smallButtonClass} onClick={addFolder}>
            添加
          </button>
        </div>
      </section>

      <button
        type="button"
        className={smallButtonClass + " self-start py-1.5"}
        disabled={busy}
        onClick={saveSettings}
      >
        {busy ? "保存中…" : "保存共享设置"}
      </button>

      <hr className="border-border" />

      <section className="flex flex-col gap-2 text-sm">
        <span className="font-medium text-foreground">邀请同事</span>
        <div className="flex items-center gap-2">
          <select
            aria-label="邀请有效期"
            value={inviteDays}
            onChange={(event) => setInviteDays(Number(event.target.value))}
            className={inputClass + " w-auto"}
          >
            <option value={0}>永久有效</option>
            <option value={1}>1 天</option>
            <option value={7}>7 天</option>
            <option value={30}>30 天</option>
          </select>
          <button
            type="button"
            className={smallButtonClass + " shrink-0 py-1.5"}
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const invite = await createSharedInvite(shared.id, { expiresInDays: inviteDays });
                if (mounted.current) {
                  setCreatedInvite(invite);
                  setCopied(false);
                }
                await load(false);
              }, "生成邀请码失败")
            }
          >
            生成邀请
          </button>
        </div>
        {createdInvite ? (
          <div className="rounded-xl border border-border bg-card/60 p-3">
            <pre className="whitespace-pre-wrap break-all font-sans text-xs text-foreground">
              {createdInvite.text}
            </pre>
            <button type="button" className={smallButtonClass + " mt-2"} onClick={() => void copyInvite()}>
              {copied ? "已复制" : "复制邀请文案"}
            </button>
          </div>
        ) : null}

        {renewalRequests.length > 0 ? (
          <div className="flex flex-col gap-1.5 rounded-xl border border-border bg-card/60 p-2.5">
            <span className="text-xs font-medium text-foreground">有人想加入</span>
            <ul className="flex flex-col gap-1">
              {renewalRequests.slice(0, 5).map((request) => {
                const key = `request:${request.id}`;
                return (
                  <li
                    key={request.id}
                    className="flex flex-col gap-1 rounded-lg bg-accent/40 px-2 py-1.5 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="min-w-0 truncate text-muted-foreground">
                        {request.displayName} 申请续期（{formatUntil(request.inviteExpiresAt)} 已过期）
                      </span>
                      <span className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          className={smallButtonClass}
                          disabled={busy}
                          onClick={() => setRenewKey(renewKey === key ? null : key)}
                        >
                          续期
                        </button>
                        <button
                          type="button"
                          className={smallButtonClass}
                          disabled={busy}
                          onClick={() =>
                            void run(async () => {
                              await dismissRenewalRequest(shared.id, request.id);
                              await load(false);
                            }, "忽略失败")
                          }
                        >
                          忽略
                        </button>
                      </span>
                    </div>
                    {renewKey === key ? (
                      <RenewChoices busy={busy} onPick={(days) => renewInvite(request.inviteId, days)} />
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </div>
        ) : null}

        <span className="text-xs text-muted-foreground">当前有效邀请</span>
        {activeInvites.length === 0 ? (
          <p className="text-xs text-muted-foreground">还没有有效的邀请</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {activeInvites.slice(0, 8).map((invite) => {
              const key = `invite:${invite.id}`;
              return (
                <li
                  key={invite.id}
                  className="flex flex-col gap-1 rounded-lg bg-accent/40 px-2 py-1.5 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="min-w-0 truncate text-muted-foreground">
                      {inviteSummary(invite, now)}
                    </span>
                    <span className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        className={smallButtonClass}
                        disabled={busy}
                        onClick={() => setRenewKey(renewKey === key ? null : key)}
                      >
                        续期
                      </button>
                      <button
                        type="button"
                        className={smallButtonClass}
                        disabled={busy}
                        onClick={() =>
                          void run(async () => {
                            await revokeSharedInvite(shared.id, invite.id);
                            await load(false);
                          }, "撤销失败")
                        }
                      >
                        撤销
                      </button>
                    </span>
                  </div>
                  {renewKey === key ? (
                    <RenewChoices busy={busy} onPick={(days) => renewInvite(invite.id, days)} />
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <hr className="border-border" />

      <section className="flex flex-col gap-2 text-sm">
        <span className="font-medium text-foreground">群成员（{members.length}）</span>
        <ul className="flex flex-col gap-1">
          {members.map((member) => (
            <li
              key={member.id}
              className="flex items-center justify-between gap-2 rounded-lg bg-accent/40 px-2 py-1.5"
            >
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="flex items-center gap-1.5 truncate text-foreground">
                  <span
                    aria-label={member.online ? "在线" : "离线"}
                    className={`inline-block size-2 rounded-full ${member.online ? "bg-emerald-500" : "bg-muted-foreground/40"}`}
                  />
                  {member.displayName}
                  <span className="text-xs text-muted-foreground">
                    {member.role === "owner" ? "群主" : "成员"}
                  </span>
                </span>
                <span className="truncate text-xs text-muted-foreground">
                  {member.role === "owner"
                    ? "这台电脑"
                    : [
                        member.invitedByName ? `由 ${member.invitedByName} 邀请` : "",
                        member.online
                          ? "在线"
                          : member.lastSeenAt
                            ? `最后活跃 ${formatClock(member.lastSeenAt)}`
                            : "尚未活跃",
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                </span>
              </span>
              {member.role !== "owner" ? (
                <button
                  type="button"
                  className={smallButtonClass}
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await removeSharedMember(shared.id, member.id);
                      await load(false);
                    }, "移除成员失败")
                  }
                >
                  移除
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      </section>

      <hr className="border-border" />

      <section className="flex flex-col gap-2 text-sm">
        <span className="font-medium text-foreground">聊天记录</span>
        <p className="text-xs text-muted-foreground">
          只在这台电脑上隐藏，或从主机永久删除并重置群内 Bot 的上下文。
        </p>
        {clearNotice ? <p className="text-xs text-muted-foreground">{clearNotice}</p> : null}
        <button
          type="button"
          className={smallButtonClass + " self-start py-1.5"}
          onClick={openClearDialog}
        >
          清空聊天记录…
        </button>
      </section>

      <hr className="border-border" />

      <section className="flex flex-col gap-2 text-sm">
        <span className="font-medium text-foreground">最近活动</span>
        {audit.length === 0 ? (
          <p className="text-xs text-muted-foreground">暂无记录。</p>
        ) : (
          <ul className="flex max-h-48 flex-col gap-1 overflow-y-auto">
            {audit.slice(0, 30).map((entry) => (
              <li key={entry.id} className="rounded-lg bg-accent/30 px-2 py-1 text-xs">
                <span className="text-muted-foreground">{formatClock(entry.at)}</span>{" "}
                <span className="text-foreground">{entry.action}</span>{" "}
                <span className="text-muted-foreground">{entry.detail}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <hr className="border-border" />

      {confirming === "disband" ? (
        <div className="flex flex-col gap-2">
          <p className="text-sm text-destructive">
            解散后，同事将无法再访问这个群，所有邀请码立即失效。群里的聊天记录会留在你的本机。
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              className={smallButtonClass}
              disabled={busy}
              onClick={() => {
                setConfirming(null);
                void run(async () => {
                  await disbandSharedGroup(shared.id);
                  await load(false);
                }, "解散失败");
              }}
            >
              确认解散共享群
            </button>
            <button type="button" className={smallButtonClass} onClick={() => setConfirming(null)}>
              取消
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          className="self-start rounded-lg border border-destructive/40 px-2.5 py-1.5 text-xs text-destructive hover:bg-destructive/10"
          onClick={() => setConfirming("disband")}
        >
          解散共享群
        </button>
      )}

      {clearOpen
        ? createPortal(
            <div className="fixed inset-0 z-[100] flex items-center justify-center bg-overlay/40 p-4">
              <div
                role="dialog"
                aria-modal="true"
                aria-label="清空这个群的聊天记录？"
                className="flex w-full max-w-md flex-col gap-3 rounded-2xl border border-border bg-background p-5 shadow-xl"
              >
                <h2 className="text-base font-semibold text-foreground">清空这个群的聊天记录？</h2>
                <p className="text-sm leading-relaxed text-muted-foreground">
                  <span className="font-medium text-foreground">仅在界面隐藏：</span>
                  只收起你这里看到的记录，新消息照常显示；群成员、Bot、以后新进群的人都不受影响。之后可以点「显示已隐藏的消息」找回。
                </p>
                <p className="text-sm leading-relaxed text-muted-foreground">
                  <span className="font-medium text-foreground">永久删除：</span>
                  从主机删除这个群当前的全部聊天记录（不可恢复），并清空群内所有 Bot 的上下文；群成员自己电脑上已收到的记录仍保留，新加入的成员看不到这些记录。有 Bot 正在回复时需要等它说完。
                </p>
                {clearError ? (
                  <p role="alert" className="text-sm text-destructive">
                    {clearError}
                  </p>
                ) : null}
                <div className="flex flex-wrap justify-end gap-2">
                  <button
                    type="button"
                    className={smallButtonClass + " py-1.5"}
                    disabled={deleting}
                    onClick={closeClearDialog}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    className={smallButtonClass + " py-1.5"}
                    disabled={deleting}
                    onClick={hideGroupChat}
                  >
                    仅在界面隐藏
                  </button>
                  <button
                    type="button"
                    className="rounded-lg bg-destructive px-2.5 py-1.5 text-xs font-medium text-white hover:opacity-90 disabled:opacity-50"
                    disabled={deleting}
                    onClick={() => void removeGroupChat()}
                  >
                    {deleting ? "正在删除…" : "永久删除"}
                  </button>
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
