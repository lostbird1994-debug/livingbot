import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BUILTIN_AGENT_SKILLS, RAKAZO_DOCS_URLS } from "./builtin-skills.js";

const repoFile = (path: string) => new URL(`../../../${path}`, import.meta.url);
describe("LivingBot skill", () => {
  it("links only to docs that exist in this repo", () => {
    const skill = BUILTIN_AGENT_SKILLS.find((s) => s.name === "LivingBot")!;
    const urls = [...skill.content.matchAll(/https?:\/\/\S+/g)].map((match) => match[0]);
    expect(urls).toEqual(RAKAZO_DOCS_URLS);
    for (const url of urls) {
      const slug =
        /^https:\/\/raw\.githubusercontent\.com\/lostbird1994-debug\/livingbot\/main\/docs\/([\w-]+)\.md$/.exec(
          url,
        )?.[1];
      if (!slug) continue;
      expect(existsSync(repoFile(`docs/${slug}.md`)), url).toBe(true);
    }
  });
});
