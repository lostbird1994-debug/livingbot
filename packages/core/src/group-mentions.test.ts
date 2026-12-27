import { describe, expect, it } from "vitest";
import {
  excerptAroundMention,
  hasMentionToken,
  inferHandoffTargetBotId,
  inferHandoffTargetName,
  memberName,
  replyMentions,
  resolveGroupTargetBotIds,
  resolveGroupTargets,
} from "./group-mentions.js";

const members = [
  { id: "a", name: "BotA" },
  { id: "b", name: "BotB" },
  { id: "c", name: "Writer" },
];

describe("hasMentionToken", () => {
  it("requires a boundary after the complete member name", () => {
    expect(hasMentionToken("Ask @Ann to review", "Ann")).toBe(true);
    expect(hasMentionToken("Ask @Ann, then continue", "Ann")).toBe(true);
    expect(hasMentionToken("Ask @Anna to review", "Ann")).toBe(false);
    expect(hasMentionToken("name@Ann", "Ann")).toBe(false);
    expect(hasMentionToken("contact@everyone", "everyone")).toBe(false);
  });

  it("supports multi-word and Unicode member names", () => {
    expect(hasMentionToken("Ask @Research Writer and @Éditeur", "Research Writer")).toBe(true);
    expect(hasMentionToken("Ask @Research Writer and @Éditeur", "Éditeur")).toBe(true);
  });
});

