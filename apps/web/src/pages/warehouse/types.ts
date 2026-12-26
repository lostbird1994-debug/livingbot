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

export type RootCandidate = {
  path: string;
  name: string;
  markers: string[];
  branch?: string;
  dirtyCount?: number;
  startCommand?: string;
};

export type WarehouseRoot = {
  id: string;
  path: string;
  addedAt: string;
  lastScanAt?: string;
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
};

/** Feishu apps a Bot already connected through Bot settings → 渠道 can be borrowed. */
export type WarehouseFeishuIntegration = {
  configured: boolean;
  source: "connected" | "manual" | "none";
  botId?: string;
  connected: Array<{ botId: string; botName: string; appId: string }>;
};
