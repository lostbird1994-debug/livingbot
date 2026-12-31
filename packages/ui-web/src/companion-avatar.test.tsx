import { COMPANION_AVATARS, companionAvatarSampleIdentity } from "@livingbot/core";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CompanionAvatar } from "./companion-avatar.js";

const color = "#8B5CF6";

function renderCharacter(index: number, isWorking = false) {
  return renderToString(
    <CompanionAvatar
      character={COMPANION_AVATARS[index]!}
      color={color}
      identity={companionAvatarSampleIdentity(index)}
      size={48}
      isWorking={isWorking}
    />,
  );
}

describe("CompanionAvatar", () => {
  it("renders sixteen distinct characters", () => {
    const markup = COMPANION_AVATARS.map((_, index) => renderCharacter(index));
    expect(new Set(markup).size).toBe(16);
    for (const [index, html] of markup.entries()) {
      expect(html).toContain(`data-character="${COMPANION_AVATARS[index]!.id}"`);
      expect(html).toContain("livingbot-organic-avatar");
      expect(html).toContain("livingbot-companion-avatar");
      expect(html).not.toContain("lbc-stage");
      expect(html).not.toContain("lbc-ground");
    }
  });

  it("keeps the shared organic root while marking its own character", () => {
    const html = renderCharacter(0);
    expect(html).toContain("livingbot-organic-avatar livingbot-companion-avatar");
    expect(html).toContain('viewBox="0 0 220 220"');
  });

  it("marks working state on the root for the think dots", () => {
    expect(renderCharacter(3, false)).toContain('data-working="false"');
    expect(renderCharacter(3, true)).toContain('data-working="true"');
  });

  it("wears the bot colour on the blush and celebration effects", () => {
    const html = renderCharacter(5);
    expect(html).toContain("--lbc-accent:#8B5CF6");
    expect(html).toContain('class="lbc-accent"');
  });
});
