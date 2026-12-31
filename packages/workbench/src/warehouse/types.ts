export type SourceKind =
  | "local_dir"
  | "files"
  | "feishu_bitable"
  | "feishu_doc"
  | "web"
  | "miaoda"
  | "project";

/** `idle`: added without auto-scan, waiting for a first manual refresh. */
export type SourceStatus = "idle" | "ok" | "scanning" | "partial" | "missing";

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

export type ProjectMeta = {
  branch?: string;
  dirtyCount?: number;
  startCommand?: string;
  port?: number;
  lastCommit?: { subject: string; at: string };
  dirs?: string[];
  markers?: string[];
};

export type WarehouseSource = {
  id: string;
  name: string;
  kind: SourceKind;
  locator: string;
  /** Only for kind=files: the picked files. */
  paths?: string[];
  botIds: string[];
  status: SourceStatus;
  missed: number;
  stats: Record<string, number>;
  meta: ProjectMeta & Record<string, unknown>;
  error?: string;
  createdAt: string;
  lastScannedAt?: string;
};

export type WarehouseMap = {
  id: string;
  sourceId: string;
  scannedAt: string;
  nodes: MapNode[];
  truncated?: boolean;
};

export type WarehouseRoot = {
  id: string;
  path: string;
  addedAt: string;
  lastScanAt?: string;
};

export type ScanResult = {
  nodes: MapNode[];
  stats: Record<string, number>;
  meta?: Record<string, unknown>;
  missed?: number;
  truncated?: boolean;
  error?: string;
  missing?: boolean;
};

export type HumanMapNode = MapNode;

export type MapSlice = {
  sourceId: string;
  nodes: HumanMapNode[];
  total: number;
  truncated: boolean;
};

export type MapQuery = { path?: string; q?: string; depth?: number };

export type OpenTarget = {
  sourceId: string;
  name: string;
  kind: SourceKind;
  ref: string;
  /** Absolute path for local sources, URL for web/feishu sources. */
  location: string;
  /** True when the location opened is a folder. */
  directory: boolean;
};

export type FeishuCredentials = { appId: string; appSecret: string };

/** The user identity connected through 飞书 OAuth; stored only in the private settings record. */
export type FeishuUserToken = {
  accessToken: string;
  refreshToken: string;
  /** Epoch ms when the access token stops working. */
  expiresAt: number;
  /** Epoch ms when the refresh token expires (Feishu rotates it on every refresh). */
  refreshExpiresAt?: number;
  scope?: string;
  name?: string;
  openId?: string;
  connectedAt: string;
  status: "ok" | "expired";
};

/** What the UI sees about the connected Feishu user; never includes any token. */
export type FeishuUserStatus = {
  connected: boolean;
  name?: string;
  status: "ok" | "expired" | "none";
  expiresAt?: string;
};

/** Which Feishu identity the warehouse used for one read. */
export type FeishuReadIdentity = { via: "user"; name?: string } | { via: "app" };

export type FeishuBitableRead = {
  sourceId: string;
  name: string;
  kind: "feishu_bitable";
  readAs: FeishuReadIdentity;
  table: string;
  /** Every field the table has, so the Bot knows what it may ask for next time. */
  fields: string[];
  /** Fields actually included in each record. */
  selectedFields: string[];
  records: Array<{ recordId: string; fields: Record<string, unknown> }>;
  total?: number;
  nextCursor?: string;
  note?: string;
};

export type FeishuDocRead = {
  sourceId: string;
  name: string;
  kind: "feishu_doc";
  readAs: FeishuReadIdentity;
  title: string;
  text: string;
  nextCursor?: string;
  note?: string;
};

export type ReadResult = FeishuBitableRead | FeishuDocRead;

export type ReadOptions = { fields?: string[]; limit?: number; cursor?: string };

/** Curating is done by a Bot; the human confirms or edits its answer. */
export type OrganizeStatus = "idle" | "organizing" | "review" | "ok" | "failed";

export type OrganizeHighlight = { path: string; note: string };

/** What the curator writes for one source. Also the editable active result. */
export type OrganizeDraft = {
  /** 卡片和列表上显示的标题；整理确认后替换原始名称，没整理时用来源原名。 */
  title?: string;
  /** 分类和搜索用的标签，整理时自动打好，用户可以改。 */
  tags?: string[];
  /** 一句话定位，显示在卡片上。 */
  pitch: string;
  /** Markdown 说明书：内容是什么（范围、来源和口径）、怎么组织、怎么用；只写长期成立的描述。 */
  guide: string;
  /** 重点目录/文件的说明，path 必须是地图里存在的路径。 */
  highlights: OrganizeHighlight[];
  /** 建议授权使用的 Bot id 列表。 */
  botIds: string[];
  /** 用户只写了备注、还没经过整理：pitch 可以为空，自动整理仍会派发。 */
  guideOnly?: boolean;
};

export type ExploreStatus = "running" | "waiting" | "review" | "failed" | "cancelled";

export type ExploreCompareRef = { id: string; title: string };

/** What the curator submits after a deep explore; only the guide (and description fields) may change. */
export type ExploreDraft = {
  title?: string;
  tags?: string[];
  pitch?: string;
  guide?: string;
  highlights?: OrganizeHighlight[];
};

/** The pending ask_user question that belongs to an explore task, as the card needs it. */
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

/** 深度探索 state, independent from the organize slot so the two never overwrite each other. */
export type WarehouseExplore = {
  status: ExploreStatus;
  taskId?: string;
  requestedAt?: string;
  /** The guide in effect when the explore started, kept to show the old → new comparison. */
  baseGuide?: string;
  baseUpdatedAt?: string;
  compare?: ExploreCompareRef[];
  proposal?: ExploreDraft;
  error?: string;
  /** Computed when decorating a source; never stored. */
  pendingQuestion?: ExplorePendingQuestion;
  updatedAt?: string;
};

export type WarehouseOrganize = {
  id: string;
  sourceId: string;
  status: OrganizeStatus;
  /** Confirmed (or human-edited) result currently in effect. */
  active?: OrganizeDraft;
  /** New proposal waiting for the human to confirm. */
  proposal?: OrganizeDraft;
  /** Structure fingerprint the in-flight proposal was made on. */
  fingerprint?: string;
  /** Structure fingerprint the active result was made on. */
  activeFingerprint?: string;
  /** Curator task that is producing the proposal; used to detect a dead turn. */
  taskId?: string;
  requestedAt?: string;
  /** The human's message this run is answering, kept so the card can echo it. */
  feedback?: string;
  error?: string;
  updatedAt?: string;
  /** Deep explore of this source; separate slot from the organize proposal. */
  explore?: WarehouseExplore;
};

/** Compact answer of warehouse_sample: folder children + short excerpts of a few files. */
export type SourceSample = {
  sourceId: string;
  name: string;
  kind: SourceKind;
  ref: string;
  entries: string[];
  total: number;
  samples: Array<{ path: string; excerpt: string; truncated?: boolean }>;
  note?: string;
};

export type RootCandidate = {
  path: string;
  name: string;
  markers: string[];
  branch?: string;
  dirtyCount?: number;
  startCommand?: string;
};

/** A domain failure whose `status` the HTTP layer copies onto the response. */
export class WarehouseFail extends Error {
  readonly status: number;
  /** Machine-readable reason (e.g. `feishu_not_connected`) when the caller should branch on it. */
  readonly code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** The source's original location no longer exists; the card shows 「找不到原件」. */
export class MissingSourceError extends Error {}
