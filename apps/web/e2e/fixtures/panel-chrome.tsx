import { I18nProvider } from "@lingui/react";
import { Button, Switch } from "@livingbot/ui-web";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { bootstrapI18n, i18n } from "../../src/lib/i18n";
import { PanelActions } from "../../src/pages/shell/panel-bar";
import { PanelHeader, SystemBadge } from "../../src/pages/shell/panel-header";
import type { PanelStripTab } from "../../src/pages/shell/panel-tab-strip";
import { PanelTabStrip } from "../../src/pages/shell/panel-tab-strip";
import "../../src/styles.css";

// The three shapes the right panel's top row takes, wired from the real components so the
// spacing between the tab strip, the title rail and the panel controls can be checked at once.

const noop = () => undefined;

const tabs: PanelStripTab[] = [
  { id: "home", label: "首页", closable: false },
  { id: "computer", label: "文件", closable: true },
  { id: "routines", label: "任务", closable: true },
];

const filler = Array.from(
  { length: 14 },
  (_, index) => `第 ${index + 1} 段占位正文，用来把顶栏顶到需要吸顶的位置。`,
);

function Column({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex w-[400px] shrink-0 flex-col">
      <p className="mb-2 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
        {label}
      </p>
      <div className="flex h-[520px] flex-col overflow-hidden rounded-xl border border-border bg-background">
        {children}
      </div>
    </div>
  );
}

function Fixture() {
  const [activeId, setActiveId] = useState("computer");
  const [fullscreen, setFullscreen] = useState(false);
  const [on, setOn] = useState(true);

  return (
    <div className="flex min-h-dvh gap-6 bg-muted/40 p-6">
      <Column label="标签态">
        <div className="flex h-full min-h-0 w-full flex-col">
          <PanelTabStrip
            tabs={tabs}
            activeId={activeId}
            onSelect={setActiveId}
            onClose={noop}
            actions={
              <PanelActions
                fullscreen={fullscreen}
                onToggleFullscreen={() => setFullscreen(!fullscreen)}
                onCollapse={noop}
              />
            }
          />
          <div className="rk-scroll min-h-0 flex-1 overflow-y-auto px-5 pb-[17px] pt-4 text-[13px] leading-6 text-muted-foreground">
            {filler.map((line) => (
              <p key={line} className="mb-2">
                {line}
              </p>
            ))}
          </div>
        </div>
      </Column>

      <Column label="标题态 · 内置任务">
        <div className="rk-scroll h-full w-full overflow-y-auto px-5 pb-[17px]">
          <div className="space-y-5">
            <PanelHeader
              onBack={noop}
              title="Daily review"
              badge={<SystemBadge>系统</SystemBadge>}
              actions={
                <>
                  <Switch aria-label="Active" checked={on} onCheckedChange={setOn} />
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label="关闭"
                    className="rounded-md text-muted-foreground"
                  >
                    <svg
                      width="16"
                      height="16"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                    >
                      <path d="M18 6 6 18M6 6l12 12" />
                    </svg>
                  </Button>
                </>
              }
            />
            <p className="text-sm text-muted-foreground">每天 9:00 看一遍昨天的对话。</p>
            <details open>
              <summary className="cursor-pointer text-sm text-muted-foreground">指令</summary>
              <pre className="mt-3 whitespace-pre-wrap text-sm text-muted-foreground">
                读一遍昨天这个 Bot 的所有对话，挑出值得记住的事和没做完的事。
              </pre>
            </details>
            <div className="flex items-center gap-2">
              <Button disabled>保存</Button>
              <Button variant="secondary">试运行</Button>
            </div>
            <div className="pt-2 text-[13px] leading-6 text-muted-foreground">
              {filler.map((line) => (
                <p key={line} className="mb-2">
                  {line}
                </p>
              ))}
            </div>
          </div>
        </div>
      </Column>

      <Column label="标题态 · 表单">
        <div className="rk-scroll h-full w-full overflow-y-auto px-5 pb-[17px]">
          <div className="flex h-full min-h-0 flex-col">
            <PanelHeader
              title="新建分组"
              actions={
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="取消新建分组"
                  className="rounded-md text-muted-foreground"
                >
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                  >
                    <path d="M18 6 6 18M6 6l12 12" />
                  </svg>
                </Button>
              }
            />
            <label className="mt-4 block text-sm text-muted-foreground">
              名称
              <div className="mt-2 flex h-8 items-center rounded-md border border-input px-2.5 text-sm">
                设计评审
              </div>
            </label>
            <div className="pt-4 text-[13px] leading-6 text-muted-foreground">
              {filler.slice(0, 6).map((line) => (
                <p key={line} className="mb-2">
                  {line}
                </p>
              ))}
            </div>
          </div>
        </div>
      </Column>
    </div>
  );
}

void bootstrapI18n("zh").then(() => {
  createRoot(document.getElementById("root")!).render(
    <I18nProvider i18n={i18n}>
      <Fixture />
    </I18nProvider>,
  );
});
