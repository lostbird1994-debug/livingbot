import type { Bot } from "@livingbot/contracts";
import { BotAvatar } from "@livingbot/ui-web";
import {
  ArrowUpRight,
  Code2,
  Compass,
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
import { useEffect, useState } from "react";
import { FloatingPanel } from "./Float";
import { cardStatusInfo, displayTitle, SOURCE_KINDS } from "./format";
import { SourceIcon } from "./icons";
import type { OrganizePatch } from "./OrganizeReview";
import { TagChips } from "./Tags";
import type { ActionName, ExplorePendingQuestion, OrganizeDraft, WarehouseSource } from "./types";
import { canExplore } from "./Workflow";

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
  /** 打开深度探索确认弹窗（说明 + 是否对比其他资料）。 */
  onExplore(source: WarehouseSource): void;
  onCancelExplore(source: WarehouseSource): void;
  onRetryExplore(source: WarehouseSource): void;
  onAdoptExplore(source: WarehouseSource): void;
  onDiscardExplore(source: WarehouseSource): void;
  onAnswerExplore(
    source: WarehouseSource,
    question: ExplorePendingQuestion,
    answers: Record<string, string[]>,
  ): Promise<void> | void;
  onSkipExplore(source: WarehouseSource, question: ExplorePendingQuestion): Promise<void> | void;
  /** Start "connect my Feishu" when a Feishu source is waiting for the person to log in. */
  onConnectFeishu?: () => void;
};

function rectOf(element: Element): DOMRect {
  return element.getBoundingClientRect();
}

/** 卡片/磁贴主操作对应的「打开」动作说明（菜单与无障碍提示文案用）。 */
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
    <div aria-hidden="true" className="mt-1 flex flex-col gap-2">
      <div className="h-2 w-full animate-pulse rounded-full bg-muted" />
      <div className="h-2 w-3/5 animate-pulse rounded-full bg-muted" />
    </div>
  );
}

function CardPitch({ active }: { active?: OrganizeDraft }) {
  const pitch = active?.pitch?.trim();
  const guide = active?.guide?.trim();
  if (pitch) {
    return (
      <p className="m-0 line-clamp-2 text-[13px] leading-[1.55] text-foreground/90">{pitch}</p>
    );
  }
  if (guide) {
    return (
      <div>
        <div className="text-[11px] leading-4 text-muted-foreground">你的备注</div>
        <p className="m-0 mt-0.5 line-clamp-2 text-[13px] leading-[1.55] text-foreground/90">
          {guide}
        </p>
      </div>
    );
  }
  return null;
}

function WaitingNote({ since }: { since?: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 20_000);
    return () => clearInterval(timer);
  }, []);
  const started = since ? Date.parse(since) : Number.NaN;
  const minutes = Number.isFinite(started) ? Math.max(0, Math.floor((now - started) / 60_000)) : 0;
  if (minutes < 1) return null;
  return <span className="text-[11.5px] text-muted-foreground/85">已用 {minutes} 分钟</span>;
}

