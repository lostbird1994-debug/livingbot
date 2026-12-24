/**
 * Frontend service layer and shared types for the remote-collaboration feature.
 * Every call goes to this device's own local workbench service; talking to another
 * person's LivingBot is the backend's job (remote-groups / remote-client).
 */
import type {
  RemoteCachedMessage,
  RemoteGroupRecord,
  RemoteOutboxRecord,
  SharedGroup,
  SharedGroupAudit,
  SharedGroupFile,
  SharedGroupInvite,
  SharedGroupRenewalRequest,
} from "../../../../packages/workbench/src/contracts";
import { localConnection } from "./local-workbench";

export type TailscaleState = "checking" | "not-installed" | "not-connected" | "ready";

export type RemoteStatus = {
  enabled: boolean;
  address?: string;
  port: number;
  origin?: string;
  error?: string;
  tailscaleState?: TailscaleState;
  hostname?: string;
  deviceId: string;
  devicePubKey: string;
};

export type RemoteMemberView = {
  id: string;
  displayName: string;
  role: "owner" | "member";
  status: "active" | "removed";
  online: boolean;
  invitedBy?: string;
  invitedByName?: string;
  lastSeenAt?: number;
};

export type RemoteBotView = {
  id: string;
  name: string;
  avatarSet?: string;
  color?: string;
};

export type RemoteGroupInfo = {
  id: string;
  title: string;
  createdAt: number;
  members: RemoteMemberView[];
  bots: RemoteBotView[];
};

export type SharedGroupListItem = SharedGroup & {
  members: RemoteMemberView[];
  bots: RemoteBotView[];
};

export type SharedInviteView = Omit<SharedGroupInvite, "codeHash"> & { active: boolean };
export type SharedRenewalRequestView = SharedGroupRenewalRequest & { inviteExpiresAt: number };
export type SharedFileView = Omit<SharedGroupFile, "path">;

export type SharedGroupDetail = {
  group: SharedGroup;
  info: RemoteGroupInfo;
  invites: SharedInviteView[];
  renewalRequests?: SharedRenewalRequestView[];
  audit: SharedGroupAudit[];
  files: SharedFileView[];
  status?: RemoteStatus;
};

export type SharedGroupSummary = {
  groups: SharedGroupListItem[];
  status?: RemoteStatus;
};

export type CreatedInvite = {
  invite: Omit<SharedGroupInvite, "codeHash">;
  code: string;
  address: string;
  text: string;
};

export type RemoteGroupSummary = Omit<RemoteGroupRecord, "memberToken"> & {
  pendingCount?: number;
  lastMessage?: RemoteCachedMessage;
  /** Locally computed: cached messages after this device's read mark that aren't my own. */
  unreadCount?: number;
  /** Locally computed: at least one unread message mentions my display name or everyone. */
  mentioned?: boolean;
};

export type RemoteSummary = {
  status?: RemoteStatus;
  groups: RemoteGroupSummary[];
};

export type RemoteGroupDetailResponse = {
  group: RemoteGroupSummary;
  messages: RemoteCachedMessage[];
  outbox: RemoteOutboxRecord[];
  status?: RemoteStatus;
};

export type RemoteMemberInvite = {
  code: string;
  expiresAt: number;
  address: string;
  text: string;
};

export class RemoteUiError extends Error {
  status: number;
  code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = "RemoteUiError";
    this.status = status;
    this.code = code;
  }
}

export async function remoteApi<T>(path: string, init?: RequestInit): Promise<T> {
  const connection = await localConnection();
  if (!connection) throw new RemoteUiError(0, "本机服务未连接");
  const response = await fetch(`${connection.origin}${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${connection.token}`,
      ...(init?.body ? { "content-type": "application/json" } : {}),
      ...(init?.headers ?? {}),
    },
  });
  const text = await response.text();
  let value: unknown;
  try {
    value = text ? JSON.parse(text) : undefined;
  } catch {
    value = undefined;
  }
  if (!response.ok) {
    const error = value as { error?: string; code?: string } | undefined;
    throw new RemoteUiError(
      response.status,
      String(error?.error ?? `请求失败（${response.status}）`),
      error?.code,
    );
  }
  return value as T;
}

