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
  it("renders ten distinct characters", () => {
    const markup = COMPANION_AVATARS.map((_, index) => renderCharacter(index));
    expect(new Set(markup).size).toBe(10);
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

  it("marks a one-off happy mood on the root so the celebration pose plays", () => {
    expect(renderCharacter(0)).not.toContain('data-mood="happy"');
    const html = renderToString(
      <CompanionAvatar
        character={COMPANION_AVATARS[0]!}
        color={color}
        identity={companionAvatarSampleIdentity(0)}
        size={48}
        isWorking={false}
        mood="happy"
      />,
    );
    expect(html).toContain('data-mood="happy"');
    expect(html).toContain('data-state="happy"');
  });

  it("derives the avatar state from legacy props and lets an explicit state win", () => {
    expect(renderCharacter(3, false)).toContain('data-state="idle"');
    expect(renderCharacter(3, true)).toContain('data-state="thinking"');
    const html = renderToString(
      <CompanionAvatar
        character={COMPANION_AVATARS[3]!}
        color={color}
        identity={companionAvatarSampleIdentity(3)}
        size={48}
        isWorking
        mood="happy"
        state="sleeping"
      />,
    );
    expect(html).toContain('data-state="sleeping"');
  });

  it("gives the pelican its own pose for every state", () => {
    const markup = (
      ["idle", "listening", "thinking", "speaking", "sleeping", "happy"] as const
    ).map((state) =>
      renderToString(
        <CompanionAvatar
          character={COMPANION_AVATARS[3]!}
          color={color}
          identity={companionAvatarSampleIdentity(3)}
          size={48}
          isWorking={false}
          state={state}
        />,
      ),
    );
    for (const [index, html] of markup.entries()) {
      expect(html).toContain(
        `data-state="${["idle", "listening", "thinking", "speaking", "sleeping", "happy"][index]}"`,
      );
    }
    const pelican = markup[0]!;
    expect(pelican).toContain("lbc-jaw");
    expect(pelican).toContain("lbc-eyes-closed");
    expect(pelican).toContain("lbc-zzz");
    expect(pelican).toContain("lbc-hear");
    expect(pelican).toContain("lbc-talk");
  });

  it("gives the other nine characters the parts their state poses drive", () => {
    const ids = ["cat", "pumpkin", "owl", "rabbit", "frog", "fox", "mickey", "pierrot", "dino"];
    for (const id of ids) {
      const index = COMPANION_AVATARS.findIndex((character) => character.id === id);
      expect(index, id).toBeGreaterThanOrEqual(0);
      const html = renderCharacter(index);
      expect(html).toContain(`data-character="${id}"`);
      for (const part of ["lbc-jaw", "lbc-zzz", "lbc-hear", "lbc-talk"]) {
        expect(html, `${id} is missing ${part}`).toContain(part);
      }
      if (id === "pumpkin") {
        // 南瓜灯不换眼睛，而是整张脸换成瞌睡脸
        expect(html).toContain("lbc-jack-face-sleep");
      } else {
        expect(html, `${id} is missing lbc-eyes-closed`).toContain("lbc-eyes-closed");
      }
    }
    const fox = renderCharacter(COMPANION_AVATARS.findIndex((c) => c.id === "fox"));
    expect(fox).toContain("lbc-ear-l");
    expect(fox).toContain("lbc-ear-r");
  });
});
