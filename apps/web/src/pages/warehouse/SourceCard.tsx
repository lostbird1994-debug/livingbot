import type { Bot } from "@livingbot/contracts";
import { BotAvatar } from "@livingbot/ui-web";
import {
  AlertCircle,
  ArrowUpRight,
  Check,
  Code2,
  ExternalLink,
  FolderOpen,
  ListTree,
  Loader2,
  MoreHorizontal,
  Play,
  Plus,
  RefreshCw,
  Square,
  Terminal,
  Trash2,
} from "lucide-react";
import { type MouseEvent, useEffect, useState } from "react";
import { readableError } from "../../lib/readable-error";
import { FloatingPanel } from "./Float";
import {
  cardStatus,
  displayTitle,
  feishuIssue,
  organizeErrorText,
  SOURCE_KINDS,
  statsLine,
} from "./format";
import { SourceIcon } from "./icons";
import { type OrganizePatch, ReviewPanel } from "./OrganizeReview";
import { TagChips } from "./Tags";
import type { ActionName, WarehouseFeishuIntegration, WarehouseSource } from "./types";

export type CardCallbacks = {
  onPrimary(source: WarehouseSource): void;
  onMenu(source: WarehouseSource, anchor: DOMRect): void;
  onWho(source: WarehouseSource, anchor: DOMRect): void;
  onOpen(source: WarehouseSource): void;
  onRun(source: WarehouseSource): void;
  onStop(source: WarehouseSource): void;
  onAction(source: WarehouseSource, action: ActionName): void;
  onRefresh(source: WarehouseSource): void;
  onInside(source: WarehouseSource): void;
  onRemove(source: WarehouseSource): void;
  onRelocate(source: WarehouseSource): void;
  onOrganize(source: WarehouseSource, feedback?: string): void;
  onConfirm(source: WarehouseSource, patch?: OrganizePatch): void;
  onTag(source: WarehouseSource, tag: string): void;
  /** Start "connect my Feishu" when a Feishu source is waiting for the person to log in. */
  onConnectFeishu?: () => void;
};

function rectOf(element: Element): DOMRect {
  return element.getBoundingClientRect();
}

export function primaryTitle(source: WarehouseSource): string {
  if (source.kind === "project") {
    if (source.status === "missing") return "找不到项目文件夹";
    if (source.runtime?.state === "running") {
      return `在浏览器中打开 localhost:${source.runtime.port ?? ""}`;
    }
    if (source.runtime?.state === "starting") return "正在启动…";
    const command = source.meta?.startCommand;
    return command ? `启动 ${source.name}（${command}）` : "没找到启动命令";
  }
  if (source.kind === "local_dir" || source.kind === "files") {
    return `在访达中打开 ${source.locator}`;
  }
  if (source.kind === "web" || source.kind === "miaoda") {
    return `在浏览器中打开 ${source.locator}`;
  }
  return `在飞书中打开 ${source.locator}`;
}

function whoLabel(source: WarehouseSource, botName: (id: string) => string): string {
  if (!source.botIds.length) return "还没给 Bot 用";
  return `谁能用：${source.botIds.map(botName).join("、")}`;
}

function Skeleton() {
  return (
    <div aria-hidden="true" className="mt-3 flex flex-col gap-2 border-t border-border/60 pt-3">
      <div className="h-2 w-full animate-pulse rounded-full bg-muted" />
      <div className="h-2 w-4/5 animate-pulse rounded-full bg-muted" />
      <div className="h-2 w-3/5 animate-pulse rounded-full bg-muted" />
    </div>
  );
}

function PitchLine({ text }: { text: string }) {
  return (
    <p className="m-0 mt-3 line-clamp-3 border-t border-border/60 pt-2.5 text-[13px] leading-[1.55] text-foreground/90">
      {text}
    </p>
  );
}