/** Fetch a local-service file with auth and hand it to the browser as a download. */
export async function downloadFromLocal(path: string, filename: string): Promise<void> {
  const connection = await localConnection();
  if (!connection) throw new RemoteUiError(0, "本机服务未连接");
  const response = await fetch(`${connection.origin}${path}`, {
    headers: { authorization: `Bearer ${connection.token}` },
  });
  if (!response.ok) {
    let message = `下载失败（${response.status}）`;
    try {
      const body = (await response.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // keep generic message
    }
    throw new RemoteUiError(response.status, message);
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = "noopener";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

// ---- host side ----------------------------------------------------------

export const listSharedGroups = () => remoteApi<SharedGroupSummary>("/api/shared-groups");

export const createSharedGroup = (input: {
  title: string;
  botIds: string[];
  readFolders?: string[];
  ownerDisplayName?: string;
  conversationId?: string;
}) =>
  remoteApi<{ group: SharedGroup; info: RemoteGroupInfo }>("/api/shared-groups", {
    method: "POST",
    body: JSON.stringify(input),
  });

export const getSharedGroup = (groupId: string) =>
  remoteApi<SharedGroupDetail>(`/api/shared-groups/${encodeURIComponent(groupId)}`);

export const updateSharedGroup = (
  groupId: string,
  patch: { title?: string; botIds?: string[]; readFolders?: string[] },
) =>
  remoteApi<{ group: SharedGroup; info: RemoteGroupInfo }>(
    `/api/shared-groups/${encodeURIComponent(groupId)}`,
    { method: "PATCH", body: JSON.stringify(patch) },
  );

export const disbandSharedGroup = (groupId: string) =>
  remoteApi<{ group: SharedGroup }>(`/api/shared-groups/${encodeURIComponent(groupId)}`, {
    method: "DELETE",
  });

export const createSharedInvite = (groupId: string, options?: { expiresInDays?: number }) =>
  remoteApi<CreatedInvite>(`/api/shared-groups/${encodeURIComponent(groupId)}/invites`, {
    method: "POST",
    body: JSON.stringify({ expiresInDays: options?.expiresInDays ?? 0 }),
  });

export const revokeSharedInvite = (groupId: string, inviteId: string) =>
  remoteApi<{ ok: true }>(
    `/api/shared-groups/${encodeURIComponent(groupId)}/invites/${encodeURIComponent(inviteId)}/revoke`,
    { method: "POST", body: "{}" },
  );

export const renewSharedInvite = (groupId: string, inviteId: string, days: 0 | 1 | 7 | 30) =>
  remoteApi<{ invite: Omit<SharedGroupInvite, "codeHash">; clearedRequests: number; invites: SharedInviteView[] }>(
    `/api/shared-groups/${encodeURIComponent(groupId)}/invites/${encodeURIComponent(inviteId)}/renew`,
    { method: "POST", body: JSON.stringify({ days }) },
  );

export const dismissRenewalRequest = (groupId: string, requestId: string) =>
  remoteApi<{ ok: true }>(
    `/api/shared-groups/${encodeURIComponent(groupId)}/renewal-requests/${encodeURIComponent(requestId)}/dismiss`,
    { method: "POST", body: "{}" },
  );

export const openTailscaleApp = () =>
  remoteApi<{ ok: boolean; error?: string }>("/api/remote/tailscale/open", {
    method: "POST",
    body: "{}",
  });

/** Permanently delete this group's host-side messages and reset its Bot sessions. */
export const clearSharedMessages = (groupId: string) =>
  remoteApi<{ removed: number }>(
    `/api/shared-groups/${encodeURIComponent(groupId)}/messages/clear`,
    { method: "POST", body: "{}" },
  );

export const removeSharedMember = (groupId: string, memberId: string) =>
  remoteApi<{ member: unknown }>(
    `/api/shared-groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(memberId)}`,
    { method: "DELETE" },
  );

// ---- member side --------------------------------------------------------

export const listRemoteGroups = () => remoteApi<RemoteSummary>("/api/remote-groups");

export const joinRemoteGroup = (input: { address: string; code: string; displayName: string }) =>
  remoteApi<{ group: RemoteGroupSummary; messages: RemoteCachedMessage[]; status?: RemoteStatus }>(
    "/api/remote-groups/join",
    { method: "POST", body: JSON.stringify(input) },
  );

export const requestInviteRenewal = (input: { address: string; code: string; displayName: string }) =>
  remoteApi<{ requested: boolean }>("/api/remote-groups/renewal-request", {
    method: "POST",
    body: JSON.stringify(input),
  });

export const getRemoteGroup = (id: string) =>
  remoteApi<RemoteGroupDetailResponse>(`/api/remote-groups/${encodeURIComponent(id)}`);

export const forgetRemoteGroup = (id: string) =>
  remoteApi<{ ok: true }>(`/api/remote-groups/${encodeURIComponent(id)}`, { method: "DELETE" });

export const sendRemoteMessage = (id: string, text: string) =>
  remoteApi<{ groups?: unknown; message: unknown; messages: RemoteCachedMessage[]; group: RemoteGroupSummary }>(
    `/api/remote-groups/${encodeURIComponent(id)}/messages`,
    { method: "POST", body: JSON.stringify({ text }) },
  );

export const leaveRemoteGroup = (id: string) =>
  remoteApi<{ ok: true; group: RemoteGroupSummary }>(
    `/api/remote-groups/${encodeURIComponent(id)}/leave`,
    { method: "POST", body: "{}" },
  );

export const renameRemoteMember = (id: string, displayName: string) =>
  remoteApi<{ ok: true; group: RemoteGroupSummary }>(
    `/api/remote-groups/${encodeURIComponent(id)}/rename`,
    { method: "POST", body: JSON.stringify({ displayName }) },
  );

export const createRemoteInvite = (id: string, expiresInDays = 0) =>
  remoteApi<{ invite: RemoteMemberInvite }>(
    `/api/remote-groups/${encodeURIComponent(id)}/invite`,
    { method: "POST", body: JSON.stringify({ expiresInDays }) },
  );

export const syncRemoteGroup = (id: string) =>
  remoteApi<{ group: RemoteGroupSummary; messages: RemoteCachedMessage[] }>(
    `/api/remote-groups/${encodeURIComponent(id)}/sync`,
    { method: "POST", body: "{}" },
  );

/** Ask the host for one more page of older history (50 messages). */
export const loadOlderRemoteGroup = (id: string) =>
  remoteApi<{ messages: RemoteCachedMessage[]; hasOlder: boolean; group: RemoteGroupSummary }>(
    `/api/remote-groups/${encodeURIComponent(id)}/older`,
    { method: "POST", body: "{}" },
  );

export const retryRemoteOutbox = (id: string, itemId: string) =>
  remoteApi<{ group: RemoteGroupSummary; messages: RemoteCachedMessage[] }>(
    `/api/remote-groups/${encodeURIComponent(id)}/outbox/${encodeURIComponent(itemId)}/retry`,
    { method: "POST", body: "{}" },
  );

export const deleteRemoteOutbox = (id: string, itemId: string) =>
  remoteApi<{ group: RemoteGroupSummary; messages: RemoteCachedMessage[] }>(
    `/api/remote-groups/${encodeURIComponent(id)}/outbox/${encodeURIComponent(itemId)}`,
    { method: "DELETE" },
  );

/** Advance this device's read mark (local only; the host never hears about it). */
export const markRemoteGroupRead = (id: string, seq: number) =>
  remoteApi<{ group: RemoteGroupSummary }>(
    `/api/remote-groups/${encodeURIComponent(id)}/read`,
    { method: "POST", body: JSON.stringify({ seq }) },
  );

export function sharedFilePath(groupId: string, fileId: string): string {
  return `/api/shared-groups/${encodeURIComponent(groupId)}/files/${encodeURIComponent(fileId)}`;
}

export function remoteFilePath(groupId: string, fileId: string): string {
  return `/api/remote-groups/${encodeURIComponent(groupId)}/files/${encodeURIComponent(fileId)}`;
}

export function formatClock(value: number): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  const time = date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
  if (sameDay) return time;
  return `${date.getMonth() + 1}/${date.getDate()} ${time}`;
}
