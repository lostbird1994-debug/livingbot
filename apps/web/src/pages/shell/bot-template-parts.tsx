// 照抄 Orca 的 NewBotTemplateParts：模板部件的一排 chips。每个 chip 打开该类部件；
// 技能可在里面逐个关掉，定时任务默认关着，事件自动化留到首次聊天里设置，连接器也要在首次聊天里接。
import {
  BOT_CONNECTOR_NAMES,
  BOT_TEMPLATE_SKILL_LINES,
  type BotTemplate,
  type BotTemplateSkill,
} from "@livingbot/contracts";
import { Popover, PopoverContent, PopoverTrigger, Switch } from "@livingbot/ui-web";
import { BookOpen, Clock, Plug, Zap } from "lucide-react";
import type { ReactNode } from "react";

function PartsChip({
  label,
  icon,
  tone = "plain",
  children,
}: {
  label: string;
  icon: ReactNode;
  tone?: "plain" | "partial" | "needs";
  children: ReactNode;
}) {
  return (
    <Popover>
      <PopoverTrigger
        render={
          <button
            type="button"
            className={`inline-flex h-[26px] shrink-0 items-center gap-1.5 rounded-[13px] border px-2.5 text-xs font-medium whitespace-nowrap transition-colors outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 [&_svg]:size-3.5 [&_svg]:shrink-0 ${
              tone === "needs"
                ? "border-amber-500/50 text-amber-700 dark:text-amber-400"
                : "border-border text-foreground"
            } ${tone === "partial" ? "text-muted-foreground" : ""}`}
          />
        }
      >
        <span aria-hidden className="flex items-center">
          {icon}
        </span>
        {label}
      </PopoverTrigger>
      <PopoverContent align="start" aria-label={label} className="w-80 max-w-[calc(100vw-2rem)] p-1">
        <ul>{children}</ul>
      </PopoverContent>
    </Popover>
  );
}

function PartRow({
  icon,
  title,
  line,
  state,
}: {
  icon: ReactNode;
  title: string;
  line?: string | null;
  state: ReactNode;
}) {
  return (
    <li className="flex items-start gap-2.5 rounded-sm px-2 py-1.5">
      <span aria-hidden className="mt-0.5 shrink-0 text-muted-foreground [&_svg]:size-3.5">
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm text-foreground">{title}</span>
        {line ? <span className="block text-xs text-muted-foreground">{line}</span> : null}
      </span>
      <span className="flex shrink-0 items-center pt-0.5 text-xs whitespace-nowrap text-muted-foreground">
        {state}
      </span>
    </li>
  );
}

export function BotTemplateParts({
  template,
  kept,
  onKeptChange,
}: {
  template: BotTemplate;
  kept: ReadonlySet<BotTemplateSkill>;
  onKeptChange: (skill: BotTemplateSkill, on: boolean) => void;
}) {
  const { skills, events, schedules, connectors } = template;
  if (!skills.length && !events.length && !schedules.length && !connectors.length) {
    return null;
  }
  const keptCount = skills.filter((skill) => kept.has(skill)).length;
  return (
    <div className="flex flex-wrap gap-1.5" data-testid="bot-template-parts">
      {skills.length ? (
        <PartsChip
          icon={<BookOpen />}
          tone={keptCount < skills.length ? "partial" : "plain"}
          label={keptCount < skills.length ? `${keptCount}/${skills.length} 个技能` : `${skills.length} 个技能`}
        >
          {skills.map((skill) => (
            <PartRow
              key={skill}
              icon={<BookOpen />}
              title={skill}
              line={BOT_TEMPLATE_SKILL_LINES[skill]}
              state={
                <Switch
                  size="sm"
                  checked={kept.has(skill)}
                  onCheckedChange={(on) => onKeptChange(skill, on)}
                  aria-label={`添加 ${skill} 技能`}
                />
              }
            />
          ))}
        </PartsChip>
      ) : null}
      {events.length ? (
        <PartsChip icon={<Zap />} label={`${events.length} 个自动化`}>
          {events.map((event) => (
            <PartRow
              key={event.id}
              icon={<Zap />}
              title={event.trigger}
              line={event.action}
              state="首次聊天"
            />
          ))}
        </PartsChip>
      ) : null}
      {schedules.length ? (
        <PartsChip icon={<Clock />} label={`${schedules.length} 个定时任务`}>
          {schedules.map((schedule) => (
            <PartRow
              key={schedule.id}
              icon={<Clock />}
              title={schedule.when}
              line={schedule.what}
              state="关闭"
            />
          ))}
        </PartsChip>
      ) : null}
      {connectors.length ? (
        <PartsChip
          tone="needs"
          icon={<Plug />}
          label={
            connectors.length === 1
              ? `需要 ${BOT_CONNECTOR_NAMES[connectors[0]!]}`
              : `需要 ${connectors.length} 个应用`
          }
        >
          {connectors.map((kind) => (
            <PartRow
              key={kind}
              icon={<Plug />}
              title={BOT_CONNECTOR_NAMES[kind]}
              state="首次聊天里设置"
            />
          ))}
        </PartsChip>
      ) : null}
    </div>
  );
}