function PitchBlock({ source, actions }: { source: WarehouseSource; actions: CardCallbacks }) {
  const active = source.organize?.active;
  if (!active?.pitch) return null;
  const chars = active.guide?.length ?? 0;
  const highlights = active.highlights?.length ?? 0;
  return (
    <>
      <PitchLine text={active.pitch} />
      <TagChips tags={active.tags ?? []} onPick={(tag) => actions.onTag(source, tag)} />
      <div className="mt-1.5 flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="min-w-0 truncate">
          说明书 {chars.toLocaleString("zh-CN")} 字 · 重点 {highlights} 处
        </span>
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            actions.onInside(source);
          }}
          className="shrink-0 font-medium text-foreground underline-offset-2 hover:underline"
        >
          资料详情 ›
        </button>
      </div>
    </>
  );
}

function WaitingNote({ since }: { since?: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 20_000);
    return () => clearInterval(timer);
  }, []);
  const started = since ? Date.parse(since) : Number.NaN;
  const minutes = Number.isFinite(started) ? Math.max(0, Math.floor((now - started) / 60_000)) : 0;
  return (
    <span className="truncate text-[11.5px] text-muted-foreground/85">
      {minutes >= 1 ? `已用 ${minutes} 分钟 · ` : ""}
      通常几分钟，好了会在卡片上让你确认
    </span>
  );
}

function OrganizeArea({
  source,
  bots,
  curatorName,
  actions,
}: {
  source: WarehouseSource;
  bots: Bot[];
  curatorName: string;
  actions: CardCallbacks;
}) {
  const organize = source.organize;
  const state = organize?.status ?? "idle";
  const active = organize?.active;
  const proposal = organize?.proposal;
  const feedback = organize?.feedback?.trim();
  if (proposal && (state === "review" || state === "failed")) {
    return (
      <>
        <ReviewPanel
          source={source}
          bots={bots}
          curatorName={curatorName}
          onConfirm={(patch) => actions.onConfirm(source, patch)}
          onFeedback={(message) => actions.onOrganize(source, message)}
          onOpenDetail={() => actions.onInside(source)}
        />
        {state === "failed" ? (
          <div className="mt-2 flex items-center gap-2 border-t border-border/60 pt-2 text-xs text-muted-foreground">
            <span className="min-w-0 flex-1 truncate" title={organizeErrorText(organize?.error)}>
              {organizeErrorText(organize?.error)}，上面这版还可以确认
            </span>
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                actions.onOrganize(source, feedback);
              }}
              className="shrink-0 font-medium underline underline-offset-2 hover:text-foreground"
            >
              再试一次
            </button>
          </div>
        ) : null}
      </>
    );
  }
  if (state === "organizing") {
    return (
      <>
        <PitchBlock source={source} actions={actions} />
        <div className="mt-2.5 flex flex-col gap-1 border-t border-border/60 pt-2.5 text-xs text-muted-foreground">
          <span className="flex items-center gap-1.5">
            <Loader2 aria-hidden="true" className="size-3 shrink-0 animate-spin" />
            {active ? `${curatorName}正在重新看这份资料…` : `${curatorName}正在翻看这份资料…`}
          </span>
          {feedback ? <span className="truncate">按你的要求：{feedback}</span> : null}
          <WaitingNote since={organize?.requestedAt} />
        </div>
      </>
    );
  }
  if (state === "failed") {
    return (
      <>
        <PitchBlock source={source} actions={actions} />
        <div className="mt-2.5 flex items-center gap-2 border-t border-border/60 pt-2.5 text-xs text-muted-foreground">
          <span className="min-w-0 flex-1 truncate" title={organizeErrorText(organize?.error)}>
            {organizeErrorText(organize?.error)}
          </span>
          {feedback ? (
            <span className="hidden min-w-0 max-w-[45%] truncate sm:inline">
              你的要求：{feedback}
            </span>
          ) : null}
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              actions.onOrganize(source, feedback);
            }}
            className="shrink-0 font-medium underline underline-offset-2 hover:text-foreground"
          >
            再试一次
          </button>
        </div>
      </>
    );
  }
  if (active?.pitch) return <PitchBlock source={source} actions={actions} />;
  return (
    <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-border/60 pt-2.5 text-xs text-muted-foreground">
      <span>还没整理</span>
      <button
        type="button"
        onClick={(event) => {
          event.stopPropagation();
          actions.onOrganize(source);
        }}
        className="shrink-0 font-medium underline underline-offset-2 hover:text-foreground"
      >
        让{curatorName}整理
      </button>
    </div>
  );
}

