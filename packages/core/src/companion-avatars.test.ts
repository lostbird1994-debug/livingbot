import { describe, expect, it } from "vitest";
import {
  COMPANION_AVATAR_COUNT,
  COMPANION_AVATARS,
  companionAvatarAt,
  companionAvatarFor,
  companionAvatarIndex,
  companionAvatarSampleIdentity,
} from "./companion-avatars.js";

describe("companion avatars", () => {
  it("defines a cast of sixteen distinct animals with their own tint", () => {
    expect(COMPANION_AVATARS).toHaveLength(16);
    expect(COMPANION_AVATAR_COUNT).toBe(16);
    expect(new Set(COMPANION_AVATARS.map((character) => character.id)).size).toBe(16);
    expect(new Set(COMPANION_AVATARS.map((character) => character.tint)).size).toBe(16);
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
    expect(companionAvatarAt(-1)).toBe(COMPANION_AVATARS[15]);
    expect(companionAvatarAt(16)).toBe(COMPANION_AVATARS[0]);
    expect(companionAvatarAt(17)).toBe(COMPANION_AVATARS[1]);
  });

  it("finds a stable sample identity for every character", () => {
    for (let index = 0; index < COMPANION_AVATAR_COUNT; index += 1) {
      const identity = companionAvatarSampleIdentity(index);
      expect(companionAvatarIndex(identity)).toBe(index);
      expect(companionAvatarSampleIdentity(index)).toBe(identity);
    }
  });
});