describe("resolveGroupTargetBotIds", () => {
  it("returns mentioned bots from text", () => {
    expect(
      resolveGroupTargetBotIds({
        text: "@BotA gather sources. @BotB summarize.",
        members,
      }),
    ).toEqual(["a", "b"]);
  });

  it("returns all members for @everyone", () => {
    expect(
      resolveGroupTargetBotIds({
        text: "@everyone please review",
        members,
      }),
    ).toEqual(["a", "b", "c"]);
  });

  it("merges explicit mentions", () => {
    expect(
      resolveGroupTargetBotIds({
        text: "hello",
        members,
        explicitMentions: ["b"],
      }),
    ).toEqual(["b"]);
  });

  it.each([undefined, ["review"]])(
    "prefers the complete multi-word name with explicit mentions %j",
    (explicitMentions) => {
      expect(
        resolveGroupTargetBotIds({
          text: "@Design Review please review",
          members: [
            { id: "design", name: "Design" },
            { id: "review", name: "Design Review" },
          ],
          explicitMentions,
        }),
      ).toEqual(["review"]);
    },
  );

  it.each([undefined, ["helper"]])(
    "does not broadcast a longer member name with explicit mentions %j",
    (explicitMentions) => {
      expect(
        resolveGroupTargetBotIds({
          text: "@EVERYONE Helper please review",
          members: [...members, { id: "helper", name: "Everyone Helper" }],
          explicitMentions,
        }),
      ).toEqual(["helper"]);
    },
  );

  it.each(["@Design and @Design Review", "@Design Review and @Design"])(
    "keeps separately written prefix mentions in %s",
    (text) => {
      expect(
        resolveGroupTargetBotIds({
          text,
          members: [
            { id: "design", name: "Design" },
            { id: "review", name: "Design Review" },
          ],
        }),
      ).toEqual(["design", "review"]);
    },
  );

  it("keeps an explicit prefix bot alongside a longer text mention", () => {
    expect(
      resolveGroupTargetBotIds({
        text: "@Design Review please review",
        members: [
          { id: "design", name: "Design" },
          { id: "review", name: "Design Review" },
        ],
        explicitMentions: ["design"],
      }),
    ).toEqual(["design", "review"]);
  });

  it.each(["@Everyone Helper and @everyone", "@everyone and @Everyone Helper"])(
    "keeps an actual broadcast in %s",
    (text) => {
      const roster = [...members, { id: "helper", name: "Everyone Helper" }];
      expect(resolveGroupTargetBotIds({ text, members: roster })).toEqual([
        "a",
        "b",
        "c",
        "helper",
      ]);
    },
  );

  it("matches literal punctuation and Unicode names without overlapping prefixes", () => {
    expect(
      resolveGroupTargetBotIds({
        text: "(@design.review), @ÉQUIPE (UX) and @ſupport team.",
        members: [
          { id: "default", name: "Default" },
          { id: "design", name: "Design" },
          { id: "review", name: "Design.Review" },
          { id: "equipe", name: "Équipe" },
          { id: "ux", name: " Équipe (UX) " },
          { id: "support", name: "Support Team" },
        ],
      }),
    ).toEqual(["review", "ux", "support"]);
  });

  it("keeps all members with the same complete name", () => {
    expect(
      resolveGroupTargetBotIds({
        text: "@Design Review",
        members: [
          { id: "design", name: "Design" },
          { id: "review1", name: " Design Review " },
          { id: "review2", name: "design review" },
          { id: "blank", name: " " },
        ],
      }),
    ).toEqual(["review1", "review2"]);
  });

  it.each([
    ["@Équipe (UX)@Writer please review", ["ux", "writer"]],
    ["@Équipe (UX)@everyone please review", ["default", "ux", "writer"]],
  ])("keeps adjacent mentions in %s", (text, expected) => {
    expect(
      resolveGroupTargetBotIds({
        text,
        members: [
          { id: "default", name: "Default" },
          { id: "ux", name: "Équipe (UX)" },
          { id: "writer", name: "Writer" },
        ],
      }),
    ).toEqual(expected);
  });

  it("preserves reserved everyone precedence over an identically named member", () => {
    expect(
      resolveGroupTargetBotIds({
        text: "@everyone",
        members: [...members, { id: "everyone", name: "Everyone" }],
      }),
    ).toEqual(["a", "b", "c", "everyone"]);
  });

  it("ignores embedded and incomplete tokens before falling back", () => {
    expect(
      resolveGroupTargetBotIds({
        text: "contact@everyone name@Writer @Writer-more @Writer2",
        members,
      }),
    ).toEqual(["a"]);
    expect(resolveGroupTargetBotIds({ text: "@everyone", members: [] })).toEqual([]);
  });

  it("matches multi-word and Unicode names without prefix collisions", () => {
    const namedMembers = [
      { id: "research", name: "Research Writer" },
      { id: "edit", name: "Éditeur" },
      { id: "ann", name: "Ann" },
      { id: "anna", name: "Anna" },
    ];
    expect(
      resolveGroupTargetBotIds({
        text: "@Research Writer compare this with @Éditeur and @Anna.",
        members: namedMembers,
      }),
    ).toEqual(["research", "edit", "anna"]);
  });

  it("ignores explicit mentions for bots that are not group members", () => {
    expect(
      resolveGroupTargetBotIds({
        text: "hello",
        members,
        explicitMentions: ["b", "outsider"],
      }),
    ).toEqual(["b"]);
  });

  it("picks the first member when unmentioned", () => {
    expect(
      resolveGroupTargetBotIds({
        text: "hello team",
        members,
      }),
    ).toEqual(["a"]);
  });
});

describe("inferHandoffTargetName", () => {
  it("picks Writer when BotA is also mentioned", () => {
    expect(inferHandoffTargetName("@BotA hand this to Writer for the draft")).toBe("Writer");
  });
});

describe("inferHandoffTargetBotId", () => {
  it("recognizes hand this to Writer", () => {
    expect(inferHandoffTargetBotId("hand this to Writer for the draft", members)).toBe("c");
  });

  it("recognizes @Writer take the draft", () => {
    expect(inferHandoffTargetBotId("@Writer take the draft", members)).toBe("c");
  });

  it("resolves Writer from mixed mention prompt", () => {
    expect(inferHandoffTargetBotId("@BotA hand this to Writer for the draft", members)).toBe("c");
  });

  it("resolves multi-word handoff targets", () => {
    expect(
      inferHandoffTargetBotId("hand this to Research Writer for the draft", [
        ...members,
        { id: "research", name: "Research Writer" },
      ]),
    ).toBe("research");
  });
});