function FailedNotice({ source }: { source: WarehouseSource }) {
  const runtime = source.runtime;
  if (cardStatus(source) !== "failed" || !runtime) return null;
  const logs = (runtime.logs ?? []).slice(-4);
  return (
    <div className="mt-2.5 rounded-lg bg-destructive/10 px-2.5 py-2 text-xs text-destructive">
      <div className="font-medium">启动失败：{readableError(runtime.error, "进程提前退出了")}</div>
      {logs.length ? (
        <pre className="mt-1 max-h-24 overflow-hidden whitespace-pre-wrap break-all font-mono text-[11px] opacity-80">
          {logs.join("\n")}
        </pre>
      ) : null}
    </div>
  );
}

function StatusLine({
  source,
  status,
  feishuName,
  feishuIdentity,
  onRefresh,
  onRelocate,
  onPrimary,
  onConnect,
}: {
  source: WarehouseSource;
  status: ReturnType<typeof cardStatus>;
  feishuName?: string;
  feishuIdentity?: WarehouseFeishuIntegration["identity"];
  onRefresh: (source: WarehouseSource) => void;
  onRelocate: (source: WarehouseSource) => void;
  onPrimary: (source: WarehouseSource) => void;
  onConnect?: () => void;
}) {
  const stop = (event: MouseEvent) => event.stopPropagation();
  if (status === "partial") {
    const issue = feishuIssue(source);
    const userMode = feishuIdentity === "user";
    if (issue === "not_connected" || issue === "token_expired") {
      const expired = issue === "token_expired";
      return (
        <span
          className={`inline-flex min-w-0 items-center gap-1 ${expired ? "text-[#aa6300]" : "text-muted-foreground"}`}
          title={readableError(source.error) || undefined}
        >
          <AlertCircle aria-hidden="true" className="size-3.5 shrink-0" />
          <span className="shrink-0">{expired ? "飞书登录已过期" : "还没连接飞书"}</span>
          <button
            type="button"
            onClick={(event) => {
              stop(event);
              onConnect?.();
            }}
            className="shrink-0 font-medium underline underline-offset-2"
          >
            {expired ? "重新连接" : "连接我的飞书"}
          </button>
        </span>
      );
    }
    if (issue === "no_permission" || issue === "unavailable") {
      return (
        <span
          className="inline-flex min-w-0 items-center gap-1 text-[#aa6300]"
          title={readableError(source.error) || undefined}
        >
          <AlertCircle aria-hidden="true" className="size-3.5 shrink-0" />
          <span className="truncate">
            {issue === "unavailable"
              ? "飞书暂时没响应"
              : userMode
                ? `你的飞书账号${feishuName ? `（${feishuName}）` : ""}看不到这份资料`
                : "飞书应用没有这份资料的权限"}
          </span>
          {issue === "unavailable" || userMode ? (
            <button
              type="button"
              onClick={(event) => {
                stop(event);
                onRefresh(source);
              }}
              className="shrink-0 font-medium underline underline-offset-2"
            >
              重试
            </button>
          ) : (
            <button
              type="button"
              onClick={(event) => {
                stop(event);
                onConnect?.();
              }}
              className="shrink-0 font-medium underline underline-offset-2"
            >
              连接我的飞书
            </button>
          )}
        </span>
      );
    }
  }
  switch (status) {
    case "scanning":
      return (
        <span className="inline-flex items-center gap-1.5 text-muted-foreground">
          <Loader2 aria-hidden="true" className="size-3 animate-spin" />
          正在建立目录…
        </span>
      );
    case "idle":
      return (
        <span className="inline-flex min-w-0 items-center gap-1 text-muted-foreground">
          <span className="shrink-0">还没建立目录</span>
          <button
            type="button"
            onClick={(event) => {
              stop(event);
              onRefresh(source);
            }}
            className="shrink-0 font-medium text-foreground underline underline-offset-2"
          >
            刷新
          </button>
        </span>
      );
    case "starting":
      return (
        <span className="inline-flex items-center gap-1.5 text-muted-foreground">
          <Loader2 aria-hidden="true" className="size-3 animate-spin" />
          正在启动…
        </span>
      );
    case "running":
      return (
        <span className="inline-flex items-center gap-1.5 font-medium text-[#0b6e3f]">
          <span aria-hidden="true" className="size-[7px] animate-pulse rounded-full bg-[#00854a]" />
          运行中 · localhost:{source.runtime?.port ?? ""}
        </span>
      );
    case "missing":
      return (
        <span className="inline-flex min-w-0 items-center gap-1 text-[#aa6300]">
          <AlertCircle aria-hidden="true" className="size-3.5 shrink-0" />
          <span className="shrink-0">找不到原件</span>
          <button
            type="button"
            onClick={(event) => {
              stop(event);
              onRelocate(source);
            }}
            className="shrink-0 font-medium underline underline-offset-2"
          >
            重新定位
          </button>
        </span>
      );
    case "partial":
      return (
        <span
          className="inline-flex min-w-0 items-center gap-1 text-[#aa6300]"
          title={readableError(source.error) || undefined}
        >
          <AlertCircle aria-hidden="true" className="size-3.5 shrink-0" />
          <span className="truncate">刷新时 {source.missed} 项没读到</span>
          <button
            type="button"
            onClick={(event) => {
              stop(event);
              onRefresh(source);
            }}
            className="shrink-0 font-medium underline underline-offset-2"
          >
            重试
          </button>
        </span>
      );
    case "failed":
      return (
        <button
          type="button"
          onClick={(event) => {
            stop(event);
            onPrimary(source);
          }}
          className="font-medium text-destructive underline underline-offset-2"
        >
          启动失败 · 重试
        </button>
      );
    default:
      return null;
  }
}

