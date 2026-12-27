import type { ApprovalMode, ActionAutoReviewSettings } from "@livingbot/contracts";
import { ToggleGroup, ToggleGroupItem } from "@livingbot/ui-web";
import { useQuery } from "@tanstack/react-query";
import { SettingsGroup, SettingsRow } from "../components/SettingsRows";
import {
  clearLayerSetting,
  readGroupSetting,
  useLayeredSettingsRevision,
  writeLayerSetting,
} from "../lib/layered-settings";
import { useSpaceQueries } from "../lib/query";

const segmented = "rounded-lg bg-muted p-1";
const segment = "h-7 px-3 text-[13px] aria-pressed:bg-background aria-pressed:shadow-sm";

const MODES: Array<{ value: ApprovalMode | "follow"; label: string }> = [
  { value: "follow", label: "跟随全局" },
  { value: "ask", label: "询问我" },
  { value: "auto", label: "自动审核" },
  { value: "never", label: "不询问" },
];

/**
 * Command approval mode for one group. Bots in the group use it unless the group follows
 * the account-wide mode.
 */
export function GroupApprovalSettings({ spaceId }: { spaceId: string }) {
  useLayeredSettingsRevision();
  const queries = useSpaceQueries();
  const globalQuery = useQuery(
    queries.autoReview.get.queryOptions({ input: { scope: "account" } }),
  );
  const globalMode =
    (globalQuery.data as ActionAutoReviewSettings | null | undefined)?.mode ?? "ask";
  const override = readGroupSetting<ApprovalMode>(spaceId, "approvalMode");
  const globalLabel =
    MODES.find((item) => item.value === globalMode)?.label ?? globalMode;

  return (
    <div className="space-y-4" data-testid="group-approval-settings">
      <p className="px-1 text-[13px] text-muted-foreground">
        这一组 Bot 执行本机命令时的审批方式。没改就跟随全局；单独设置后只对这一组生效。
      </p>
      <SettingsGroup>
        <SettingsRow
          label={<span className="text-[14px] text-foreground">命令审批</span>}
          description={
            override
              ? `已单独设置，只对这个分组生效。全局当前是「${globalLabel}」。`
              : `跟随全局（${globalLabel}）。`
          }
          control={
            <ToggleGroup
              aria-label="命令审批"
              data-testid="group-approval-mode"
              value={[override ?? "follow"]}
              onValueChange={([next]) => {
                if (!next) return;
                if (next === "follow") clearLayerSetting({ kind: "group", spaceId }, "approvalMode");
                else
                  writeLayerSetting(
                    { kind: "group", spaceId },
                    "approvalMode",
                    next as ApprovalMode,
                  );
              }}
              spacing={1}
              className={segmented}
            >
              {MODES.map((mode) => (
                <ToggleGroupItem key={mode.value} value={mode.value} className={segment}>
                  {mode.label}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          }
        />
      </SettingsGroup>
      <p className="px-1 text-xs text-muted-foreground">
        网页操作、发送消息和直接编辑文件不由此开关统一审批；已授权的命令在各分组间共用。
      </p>
    </div>
  );
}
