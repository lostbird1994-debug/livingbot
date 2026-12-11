import { describe, expect, it, vi } from "vitest";

vi.mock("./local-ui-preferences", () => ({ persistLocalUiPreference: vi.fn() }));

import { persistLocalUiPreference } from "./local-ui-preferences";
import { getSharedRules, setSharedRules } from "./shared-rules";

describe("shared rules", () => {
  it("writes the edited text through to the stored preference", () => {
    setSharedRules("凭据只从钥匙串取，不在回复里复述。");
    expect(getSharedRules()).toBe("凭据只从钥匙串取，不在回复里复述。");
    expect(persistLocalUiPreference).toHaveBeenCalledWith(
      "livingbot.sharedRules",
      "凭据只从钥匙串取，不在回复里复述。",
    );
  });

  it("ignores a commit that changes nothing, so a blur does not rewrite the same text", () => {
    setSharedRules("同一条规则");
    vi.mocked(persistLocalUiPreference).mockClear();
    setSharedRules("同一条规则");
    expect(persistLocalUiPreference).not.toHaveBeenCalled();
  });
});
