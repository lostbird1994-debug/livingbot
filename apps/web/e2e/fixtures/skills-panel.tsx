import { I18nProvider } from "@lingui/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import type {
  SkillDocument,
  SkillSummary,
} from "../../../../packages/kernel-runtime/src/skill-documents";
import { MarkdownChrome } from "../../src/components/markdown-copy";
import { bootstrapI18n, i18n } from "../../src/lib/i18n";
import { queryClient } from "../../src/lib/query";
import { applyResolvedAppearance } from "../../src/lib/ui-appearance";
import { PanelActions } from "../../src/pages/shell/panel-bar";
import { PanelTabStrip } from "../../src/pages/shell/panel-tab-strip";
import { SkillPage, SkillsIndex } from "../../src/pages/shell/skill-document";
import "../../src/styles.css";

// The skills panel over fake skills, at the panel's real width, so the directory layout and the
// drill-down can be looked at without a kernel: ?view=page opens one skill, ?view=many fills both
// groups past the point where the filter appears.

const WORKSHOP = "openclaw-workshop";
const OWN = "openclaw-workspace";

function skill(name: string, title: string, description: string, source = WORKSHOP): SkillSummary {
  return { key: `${source}:${name}`, name, title, description, source };
}

const WORKSHOP_SKILLS = [
  skill(
    "expense-report-triage",
    "报销单先分流的判定顺序",
    "审批报销单、需要判断这张单子能不能直接通过时使用；先看金额与科目，再看跨月和补票。",
  ),
  skill(
    "weekly-digest-builder",
    "每周交付物摘要",
    "每周五汇总本周交付物时使用；从任务记录里取出已完成、未完成和卡住的条目。",
  ),
  skill(
    "contract-clause-diff",
    "合同条款差异对比",
    "对比两份合同文本的条款差异时使用；按条款编号对齐，标出新增、删除与改写的句子。",
  ),
  skill(
    "onboarding-checklist",
    "新成员上手清单",
    "新成员第一天要环境与权限清单时使用；按角色生成待开通项和验证步骤。",
  ),
];

const OWN_SKILLS = [
  skill(
    "changelog-from-commits",
    "从提交整理更新说明",
    "把一批提交整理成对外更新说明时使用；按变更类型分组，过滤内部提交。",
    OWN,
  ),
];

const MANY_SKILLS = [
  ...OWN_SKILLS,
  skill(
    "release-note-translate",
    "更新说明翻译",
    "把更新说明翻成另一种语言时使用；保留术语表里的译法，不动版本号。",
    OWN,
  ),
  skill(
    "meeting-minutes-split",
    "会议记录拆三段",
    "把一段会议记录拆成结论、待办和悬念时使用；每条待办都要带负责人。",
    OWN,
  ),
  skill(
    "sql-review-pass",
    "上线前查询检查",
    "上线前检查一段查询语句时使用；看索引命中、全表扫描和分页写法。",
  ),
  skill(
    "invoice-field-check",
    "发票字段齐全核对",
    "核对发票识别出来的字段是否齐全时使用；缺项按票种列出来。",
  ),
];

const SKILL_MD = `---
name: expense-report-triage
description: 审批报销单、需要判断这张单子能不能直接通过时使用。
---

# 报销单先分流的判定顺序

收到一张单子，先看金额，再看科目，最后才看附件。顺序反了，就会在明显超标的单子上反复来回。

## 判定顺序

1. 金额在标准内、科目与事由一致：直接通过。
2. 金额超标但有事前审批：通过，附审批编号。
3. 跨月单据：核对归属期间，再决定是否转下月。
4. 缺票或多票：退回补票，说明缺的是哪一张。

## 不要做的事

- 不要在缺少审批的情况下用「下不为例」放行。
- 不要把同一笔支出的两段行程拆成两张单子。`;

const SIDE_FILE = "## 标准金额\n\n- 住宿 800 元 / 晚\n- 餐补 100 元 / 天\n- 市内交通按票实报";

const firstSkill = skill(
  WORKSHOP_SKILLS[0].name,
  WORKSHOP_SKILLS[0].title ?? WORKSHOP_SKILLS[0].name,
  WORKSHOP_SKILLS[0].description,
);
const sample: SkillDocument = {
  skill: firstSkill,
  path: "SKILL.md",
  content: SKILL_MD,
  files: ["SKILL.md", "references/thresholds.md"],
  changes: [{ at: Date.now() - 172_800_000, kind: "patch", reason: "把超标判定提到前面" }],
};
const load = async (path: string) => ({
  ...sample,
  path,
  content: path === "SKILL.md" ? SKILL_MD : SIDE_FILE,
});

await bootstrapI18n("zh-CN");
applyResolvedAppearance(
  new URLSearchParams(location.search).get("theme") === "dark" ? "dark" : "light",
);
const params = new URLSearchParams(location.search);
const view = params.get("view") ?? "list";
const width = Number(params.get("width") ?? 384);
const filled = view === "many";
const empty = view === "empty";
const groups = [
  {
    key: "workshop",
    label: "系统沉淀",
    emptyHint: "系统还没有沉淀技能。",
    items: empty ? [] : [...WORKSHOP_SKILLS, ...(filled ? MANY_SKILLS.slice(3) : [])],
  },
  {
    key: "own",
    label: "主动沉淀",
    emptyHint: "这个 Bot 还没总结出自己的技能。",
    items: empty ? [] : filled ? MANY_SKILLS.slice(0, 3) : OWN_SKILLS,
  },
];

/**
 * The panel's own content: the directory, which opens one skill in place, and the padding the real
 * surface owns. `view=page` starts already drilled in so the detail layout can be shot directly.
 */
function Panel({ drilled, withFilter }: { drilled: boolean; withFilter: boolean }) {
  const [term, setTerm] = useState("");
  const [open, setOpen] = useState<SkillSummary | null>(() =>
    drilled ? (groups[0].items[0] ?? null) : null,
  );
  if (open)
    return (
      <SkillPage skill={open} onBack={() => setOpen(null)} load={load} onModify={() => undefined} />
    );
  return (
    <div className="pt-4 pb-4">
      <SkillsIndex
        groups={groups}
        onOpen={setOpen}
        {...(withFilter ? { term, onTermChange: setTerm } : {})}
      />
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <I18nProvider i18n={i18n}>
    <QueryClientProvider client={queryClient}>
      <MarkdownChrome>
        <div className="flex min-h-dvh justify-center bg-muted/30 p-8">
          <div
            className="flex h-[760px] flex-col overflow-hidden rounded-xl border border-border bg-background text-foreground"
            style={{ width }}
          >
            <PanelTabStrip
              tabs={[
                { id: "home", label: "首页", closable: false },
                { id: "skills", label: "技能", closable: true },
              ]}
              activeId="skills"
              onSelect={() => undefined}
              onClose={() => undefined}
              actions={
                <PanelActions
                  fullscreen={false}
                  onToggleFullscreen={() => undefined}
                  onCollapse={() => undefined}
                />
              }
            />
            <div className="rk-scroll min-h-0 flex-1 overflow-y-auto px-5 pb-[17px]">
              <Panel drilled={view === "page"} withFilter={filled} />
            </div>
          </div>
        </div>
      </MarkdownChrome>
    </QueryClientProvider>
  </I18nProvider>,
);
