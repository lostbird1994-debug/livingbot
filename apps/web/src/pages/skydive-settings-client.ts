import type {
  SkydiveAsrMode,
  SkydiveSettingsView,
} from "../../../../apps/workbench/src/skydive-settings.ts";
import type {
  SkydivePermissionsView,
  SkydiveSettingsPane,
} from "../../../../apps/workbench/src/skydive-permissions.ts";
import { nativeModelRequest } from "./model-settings/native-model-settings-api";

export type { SkydiveAsrMode, SkydiveSettingsView };
export type { SkydivePermissionsView, SkydiveSettingsPane };

export const DEFAULT_ASR_ENDPOINT = "https://api.siliconflow.cn/v1/audio/transcriptions";
export const DEFAULT_ASR_MODEL = "FunAudioLLM/SenseVoiceSmall";
export const BAILIAN_DEFAULT_ENDPOINT = "https://dashscope.aliyuncs.com";

export function errorText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/** Backend routes over MiniSkydive's own store, shared with the companion app's settings window. */
export const skySettingsApi = {
  read(scanAdb = false): Promise<SkydiveSettingsView> {
    return nativeModelRequest<SkydiveSettingsView>(
      `/api/skydive/settings${scanAdb ? "?scan=1" : ""}`,
    );
  },
  update(input: Record<string, unknown>): Promise<SkydiveSettingsView> {
    return nativeModelRequest<SkydiveSettingsView>("/api/skydive/settings", {
      method: "POST",
      body: input,
    });
  },
  probeAsr(input: {
    mode: SkydiveAsrMode;
    endpoint: string;
    apiKey?: string;
  }): Promise<{ models: string[] }> {
    return nativeModelRequest<{ models: string[] }>("/api/skydive/settings/probe-asr", {
      method: "POST",
      body: input,
    });
  },
  permissions(fresh = false): Promise<SkydivePermissionsView> {
    return nativeModelRequest<SkydivePermissionsView>(
      `/api/skydive/permissions${fresh ? "?fresh=1" : ""}`,
    );
  },
  requestPermission(kind: "accessibility" | "screenRecording"): Promise<{ ok: boolean }> {
    return nativeModelRequest<{ ok: boolean }>("/api/skydive/permissions/request", {
      method: "POST",
      body: { kind },
    });
  },
  openSettingsPane(kind: SkydiveSettingsPane): Promise<{ ok: boolean }> {
    return nativeModelRequest<{ ok: boolean }>("/api/skydive/permissions/open", {
      method: "POST",
      body: { kind },
    });
  },
  openApp(): Promise<{ ok?: boolean }> {
    return nativeModelRequest<{ ok?: boolean }>("/api/skydive/open", { method: "POST" });
  },
};
