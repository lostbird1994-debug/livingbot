import { Switch, ToggleGroup, ToggleGroupItem } from "@livingbot/ui-web";
import { useId } from "react";
import { SettingsGroup, SettingsRow } from "../components/SettingsRows";
import type { MotionArc, MotionSpeed } from "../lib/motion-preference";
import {
  PEER_FLIGHT_BASE_MS,
  setMotionArc,
  setMotionEnabled,
  setMotionSoundEnabled,
  setMotionSpeed,
  setMotionTrailVisible,
  useMotionPreference,
} from "../lib/motion-preference";

const SPEEDS: readonly (readonly [MotionSpeed, string])[] = [
  ["slow", "慢"],
  ["normal", "标准"],
  ["fast", "快"],
];

const ARCS: readonly (readonly [MotionArc, string])[] = [
  ["low", "低"],
  ["normal", "标准"],
  ["high", "高"],
];

const HINT: Record<MotionSpeed, string> = {
  slow: "去程约 6 秒，回信约 7.2 秒",
  normal: `去程约 ${PEER_FLIGHT_BASE_MS.send / 1000} 秒，回信约 ${PEER_FLIGHT_BASE_MS.reply / 1000} 秒`,
  fast: "去程约 2.4 秒，回信约 2.9 秒",
};

/** Global motion preferences: the master switch, flight speed, arc height and trail. */
export function MotionSettings() {
  const motion = useMotionPreference();
  const speedLabelId = useId();
  const arcLabelId = useId();
  const trailId = useId();
  const soundId = useId();
  return (
    <div className="settings-overview" data-testid="motion-settings">
      <SettingsGroup title="动效">
        <SettingsRow
          label="界面动效"
          description="Bot 之间传信时，信封从请求卡片沿弧线飞到左侧对方，回信再飞回来。关闭后不再播放这些动画。"
          control={
            <Switch
              aria-label="界面动效"
              data-testid="motion-enabled"
              checked={motion.enabled}
              onCheckedChange={(checked) => setMotionEnabled(checked)}
            />
          }
        />
        <SettingsRow
          label={<span id={speedLabelId}>飞行速度</span>}
          description={HINT[motion.speed]}
          control={
            <ToggleGroup
              aria-labelledby={speedLabelId}
              data-testid="motion-speed"
              value={[motion.speed]}
              onValueChange={([next]) => {
                if (next) setMotionSpeed(next as MotionSpeed);
              }}
              spacing={1}
              className="grid min-w-0 grid-cols-3 rounded-lg bg-muted p-1"
            >
              {SPEEDS.map(([value, label]) => (
                <ToggleGroupItem
                  key={value}
                  value={value}
                  disabled={!motion.enabled}
                  data-testid={`motion-speed-${value}`}
                  className="text-[13px] aria-pressed:bg-background aria-pressed:shadow-sm"
                >
                  {label}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          }
        />
        <SettingsRow
          label={<span id={arcLabelId}>弧线高度</span>}
          description="信封飞过窗口时的拱起程度。"
          control={
            <ToggleGroup
              aria-labelledby={arcLabelId}
              data-testid="motion-arc"
              value={[motion.arc]}
              onValueChange={([next]) => {
                if (next) setMotionArc(next as MotionArc);
              }}
              spacing={1}
              className="grid min-w-0 grid-cols-3 rounded-lg bg-muted p-1"
            >
              {ARCS.map(([value, label]) => (
                <ToggleGroupItem
                  key={value}
                  value={value}
                  disabled={!motion.enabled}
                  data-testid={`motion-arc-${value}`}
                  className="text-[13px] aria-pressed:bg-background aria-pressed:shadow-sm"
                >
                  {label}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          }
        />
        <SettingsRow
          label={
            <label htmlFor={trailId} className="cursor-pointer">
              飞行轨迹线
            </label>
          }
          description="飞行时在身后画出一条淡淡的弧线；关闭后只看到信封。"
          control={
            <Switch
              id={trailId}
              aria-label="飞行轨迹线"
              data-testid="motion-trail"
              disabled={!motion.enabled}
              checked={motion.trail}
              onCheckedChange={(checked) => setMotionTrailVisible(checked)}
            />
          }
        />
        <SettingsRow
          label={
            <label htmlFor={soundId} className="cursor-pointer">
              提示音
            </label>
          }
          description="发信时轻轻响一声上行音，回信时响一声下行音；多封信依次飞，每封都会响。"
          control={
            <Switch
              id={soundId}
              aria-label="提示音"
              data-testid="motion-sound"
              disabled={!motion.enabled}
              checked={motion.sound}
              onCheckedChange={(checked) => setMotionSoundEnabled(checked)}
            />
          }
        />
      </SettingsGroup>
    </div>
  );
}