describe("memberName", () => {
  it("finds a member's roster name by bot id", () => {
    const members = [{ botId: "b1", name: "Chief" }];
    expect(memberName(members, "b1")).toBe("Chief");
    expect(memberName(members, "b2")).toBeUndefined();
    expect(memberName(members, undefined)).toBeUndefined();
    expect(memberName(undefined, "b1")).toBeUndefined();
  });
});


describe("resolveGroupTargets", () => {
  it("wakes only the members the message names, and nobody when none is named", () => {
    expect(resolveGroupTargets({ text: "@BotB 看一下", members })).toEqual({ botIds: ["b"], everyone: false });
    expect(resolveGroupTargets({ text: "大家好", members }).botIds).toEqual([]);
    expect(resolveGroupTargets({ text: "", members }).botIds).toEqual([]);
  });

  it("reads Bot tokens so a renamed Bot still resolves by id", () => {
    expect(
      resolveGroupTargets({
        text: "请 [Bot: 旧名字](bot:c) 看一下",
        members,
      }),
    ).toEqual({ botIds: ["c"], everyone: false });
  });

  it("expands @everyone from text or a picker chip", () => {
    expect(resolveGroupTargets({ text: "@everyone 开会", members })).toEqual({
      botIds: ["a", "b", "c"],
      everyone: true,
    });
    expect(
      resolveGroupTargets({ text: "开会", members, mentions: [{ kind: "everyone" }] }),
    ).toEqual({ botIds: ["a", "b", "c"], everyone: true });
  });

  it("merges picker chips, text mentions and ignores non-members", () => {
    expect(
      resolveGroupTargets({
        text: "@BotA 和 @BotB",
        members,
        mentions: [
          { kind: "bot", id: "a" },
          { kind: "bot", id: "outsider" },
          "c",
        ],
      }).botIds.sort(),
    ).toEqual(["a", "b", "c"]);
  });

  it("ignores @ mentions inside fenced code, inline code, quotes and file paths", () => {
    const text = [
      "```",
      "@BotA in fenced code",
      "```",
      "`@BotB` inline",
      "> @Writer quoted",
      "@src/app.ts path",
      "@BotA please",
    ].join("\n");
    expect(resolveGroupTargets({ text, members }).botIds).toEqual(["a"]);
  });
});

describe("replyMentions", () => {
  it("hands off only to other members named in prose, never to self or @everyone", () => {
    expect(
      replyMentions({ text: "@BotA @BotB take this, @everyone see notes", members, fromBotId: "a" }),
    ).toEqual(["b"]);
    expect(replyMentions({ text: "Done, nothing to hand over.", members, fromBotId: "a" })).toEqual([]);
    expect(replyMentions({ text: "```\n@Writer\n```", members, fromBotId: "a" })).toEqual([]);
  });

  it("matches multi-word and Unicode names with token boundaries", () => {
    expect(
      replyMentions({
        text: "@Design Review 请看一下，转给 @Éditeur。",
        members: [
          { id: "design", name: "Design" },
          { id: "review", name: "Design Review" },
          { id: "edit", name: "Éditeur" },
        ],
        fromBotId: "design",
      }),
    ).toEqual(["review", "edit"]);
  });
});

describe("excerptAroundMention", () => {
  it("keeps short replies whole and keeps the long one around the mentioned sentence", () => {
    expect(excerptAroundMention("  hello  ", "Web", 1200)).toBe("hello");
    const long = `${"甲".repeat(600)}\n\n给 @Web 的重点：看这里。\n\n${"乙".repeat(600)}`;
    const excerpt = excerptAroundMention(long, "Web", 300);
    expect(excerpt).toContain("@Web 的重点");
    expect(excerpt.length).toBeLessThanOrEqual(300);
  });
});
