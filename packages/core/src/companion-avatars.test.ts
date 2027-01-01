import { describe, expect, it } from "vitest";
import {
  COMPANION_AVATAR_COUNT,
  COMPANION_AVATAR_DISPLAY_ORDER,
  COMPANION_AVATARS,
  companionAvatarAt,
  companionAvatarFor,
  companionAvatarForCode,
  companionAvatarIndex,
  companionAvatarSampleIdentity,
  companionAvatarsInDisplayOrder,
} from "./companion-avatars.js";

describe("companion avatars", () => {
  it("defines a cast of ten distinct characters with their own tint", () => {
    expect(COMPANION_AVATARS).toHaveLength(10);
    expect(COMPANION_AVATAR_COUNT).toBe(10);
    expect(new Set(COMPANION_AVATARS.map((character) => character.id)).size).toBe(10);
    expect(new Set(COMPANION_AVATARS.map((character) => character.tint)).size).toBe(10);
    for (const character of COMPANION_AVATARS) {
      expect(character.name.length).toBeGreaterThan(0);
      expect(character.species.length).toBeGreaterThan(0);
      expect(character.trait.length).toBeGreaterThan(0);
      expect(character.tint).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  it("maps an identity onto a stable character", () => {
    for (const identity of ["maya", "github", "cmh2x9k0a0000abcd1234efgh", "Chief"]) {
      const index = companionAvatarIndex(identity);
      expect(index).toBeGreaterThanOrEqual(0);
      expect(index).toBeLessThan(COMPANION_AVATAR_COUNT);
      expect(companionAvatarIndex(identity)).toBe(index);
      expect(companionAvatarFor(identity)).toBe(COMPANION_AVATARS[index]);
    }
  });

  it("spreads identities across several characters", () => {
    const characters = new Set(
      Array.from({ length: 64 }, (_, index) => companionAvatarFor(`bot-${index}`).id),
    );
    expect(characters.size).toBeGreaterThan(4);
  });

  it("wraps out-of-range character indexes", () => {
    expect(companionAvatarAt(-1)).toBe(COMPANION_AVATARS[9]);
    expect(companionAvatarAt(10)).toBe(COMPANION_AVATARS[0]);
    expect(companionAvatarAt(11)).toBe(COMPANION_AVATARS[1]);
  });

  it("keeps display order purely visual while pins use stable codes", () => {
    const display = companionAvatarsInDisplayOrder();
    expect(display.map((character) => character.id)).toEqual([...COMPANION_AVATAR_DISPLAY_ORDER]);
    expect(display).toHaveLength(COMPANION_AVATAR_COUNT);
    for (const character of COMPANION_AVATARS) {
      expect(companionAvatarForCode(character.code)).toBe(character);
    }
    expect(companionAvatarForCode(0)?.id).toBe("cat");
    expect(companionAvatarForCode(10)?.id).toBe("mickey");
    expect(companionAvatarForCode(13)?.id).toBe("pierrot");
    expect(companionAvatarForCode(15)?.id).toBe("dino");
    expect(companionAvatarForCode(4)).toBeUndefined();
    // Every identity resolves the same character no matter what display order the picker uses.
    for (const identity of ["maya", "github", "Chief", "bot-7"]) {
      expect(companionAvatarFor(identity).id).toBe(
        COMPANION_AVATARS[companionAvatarIndex(identity)]!.id,
      );
    }
  });

  it("finds a stable sample identity for every character", () => {
    for (let index = 0; index < COMPANION_AVATAR_COUNT; index += 1) {
      const identity = companionAvatarSampleIdentity(index);
      expect(companionAvatarIndex(identity)).toBe(index);
      expect(companionAvatarSampleIdentity(index)).toBe(identity);
    }
  });
});