export function SourceCard({
  source,
  bots,
  curatorName,
  menuOpen,
  whoOpen,
  feishu,
  actions,
}: {
  source: WarehouseSource;
  bots: Bot[];
  curatorName: string;
  menuOpen: boolean;
  whoOpen: boolean;
  feishu?: WarehouseFeishuIntegration;
  actions: CardCallbacks;
}) {
  const status = cardStatus(source);
  const visual = SOURCE_KINDS[source.kind] ?? SOURCE_KINDS.local_dir;
  const isProject = source.kind === "project";
  const title = displayTitle(source);
  const botName = (id: string) => bots.find((bot) => bot.id === id)?.name ?? id;
  const label = whoLabel(source, botName);
  const openPrimary = () => actions.onPrimary(source);
  const kindLine =
    source.status === "scanning" || source.status === "idle"
      ? visual.label
      : [visual.label, statsLine(source)].filter(Boolean).join(" · ");

  return (
    <article
      className="group relative flex flex-col rounded-2xl border border-border bg-background transition duration-150 hover:-translate-y-px hover:shadow-[0_8px_24px_rgba(20,20,20,0.07)]"
      data-source-id={source.id}
    >
      <div className="flex flex-1 flex-col px-4 pb-1 pr-3 pt-4">
        <div className="flex items-start gap-3 pr-6">
          <SourceIcon kind={source.kind} />
          <button
            type="button"
            title={primaryTitle(source)}
            aria-label={`打开 ${title}`}
            onClick={openPrimary}
            className="flex min-w-0 flex-1 cursor-pointer flex-col rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="truncate text-sm font-semibold leading-tight tracking-[-0.005em]">
              {title}
            </span>
            <span className="mt-0.5 truncate text-xs text-muted-foreground">{kindLine}</span>
          </button>
        </div>
        <FailedNotice source={source} />
        <div className="flex-1">
          {source.status === "scanning" ? (
            <Skeleton />
          ) : (
            <OrganizeArea source={source} bots={bots} curatorName={curatorName} actions={actions} />
          )}
        </div>
      </div>
      <footer className="flex min-h-10 items-center justify-between gap-2 pb-2.5 pl-4 pr-2 pt-0.5">
        <div className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
          <StatusLine
            source={source}
            status={status}
            feishuName={feishu?.user?.name}
            feishuIdentity={feishu?.identity}
            onRefresh={actions.onRefresh}
            onRelocate={actions.onRelocate}
            onPrimary={actions.onPrimary}
            onConnect={actions.onConnectFeishu}
          />
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          {isProject ? (
            status === "starting" ? (
              <button
                type="button"
                disabled
                aria-label={`正在启动 ${source.name}`}
                className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-xs text-muted-foreground"
              >
                <Loader2 aria-hidden="true" className="size-3 animate-spin" />
                启动中
              </button>
            ) : status === "running" ? (
              <button
                type="button"
                aria-label={`停止 ${source.name}`}
                onClick={() => actions.onStop(source)}
                className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <Square aria-hidden="true" className="size-3" />
                停止
              </button>
            ) : (
              <button
                type="button"
                aria-label={`启动 ${source.name}`}
                onClick={() => actions.onRun(source)}
                className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <Play aria-hidden="true" className="size-3" />
                启动
              </button>
            )
          ) : (
            <button
              type="button"
              aria-label={`打开原件 ${source.name}`}
              onClick={() => actions.onOpen(source)}
              className="inline-flex h-7 items-center gap-0.5 rounded-lg px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              打开
              <ArrowUpRight aria-hidden="true" className="size-3" />
            </button>
          )}
          <button
            type="button"
            aria-label={label}
            title={label}
            aria-haspopup="dialog"
            aria-expanded={whoOpen}
            onClick={(event) => actions.onWho(source, rectOf(event.currentTarget))}
            className="flex h-7 items-center rounded-full px-1.5 hover:bg-accent"
          >
            {source.botIds.map((id) => {
              const bot = bots.find((entry) => entry.id === id);
              return bot ? (
                <span
                  key={id}
                  className="-ml-1 inline-flex rounded-full ring-2 ring-background first:ml-0"
                >
                  <BotAvatar
                    color={bot.color}
                    avatarSet={bot.avatarSet}
                    identity={bot.id}
                    size={24}
                  />
                </span>
              ) : null;
            })}
            <span
              aria-hidden="true"
              className={`${source.botIds.length ? "-ml-1" : ""} grid size-6 place-items-center rounded-full border-[1.5px] border-dashed border-border bg-background text-muted-foreground`}
            >
              <Plus className="size-3" strokeWidth={2} />
            </span>
          </button>
        </div>
      </footer>
      <button
        type="button"
        aria-label="更多操作"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onClick={(event) => {
          event.stopPropagation();
          actions.onMenu(source, rectOf(event.currentTarget));
        }}
        className="absolute right-2 top-2.5 grid size-7 place-items-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground"
      >
        <MoreHorizontal aria-hidden="true" className="size-[17px]" />
      </button>
    </article>
  );
}

