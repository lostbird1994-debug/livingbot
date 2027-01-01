import {
  ACTIVE_RUN_STATUSES,
  COMPANION_AVATARS,
  companionAvatarAt,
  companionAvatarFor,
} from "@livingbot/core";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  BOT_AVATAR_COLORS,
  BotAvatar,
  BotShapePreview,
  DEFAULT_BOT_AVATAR_COLOR,
  defaultBotAvatarValue,
  parseBotAvatar,
  resolvePersonaColorDef,
} from "./bot-avatar.js";

describe("BotAvatar", () => {
  it.each([...ACTIVE_RUN_STATUSES])("marks active run status %s as working", (status) => {
    const html = renderToString(<BotAvatar color="#3B82F6" status={status} />);
    expect(html).toContain("<svg");
    expect(html).toContain('data-working="true"');
  });

  it("keeps working attribute false when idle", () => {
    const html = renderToString(<BotAvatar color="#F59E0B" status="idle" />);
    expect(html).toContain('data-working="false"');
  });

  it("renders distinct characters for distinct bot identities", () => {
    const maya = renderToString(<BotAvatar color={DEFAULT_BOT_AVATAR_COLOR} identity="maya" />);
    const github = renderToString(<BotAvatar color={DEFAULT_BOT_AVATAR_COLOR} identity="github" />);
    expect(maya).not.toEqual(github);
  });

  it("parses a pinned companion character from its stable code", () => {
    const rabbit = COMPANION_AVATARS.find((character) => character.id === "rabbit")!;
    const parsed = parseBotAvatar(`${DEFAULT_BOT_AVATAR_COLOR}::mate_${rabbit.code}`);
    expect(parsed.color).toBe(DEFAULT_BOT_AVATAR_COLOR);
    expect(parsed.companionCode).toBe(rabbit.code);
    expect(parsed.isImage).toBe(false);
  });

  it("ignores malformed, retired, or out-of-range pin codes and keeps the colour", () => {
    for (const suffix of ["mate_-1", "mate_3junk", "mate_", "mate_4", "mate_19"]) {
      const parsed = parseBotAvatar(`${DEFAULT_BOT_AVATAR_COLOR}::${suffix}`);
      expect(parsed.color).toBe(DEFAULT_BOT_AVATAR_COLOR);
      expect(parsed.companionCode).toBeUndefined();
      expect(parsed.isImage).toBe(false);
    }
  });

  it("treats retired studio-shape values as a plain color with the bot's own character", () => {
    const parsed = parseBotAvatar(`${DEFAULT_BOT_AVATAR_COLOR}::shape_3`);
    expect(parsed.color).toBe(DEFAULT_BOT_AVATAR_COLOR);
    expect(parsed.companionCode).toBeUndefined();
    expect(parsed.isImage).toBe(false);
  });

  it("resolves explicit colors", () => {
    expect(resolvePersonaColorDef("bot", "#10B981").hex.toLowerCase()).toBe("#10b981");
    expect(resolvePersonaColorDef("bot", "#fff").hex).toBe("#fff");
    expect(BOT_AVATAR_COLORS.length).toBeGreaterThan(0);
  });

  it("falls back to the identity palette for invalid custom hex", () => {
    expect(resolvePersonaColorDef("bot", "#zzzzzz")).toEqual(resolvePersonaColorDef("bot"));
    expect(resolvePersonaColorDef("bot", "#ggg")).toEqual(resolvePersonaColorDef("bot"));
  });

  it("renders uploaded images without the character svg", () => {
    const html = renderToString(
      <BotAvatar color="data:image/png;base64,abc" identity="maya" size={32} />,
    );
    expect(html).toContain("<img");
    expect(html).not.toContain("<path");
    expect(html).not.toContain("livingbot-companion-avatar");
  });

  it("keeps a working photo ring outside the clipped image and uses the status token", () => {
    const html = renderToString(
      <BotAvatar color="data:image/png;base64,abc" identity="maya" size={32} status="running" />,
    );
    expect(html).toContain('class="livingbot-bot-avatar relative shrink-0 select-none"');
    expect(html).toContain("livingbot-bot-avatar-picture");
    expect(html).toContain("livingbot-bot-avatar-ring-working");
    expect(html).toContain("stroke-status-working");
    expect(html).toContain('data-working="true"');
    expect(html.indexOf("livingbot-bot-avatar-picture")).toBeLessThan(
      html.indexOf("livingbot-bot-avatar-ring"),
    );
  });

  it("keeps idle photo avatars ring-free", () => {
    const html = renderToString(
      <BotAvatar color="data:image/png;base64,abc" identity="maya" size={32} status="idle" />,
    );
    expect(html).toContain("livingbot-bot-avatar-picture");
    expect(html).toContain('data-working="false"');
    expect(html).not.toContain("livingbot-bot-avatar-ring");
  });

  it("does not treat arbitrary http(s) color values as remote images", () => {
    const parsed = parseBotAvatar("https://evil.example/track.png");
    expect(parsed.isImage).toBe(false);
    expect(parsed.imageUrl).toBeUndefined();
    const html = renderToString(
      <BotAvatar color="https://evil.example/track.png" identity="maya" size={32} />,
    );
    expect(html).not.toContain("<img");
    expect(html).not.toContain("evil.example");
  });

  it("restores a plain color that shows the bot's own companion character", () => {
    const rabbit = COMPANION_AVATARS.find((character) => character.id === "rabbit")!;
    expect(defaultBotAvatarValue(`${DEFAULT_BOT_AVATAR_COLOR}::mate_${rabbit.code}`)).toBe(
      DEFAULT_BOT_AVATAR_COLOR,
    );
    expect(defaultBotAvatarValue(`${DEFAULT_BOT_AVATAR_COLOR}::shape_3`)).toBe(
      DEFAULT_BOT_AVATAR_COLOR,
    );
    expect(defaultBotAvatarValue("#abc::mate_2")).toBe("#abc");
    expect(defaultBotAvatarValue("#fff")).toBe("#fff");
    expect(defaultBotAvatarValue("data:image/png;base64,abc")).toBe(DEFAULT_BOT_AVATAR_COLOR);
    expect(defaultBotAvatarValue("#zzzzzz::mate_1")).toBe(DEFAULT_BOT_AVATAR_COLOR);
    expect(defaultBotAvatarValue("")).toBe(DEFAULT_BOT_AVATAR_COLOR);

    const restored = renderToString(
      <BotAvatar
        color={defaultBotAvatarValue(`${DEFAULT_BOT_AVATAR_COLOR}::mate_${rabbit.code}`)}
        identity="maya"
      />,
    );
    const pinned = renderToString(
      <BotAvatar color={`${DEFAULT_BOT_AVATAR_COLOR}::mate_${rabbit.code}`} identity="maya" />,
    );
    expect(restored).toContain(`data-character="${companionAvatarFor("maya").id}"`);
    expect(pinned).toContain(`data-character="${rabbit.id}"`);
  });

  it("exposes the character picker name and pressed state", () => {
    const html = renderToString(
      <BotShapePreview characterIndex={2} color="#8B5CF6" selected onClick={() => undefined} />,
    );
    expect(html).toContain(`aria-label="${companionAvatarAt(2).name}"`);
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain("focus-visible:ring-2");
    expect(html).toContain(`data-character="${companionAvatarAt(2).id}"`);
  });

  it("previews the identity's own character when no character index is given", () => {
    const html = renderToString(
      <BotShapePreview identity="maya" label="Shape 1" color="#8B5CF6" selected={false} />,
    );
    expect(html).toContain('aria-label="Shape 1"');
    expect(html).toContain(`data-character="${companionAvatarFor("maya").id}"`);
  });

  it("shows the working think dots only while a turn runs", () => {
    const idle = renderToString(<BotAvatar color="#8B5CF6" status="idle" />);
    const working = renderToString(<BotAvatar color="#8B5CF6" status="running" />);
    expect(idle).toContain('data-working="false"');
    expect(working).toContain('data-working="true"');
    expect(working).toContain("lbc-think");
    expect(working).toContain("livingbot-companion-avatar");
  });

  it("draws every plain-colour bot with the companion body", () => {
    const html = renderToString(<BotAvatar color={DEFAULT_BOT_AVATAR_COLOR} identity="maya" />);
    expect(html).toContain("livingbot-organic-avatar");
    expect(html).toContain("livingbot-companion-avatar");
    expect(html).not.toContain("bot-character-eyes");
  });

  it("keeps uploaded images", () => {
    const html = renderToString(<BotAvatar color="data:image/png;base64,abc" identity="maya" />);
    expect(html).toContain("<img");
    expect(html).not.toContain("livingbot-organic-avatar");
  });

  it("ignores avatarSet: every stored bot gets a companion animal", () => {
    const html = renderToString(
      <BotAvatar color="#8B5CF6" identity="maya" avatarSet="livingbot" />,
    );
    expect(html).toContain("livingbot-companion-avatar");
    expect(html).not.toContain("livingbot-logo-avatar");
  });

  it("wears the resolved palette hex when the custom color is invalid", () => {
    const fallback = resolvePersonaColorDef("maya", "#zzzzzz");
    const html = renderToString(<BotAvatar color="#zzzzzz" identity="maya" />);
    expect(html).toContain("livingbot-organic-avatar");
    expect(html).toContain(`--lbc-accent:${fallback.hex}`);
    expect(html).not.toContain("#zzzzzz");
  });

  it("gives a bot a stable companion character derived from its identity", () => {
    const html = renderToString(<BotAvatar color={DEFAULT_BOT_AVATAR_COLOR} identity="maya" />);
    const match = html.match(/data-character="([a-z]+)"/);
    expect(match).not.toBeNull();
    expect(renderToString(<BotAvatar color={DEFAULT_BOT_AVATAR_COLOR} identity="maya" />)).toBe(
      html,
    );
  });

  it("marks only page-sized photo avatars as the hero tier", () => {
    const hero = renderToString(
      <BotAvatar color="data:image/png;base64,abc" identity="maya" size={72} status="running" />,
    );
    expect(hero).toContain('data-tier="hero"');
    expect(hero).toContain("livingbot-bot-avatar-ripple");

    const roster = renderToString(
      <BotAvatar color="data:image/png;base64,abc" identity="maya" size={38} status="running" />,
    );
    expect(roster).not.toContain("data-tier");
    expect(roster).not.toContain("livingbot-bot-avatar-ripple");
  });
});