export function SourceCard({
  source,
  bots,
  menuOpen,
  whoOpen,
  actions,
}: {
  source: WarehouseSource;
  bots: Bot[];
  menuOpen: boolean;
  whoOpen: boolean;
  actions: CardCallbacks;
}) {
  const visual = SOURCE_KINDS[source.kind] ?? SOURCE_KINDS.local_dir;
  const title = displayTitle(source);
  const active = source.organize?.active;
  const status = cardStatusInfo(source);
  const organizing = source.organize?.status === "organizing";
  const runtime = source.runtime?.state ?? "stopped";
  const botName = (id: string) => bots.find((bot) => bot.id === id)?.name ?? id;
  const label = whoLabel(source, botName);

  return (
    <article
      className="group relative flex flex-col rounded-2xl border border-border bg-background transition-colors duration-150 hover:border-foreground/20 hover:bg-accent/20"
      data-source-id={source.id}
    >
      <button
        type="button"
        aria-label={`查看 ${title} 的资料详情`}
        onClick={() => actions.onInside(source)}
        className="absolute inset-0 z-0 cursor-pointer rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
      <div className="pointer-events-none relative z-10 flex flex-1 flex-col px-4 pb-1 pr-9 pt-4">
        <div className="flex items-start gap-3">
          <SourceIcon kind={source.kind} />
          <div className="min-w-0 flex-1">
            <span className="block truncate text-sm font-semibold leading-tight tracking-[-0.005em]">
              {title}
            </span>
            <span className="mt-0.5 block truncate text-xs text-muted-foreground">
              {visual.label}
            </span>
          </div>
        </div>
        <div className="min-h-[44px] flex-1 pt-3">
          {source.status === "scanning" ? <Skeleton /> : <CardPitch active={active} />}
        </div>
        {active?.tags?.length ? (
          <div className="pointer-events-auto mt-1.5">
            <TagChips tags={active.tags} onPick={(tag) => actions.onTag(source, tag)} />
          </div>
        ) : null}
      </div>
      <footer className="pointer-events-none relative z-10 flex min-h-10 items-center justify-between gap-2 pb-2.5 pl-4 pr-3 pt-1">
        <button
          type="button"
          aria-label={label}
          title={label}
          aria-haspopup="dialog"
          aria-expanded={whoOpen}
          onClick={(event) => actions.onWho(source, rectOf(event.currentTarget))}
          className="pointer-events-auto flex h-7 min-w-0 items-center rounded-full px-1.5 hover:bg-accent"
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
        <div className="flex shrink-0 items-center gap-1.5">
          <span
            className={`flex shrink-0 items-center gap-1.5 text-[11.5px] ${
              status.tone === "attention" ? "text-[#aa6300]" : "text-muted-foreground"
            }`}
          >
            {status.tone === "busy" ? (
              <Loader2 aria-hidden="true" className="size-3 animate-spin" />
            ) : null}
            {organizing ? <WaitingNote since={source.organize?.requestedAt} /> : null}
            {status.label}
          </span>
          {source.kind === "project" ? (
            runtime === "starting" ? (
              <button
                type="button"
                disabled
                aria-label={`正在启动 ${source.name}`}
                className="pointer-events-auto inline-flex h-7 items-center gap-1 rounded-lg px-2 text-xs text-muted-foreground opacity-60"
              >
                <Loader2 aria-hidden="true" className="size-3 animate-spin" />
                启动中
              </button>
            ) : runtime === "running" ? (
              <button
                type="button"
                aria-label={`停止 ${source.name}`}
                onClick={() => actions.onStop(source)}
                className="pointer-events-auto inline-flex h-7 items-center gap-1 rounded-lg px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <Square aria-hidden="true" className="size-3" />
                停止
              </button>
            ) : (
              <button
                type="button"
                aria-label={`启动 ${source.name}`}
                onClick={() => actions.onRun(source)}
                className="pointer-events-auto inline-flex h-7 items-center gap-1 rounded-lg px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <Play aria-hidden="true" className="size-3" />
                启动
              </button>
            )
          ) : (
            <button
              type="button"
              title={primaryTitle(source)}
              aria-label={`打开原件 ${source.name}`}
              onClick={() => actions.onOpen(source)}
              className="pointer-events-auto inline-flex h-7 items-center gap-0.5 rounded-lg px-2 text-xs font-medium text-foreground hover:bg-accent"
            >
              打开
              <ArrowUpRight aria-hidden="true" className="size-3.5" />
            </button>
          )}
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
        className="absolute right-2 top-2.5 z-20 grid size-7 place-items-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground"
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
            <MenuItem
              icon={Compass}
              label="深度探索"
              disabled={!canExplore(source)}
              onClick={run(() => actions.onExplore(source))}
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
              icon={Compass}
              label="深度探索"
              disabled={!canExplore(source)}
              onClick={run(() => actions.onExplore(source))}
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