function MenuItem({
  icon: Icon,
  label,
  danger,
  disabled,
  onClick,
}: {
  icon: typeof Play;
  label: string;
  danger?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={onClick}
      className={`flex h-8 w-full items-center gap-2 rounded-lg px-2.5 text-left text-[13px] hover:bg-accent disabled:opacity-50 ${
        danger ? "text-destructive" : ""
      }`}
    >
      <Icon
        aria-hidden="true"
        className={`size-[15px] ${danger ? "text-destructive" : "text-muted-foreground"}`}
        strokeWidth={1.7}
      />
      {label}
    </button>
  );
}

export function SourceMenu({
  source,
  anchor,
  actions,
  onClose,
}: {
  source: WarehouseSource;
  anchor: DOMRect;
  actions: CardCallbacks;
  onClose: () => void;
}) {
  const run = (fn: () => void) => () => {
    onClose();
    fn();
  };
  const runtime = source.runtime?.state ?? "stopped";
  return (
    <FloatingPanel anchor={anchor} label="更多操作" onClose={onClose} width={190}>
      <div className="flex flex-col">
        {source.kind === "project" ? (
          <>
            {runtime === "running" ? (
              <MenuItem icon={Square} label="停止" onClick={run(() => actions.onStop(source))} />
            ) : runtime === "starting" ? (
              <MenuItem icon={Play} label="启动中…" disabled onClick={() => {}} />
            ) : (
              <MenuItem icon={Play} label="启动" onClick={run(() => actions.onRun(source))} />
            )}
            <MenuItem
              icon={FolderOpen}
              label="打开文件夹"
              onClick={run(() => actions.onAction(source, "reveal"))}
            />
            <MenuItem
              icon={Code2}
              label="在编辑器打开"
              onClick={run(() => actions.onAction(source, "editor"))}
            />
            <MenuItem
              icon={Terminal}
              label="打开终端"
              onClick={run(() => actions.onAction(source, "terminal"))}
            />
            <MenuItem
              icon={ListTree}
              label="查看资料详情"
              onClick={run(() => actions.onInside(source))}
            />
            <hr className="mx-1 my-1 h-px border-0 bg-border" />
            <MenuItem
              icon={RefreshCw}
              label="刷新"
              onClick={run(() => actions.onRefresh(source))}
            />
            <MenuItem
              icon={Trash2}
              label="移除"
              danger
              onClick={run(() => actions.onRemove(source))}
            />
          </>
        ) : (
          <>
            <MenuItem
              icon={ExternalLink}
              label="打开"
              onClick={run(() => actions.onOpen(source))}
            />
            <MenuItem
              icon={RefreshCw}
              label="刷新"
              onClick={run(() => actions.onRefresh(source))}
            />
            <MenuItem
              icon={ListTree}
              label="查看资料详情"
              onClick={run(() => actions.onInside(source))}
            />
            <hr className="mx-1 my-1 h-px border-0 bg-border" />
            <MenuItem
              icon={Trash2}
              label="移除"
              danger
              onClick={run(() => actions.onRemove(source))}
            />
          </>
        )}
      </div>
    </FloatingPanel>
  );
}

export function CompactSourceMenu({
  source,
  anchor,
  actions,
  onClose,
}: {
  source: WarehouseSource;
  anchor: DOMRect;
  actions: CardCallbacks;
  onClose: () => void;
}) {
  const run = (fn: () => void) => () => {
    onClose();
    fn();
  };
  return (
    <FloatingPanel anchor={anchor} label="更多操作" onClose={onClose} width={180}>
      <div className="flex flex-col">
        <MenuItem icon={RefreshCw} label="刷新" onClick={run(() => actions.onRefresh(source))} />
        <MenuItem
          icon={ListTree}
          label="查看资料详情"
          onClick={run(() => actions.onInside(source))}
        />
        <MenuItem icon={Trash2} label="移除" danger onClick={run(() => actions.onRemove(source))} />
      </div>
    </FloatingPanel>
  );
}

export function CheckMark() {
  return <Check className="size-3" strokeWidth={2.8} />;
}
