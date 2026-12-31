export type SourceKind =
  | "local_dir"
  | "files"
  | "feishu_bitable"
  | "feishu_doc"
  | "web"
  | "miaoda"
  | "project";

export type SourceStatus = "idle" | "ok" | "scanning" | "partial" | "missing";

export type RuntimeState = "stopped" | "starting" | "running" | "failed";

export type RuntimeView = {
  state: RuntimeState;
  port?: number;
  error?: string;
  startedAt?: number;
  logs?: string[];
};

export type WarehouseSource = {
  id: string;
  name: string;
  kind: SourceKind;
  locator: string;
  paths?: string[];
  botIds: string[];
  status: SourceStatus;
  missed: number;
  stats: Record<string, number>;
  meta: {
    branch?: string;
    dirtyCount?: number;
    startCommand?: string;
    port?: number;
    lastCommit?: { subject: string; at: string };
    dirs?: string[];
    markers?: string[];
    title?: string;
    error?: string;
    /** Feishu failure code from the last scan, e.g. feishu_no_permission / feishu_token_expired. */
    feishuError?: string;
    [key: string]: unknown;
  };
  error?: string;
  createdAt: string;
  lastScannedAt?: string;
  runtime?: RuntimeView;
  organize?: WarehouseOrganize;
};

export type MapNodeKind = "folder" | "file" | "table" | "field" | "page" | "link";

export type MapNode = {
  path: string;
  parent: string;
  kind: MapNodeKind;
  title: string;
  meta?: Record<string, unknown>;
  summary?: string;
  updatedAt?: string;
};

export type MapSlice = {
  sourceId: string;
  nodes: MapNode[];
  total: number;
  truncated: boolean;
};

export type ActionName = "open" | "reveal" | "editor" | "terminal" | "browser";

export type OrganizeStatus = "idle" | "organizing" | "review" | "ok" | "failed";

export type OrganizeDraft = {
  /** 卡片上显示的新标题；没整理过时用来源原名。 */
  title?: string;
  /** 分类和搜索用的标签。 */
  tags?: string[];
  pitch: string;
  guide: string;
  highlights: Array<{ path: string; note: string }>;
  botIds: string[];
  /** 用户只写了备注、还没经过整理：pitch 可以为空。 */
  guideOnly?: boolean;
};

export type ExploreStatus = "running" | "waiting" | "review" | "failed" | "cancelled";

export type ExploreCompareRef = { id: string; title: string };

export type ExploreDraft = {
  title?: string;
  tags?: string[];
  pitch?: string;
  guide?: string;
  highlights?: Array<{ path: string; note: string }>;
};

export type ExplorePendingQuestion = {
  id: string;
  taskId: string;
  createdAt?: number;
  expiresAt?: number;
  questions: Array<{
    id: string;
    header: string;
    question: string;
    multiSelect: boolean;
    allowOther: boolean;
    options: Array<{ label: string; value: string; description?: string }>;
  }>;
};

export type WarehouseExplore = {
  status: ExploreStatus;
  taskId?: string;
  requestedAt?: string;
  baseGuide?: string;
  baseUpdatedAt?: string;
  compare?: ExploreCompareRef[];
  proposal?: ExploreDraft;
  error?: string;
  pendingQuestion?: ExplorePendingQuestion;
  updatedAt?: string;
};

export type WarehouseOrganize = {
  sourceId: string;
  status: OrganizeStatus;
  active?: OrganizeDraft;
  proposal?: OrganizeDraft;
  requestedAt?: string;
  feedback?: string;
  error?: string;
  updatedAt?: string;
  explore?: WarehouseExplore;
};

export type WarehouseSettings = {
  curatorBotId: string | null;
  bots: Array<{ id: string; name: string }>;
  /** The super admin Bot reads every source on its own and never appears in grant pickers. */
  superAdminBotId?: string | null;
  /** Scan and build the map right after a source is added (default on). */
  autoScanOnAdd?: boolean;
};

export type AddSourceInput = {
  kind?: SourceKind;
  locator?: string;
  link?: string;
  paths?: string[];
  name?: string;
  botIds?: string[];
  /** 选填备注：这份资料的背景、权威性、什么时候用。 */
  note?: string;
};

/** The person's own Feishu login; reads inherit what that account can already open. */
export type FeishuUserStatus = {
  connected: boolean;
  name?: string;
  status: "ok" | "expired" | "none";
  expiresAt?: string;
};

/** Feishu apps a Bot already connected through Bot settings → 渠道 can be borrowed. */
export type WarehouseFeishuIntegration = {
  configured: boolean;
  source: "connected" | "manual" | "none";
  botId?: string;
  /** Feishu App ID OAuth will use (not a secret), so the guide can point at the right app. */
  appId?: string;
  connected: Array<{ botId: string; botName: string; appId: string }>;
  user: FeishuUserStatus;
  /** False when no Feishu app credentials exist yet, so logging in cannot start. */
  canAuthorize: boolean;
  identity: "user" | "app";
};
