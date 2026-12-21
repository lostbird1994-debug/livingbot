import { desktopBridge } from "./desktop";

/**
 * What tool output or a reply says when macOS refused a capability because the app lacks the
 * grant. Tools started by the app run as the app, so the refusal is about it.
 */
const ACCESSIBILITY_REFUSALS = [
  /accessibility permission is not granted/i,
  /\bAXIsProcessTrusted\b/,
  /辅助功能权限/,
];

const SCREEN_RECORDING_REFUSALS = [
  /screen recording permission/i,
  /screen recording access/i,
  /screen capture permission/i,
  /录屏权限/,
  /屏幕录制权限/,
];

/** One failed turn can report a refusal several times; the system dialog only needs one. */
const ASK_COOLDOWN_MS = 60_000;
const lastAskedAt = {
  accessibility: Number.NEGATIVE_INFINITY,
  screen: Number.NEGATIVE_INFINITY,
};

function textOf(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return "";
  }
}

/** Whether a tool result or reply reports that macOS refused control for lack of Accessibility. */
export function reportsMissingAccessibility(value: unknown): boolean {
  const text = textOf(value);
  return ACCESSIBILITY_REFUSALS.some((pattern) => pattern.test(text));
}

/** Whether a tool result or reply reports that macOS refused capture for lack of Screen Recording. */
export function reportsMissingScreenRecording(value: unknown): boolean {
  const text = textOf(value);
  return SCREEN_RECORDING_REFUSALS.some((pattern) => pattern.test(text));
}

async function askOnce(kind: keyof typeof lastAskedAt, request: () => Promise<boolean>) {
  const now = Date.now();
  if (now - lastAskedAt[kind] < ASK_COOLDOWN_MS) return false;
  lastAskedAt[kind] = now;
  try {
    return await request();
  } catch {
    return false;
  }
}

/**
 * macOS shows its permission dialogs only when the app asks, and a tool server the app
 * starts cannot ask on the app's behalf. So when a reply reports a refusal, the page asks
 * the shell once, raising the system's own dialog on the way to the right switch.
 */
export async function askForDesktopPermissionAfterFailure(value: unknown): Promise<boolean> {
  const desktop = desktopBridge();
  const permissions = desktop?.permissions;
  if (desktop?.platform !== "darwin" || !permissions) return false;
  let granted = false;
  if (reportsMissingAccessibility(value)) {
    granted = (await askOnce("accessibility", () => permissions.requestAccessibility())) || granted;
  }
  const requestScreen = permissions.requestScreenRecording;
  if (requestScreen && reportsMissingScreenRecording(value)) {
    granted = (await askOnce("screen", () => requestScreen())) || granted;
  }
  return granted;
}
