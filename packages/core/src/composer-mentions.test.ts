import { describe, expect, it } from "vitest";

import {
  appendArtifactReferences,
  appendConnectorIntent,
  appendWorkspaceFileReferences,
  artifactReferenceLine,
  buildComposerMentionOptions,
  connectorIntentLine,
  mentionChipKey,
  mentionConnectorsFrom,
  partitionComposerMentions,
  resolveComposerSendPlan,
  routineScheduleSubtitle,
  stripMentionKinds,
  stripMentionToken,
  toThreadMentionPayload,
  workspaceFileReferenceLine,
} from "./composer-mentions.js";

describe("buildComposerMentionOptions", () => {
  it("lists bots groups routines connectors and everyone", () => {
    const options = buildComposerMentionOptions({
      query: "",
      includeEveryone: true,
      bots: [{ id: "b1", name: "Chief", color: "#111" }],
      groups: [{ id: "g1", name: "Planning" }],
      routines: [
        { id: "r1", name: "Daily digest", crons: ["0 9 * * 1-5"], botId: "b1", botName: "Chief" },
      ],
      connectors: [
        { id: "c1", name: "Gmail", authStatus: "connected", connectionId: "c1" },
        { id: "catalog:stripe", name: "Stripe", authStatus: "needs_auth" },
      ],
    });
    expect(options.map((option) => option.kind)).toEqual([
      "everyone",
      "bot",
      "group",
      "routine",
      "connector",
      "connector",
    ]);
    expect(options.find((option) => option.kind === "bot")?.subtitle).toBe("Bot");
    expect(options.find((option) => option.name === "Gmail")?.subtitle).toBe("Connected");
    expect(options.find((option) => option.name === "Stripe")?.subtitle).toBe("Needs auth");
    expect(options.find((option) => option.kind === "routine")?.subtitle).toMatch(/Weekdays/i);
  });

  it("disambiguates same-name routines with bot name", () => {
    const options = buildComposerMentionOptions({
      query: "daily",
      bots: [],
      groups: [],
      routines: [
        { id: "r1", name: "Daily", crons: ["0 9 * * *"], botId: "b1", botName: "Chief" },
        { id: "r2", name: "Daily", crons: ["0 10 * * *"], botId: "b2", botName: "Writer" },
      ],
      connectors: [],
    });
    expect(options).toHaveLength(2);
    expect(options[0]?.subtitle).toContain("Chief");
    expect(options[1]?.subtitle).toContain("Writer");
    expect(mentionChipKey(options[0]!)).toBe("routine:r1");
    expect(mentionChipKey(options[1]!)).toBe("routine:r2");
  });

  it("skips the current group", () => {
    const options = buildComposerMentionOptions({
      query: "",
      currentGroupId: "g1",
      bots: [],
      groups: [
        { id: "g1", name: "Here" },
        { id: "g2", name: "Elsewhere" },
      ],
      routines: [],
      connectors: [],
    });
    expect(options.map((option) => option.id)).toEqual(["g2"]);
  });

  it("filters by query before applying limit so later kinds stay reachable", () => {
    const bots = Array.from({ length: 40 }, (_, index) => ({
      id: `b${index}`,
      name: `Bot${index}`,
    }));
    const options = buildComposerMentionOptions({
      query: "gmail",
      bots,
      groups: [],
      routines: [],
      connectors: [
        { id: "c1", name: "Gmail", authStatus: "connected", connectionId: "c1" },
        { id: "c2", name: "Granola", authStatus: "needs_auth" },
      ],
      limit: 10,
    });
    expect(options.map((option) => option.name)).toEqual(["Gmail"]);
  });

  it("returns the full catalog when limit is omitted", () => {
    const bots = Array.from({ length: 80 }, (_, index) => ({
      id: `b${index}`,
      name: `Bot${index}`,
    }));
    const options = buildComposerMentionOptions({
      query: "",
      bots,
      groups: [],
      routines: [],
      connectors: [{ id: "c1", name: "Gmail", authStatus: "connected", connectionId: "c1" }],
    });
    expect(options).toHaveLength(81);
    expect(options.at(-1)?.name).toBe("Gmail");
  });
});

describe("resolveComposerSendPlan", () => {
  it("opens a chip-only @Group from a 1:1 without sending", () => {
    const plan = resolveComposerSendPlan({
      text: "@Planning",
      mentions: [{ kind: "group", id: "g1", name: "Planning" }],
      hasAttachments: false,
    });
    expect(plan.isNoOp).toBe(false);
    expect(plan.shouldSend).toBe(false);
    expect(plan.shouldOpenGroup).toBe(true);
    expect(plan.rerouteGroupId).toBe("g1");
    expect(plan.trimmed).toBe("");
  });

  it("sends leftover text into the mentioned group", () => {
    const plan = resolveComposerSendPlan({
      text: "@Planning follow up",
      mentions: [{ kind: "group", id: "g1", name: "Planning" }],
      hasAttachments: false,
    });
    expect(plan.shouldSend).toBe(true);
    expect(plan.shouldOpenGroup).toBe(true);
    expect(plan.trimmed).toBe("follow up");
  });

  it("runs routines then opens the group when both chips have no text", () => {
    const plan = resolveComposerSendPlan({
      text: "@Planning @Digest",
      mentions: [
        { kind: "group", id: "g1", name: "Planning" },
        { kind: "routine", id: "r1", name: "Digest" },
      ],
      hasAttachments: false,
    });
    expect(plan.shouldRunRoutines).toBe(true);
    expect(plan.routineIds).toEqual(["r1"]);
    expect(plan.shouldOpenGroup).toBe(true);
    expect(plan.shouldSend).toBe(false);
    expect(plan.isNoOp).toBe(false);
  });

  it("keeps the @routine token in the message bubble while still running the routine", () => {
    const plan = resolveComposerSendPlan({
      text: "@Digest 做一下统计",
      mentions: [{ kind: "routine", id: "r1", name: "Digest" }],
      hasAttachments: false,
    });
    expect(plan.shouldSend).toBe(true);
    expect(plan.shouldRunRoutines).toBe(true);
    expect(plan.routineIds).toEqual(["r1"]);
    expect(plan.trimmed).toBe("@Digest 做一下统计");
  });

  it("keeps the @connector token visible and carries the connector mention", () => {
    const plan = resolveComposerSendPlan({
      text: "@Gmail 查一下今天的邮件",
      mentions: [
        {
          kind: "connector",
          id: "c1",
          name: "Gmail",
          authStatus: "connected",
          connectionId: "c1",
        },
      ],
      hasAttachments: false,
    });
    expect(plan.shouldSend).toBe(true);
    expect(plan.trimmed).toBe("@Gmail 查一下今天的邮件");
    expect(plan.mentionPayload).toEqual([{ kind: "connector", id: "c1", name: "Gmail" }]);
  });

  it("sends a connector-only chip as a message", () => {
    const plan = resolveComposerSendPlan({
      text: "@Gmail",
      mentions: [
        {
          kind: "connector",
          id: "c1",
          name: "Gmail",
          authStatus: "connected",
          connectionId: "c1",
        },
      ],
      hasAttachments: false,
    });
    expect(plan.shouldSend).toBe(true);
    expect(plan.trimmed).toBe("@Gmail");
  });

  it("does not post a bubble for a bare @routine chip", () => {
    const plan = resolveComposerSendPlan({
      text: "@Digest",
      mentions: [{ kind: "routine", id: "r1", name: "Digest" }],
      hasAttachments: false,
    });
    expect(plan.shouldSend).toBe(false);
    expect(plan.shouldRunRoutines).toBe(true);
  });

  it("opens another group from inside a group thread", () => {
    const plan = resolveComposerSendPlan({
      text: "@Other",
      mentions: [{ kind: "group", id: "g2", name: "Other" }],
      hasAttachments: false,
    });
    expect(plan.shouldOpenGroup).toBe(true);
    expect(plan.rerouteGroupId).toBe("g2");
    expect(plan.shouldSend).toBe(false);
    expect(plan.isNoOp).toBe(false);
  });
});

describe("partition and payload", () => {
  it("partitions typed mentions", () => {
    const parts = partitionComposerMentions([
      { kind: "bot", id: "b1", name: "Chief" },
      { kind: "group", id: "g1", name: "Planning" },
      { kind: "routine", id: "r1", name: "Digest" },
      { kind: "connector", id: "c1", name: "Gmail", authStatus: "connected", connectionId: "c1" },
      { kind: "everyone", id: "everyone", name: "everyone" },
    ]);
    expect(parts.bots).toHaveLength(1);
    expect(parts.groups).toHaveLength(1);
    expect(parts.routines).toHaveLength(1);
    expect(parts.connectors).toHaveLength(1);
    expect(parts.everyone).toBe(true);
  });

  it("omits needs-auth catalog connectors from API payload", () => {
    expect(
      toThreadMentionPayload([
        { kind: "bot", id: "b1", name: "Chief" },
        {
          kind: "connector",
          id: "catalog:stripe",
          name: "Stripe",
          authStatus: "needs_auth",
        },
        {
          kind: "connector",
          id: "c1",
          name: "Gmail",
          authStatus: "connected",
          connectionId: "c1",
        },
      ]),
    ).toEqual([
      { kind: "bot", id: "b1" },
      { kind: "connector", id: "c1", name: "Gmail" },
    ]);
  });
});

describe("strip and connector intent", () => {
  it("strips selected mention kinds from prompt text", () => {
    expect(
      stripMentionKinds(
        "@Planning @Chief check this",
        [
          { kind: "group", name: "Planning" },
          { kind: "bot", name: "Chief" },
        ],
        ["group"],
      ),
    ).toBe("@Chief check this");
  });

  it("strips multi-word mention tokens", () => {
    expect(stripMentionToken("Ask @Draft team please", "Draft team")).toBe("Ask please");
  });

  it("preserves newlines when stripping mention tokens", () => {
    expect(stripMentionToken("@Planning\n\nline two", "Planning")).toBe("line two");
    expect(stripMentionToken("one\n@Planning\ntwo", "Planning")).toBe("one\n\ntwo");
  });

  it("builds connector intent lines", () => {
    expect(connectorIntentLine(["Gmail", "Stripe"])).toBe(
      "Use these connectors if relevant: Gmail, Stripe.",
    );
    expect(appendConnectorIntent("check inbox", ["Gmail"])).toBe(
      "check inbox\n\nUse these connectors if relevant: Gmail.",
    );
    expect(appendConnectorIntent("", ["Gmail"])).toBe("Use these connectors if relevant: Gmail.");
  });

  it("formats routine subtitles", () => {
    expect(routineScheduleSubtitle(["0 9 * * 1-5"])).toMatch(/Weekdays/i);
    expect(routineScheduleSubtitle(["0 9 * * 1-5"], "Chief")).toContain("Chief");
  });
});

it("searches the readable fallback when a mention name is opaque", () => {
  expect(
    buildComposerMentionOptions({
      query: "bot",
      bots: [{ id: "bot-1", name: "__TestTok1__" }],
      groups: [],
      routines: [],
      connectors: [],
    }),
  ).toEqual([{ kind: "bot", id: "bot-1", name: "Bot", subtitle: "Bot", color: undefined }]);
});

describe("workspace file references", () => {
  it("names referenced files and folders with explicit workspace paths", () => {
    const mentions = [
      { kind: "file" as const, id: "docs/plan.md", name: "docs/plan.md", fileKind: "file" as const },
      { kind: "file" as const, id: "docs", name: "docs", fileKind: "dir" as const },
    ];
    expect(workspaceFileReferenceLine(mentions)).toBe(
      'Referenced workspace paths (relative to your workspace): "docs/plan.md", "docs/".',
    );
    expect(appendWorkspaceFileReferences("summarize this", mentions)).toBe(
      'summarize this\n\nReferenced workspace paths (relative to your workspace): "docs/plan.md", "docs/".',
    );
    expect(appendWorkspaceFileReferences("", mentions)).toMatch(/^Referenced workspace paths/);
    expect(
      appendWorkspaceFileReferences("just chat", [
        { kind: "bot", id: "b1", name: "Chief" },
      ]),
    ).toBe("just chat");
  });

  it("carries file chips as mentions so the bubble can mark them", () => {
    const plan = resolveComposerSendPlan({
      text: "summarize @docs/plan.md please",
      mentions: [
        { kind: "file", id: "docs/plan.md", name: "docs/plan.md", fileKind: "file" },
      ],
      hasAttachments: false,
    });
    expect(plan.shouldSend).toBe(true);
    expect(plan.trimmed).toBe(
      'summarize @docs/plan.md please\n\nReferenced workspace paths (relative to your workspace): "docs/plan.md".',
    );
    expect(plan.mentionPayload).toEqual([
      { kind: "file", id: "docs/plan.md", name: "docs/plan.md", fileKind: "file" },
    ]);
  });

  it("partitions file and source mentions separately", () => {
    const parts = partitionComposerMentions([
      { kind: "file", id: "notes/a.txt", name: "notes/a.txt", fileKind: "file" },
      { kind: "source", id: "src_1", name: "项目笔记" },
    ]);
    expect(parts.files).toHaveLength(1);
    expect(parts.sources).toHaveLength(1);
    expect(parts.files[0]?.fileKind).toBe("file");
  });
});

describe("output references", () => {
  it("names each referenced output with its workspace path", () => {
    const mentions = [
      {
        kind: "artifact" as const,
        id: "art-1",
        name: "季度报告.pdf",
        mimeType: "application/pdf",
        workspacePath: "tasks/t1/deliveries/art-1/季度报告.pdf",
      },
      {
        kind: "artifact" as const,
        id: "art-2",
        name: "汇总.xlsx",
        mimeType: "application/vnd.ms-excel",
        workspacePath: "projects/q3/汇总.xlsx",
      },
    ];
    expect(artifactReferenceLine(mentions)).toBe(
      'Referenced outputs from 产出 (files delivered in earlier turns; paths are relative to your workspace): "季度报告.pdf" → "tasks/t1/deliveries/art-1/季度报告.pdf", "汇总.xlsx" → "projects/q3/汇总.xlsx".',
    );
    expect(appendArtifactReferences("改一下这份", mentions)).toBe(
      '改一下这份\n\nReferenced outputs from 产出 (files delivered in earlier turns; paths are relative to your workspace): "季度报告.pdf" → "tasks/t1/deliveries/art-1/季度报告.pdf", "汇总.xlsx" → "projects/q3/汇总.xlsx".',
    );
    expect(
      appendArtifactReferences("just chat", [{ kind: "bot", id: "b1", name: "Chief" }]),
    ).toBe("just chat");
  });

  it("appends output references when resolving a send and carries artifact chips as mentions", () => {
    const plan = resolveComposerSendPlan({
      text: "看看 @季度报告.pdf",
      mentions: [
        {
          kind: "artifact",
          id: "art-1",
          name: "季度报告.pdf",
          mimeType: "application/pdf",
          workspacePath: "tasks/t1/deliveries/art-1/季度报告.pdf",
        },
      ],
      hasAttachments: false,
    });
    expect(plan.shouldSend).toBe(true);
    expect(plan.trimmed).toBe(
      '看看 @季度报告.pdf\n\nReferenced outputs from 产出 (files delivered in earlier turns; paths are relative to your workspace): "季度报告.pdf" → "tasks/t1/deliveries/art-1/季度报告.pdf".',
    );
    expect(plan.mentionPayload).toEqual([
      { kind: "artifact", id: "art-1", name: "季度报告.pdf", mimeType: "application/pdf" },
    ]);
    expect(partitionComposerMentions([{ kind: "artifact", id: "art-1", name: "季度报告.pdf" }]).artifacts)
      .toHaveLength(1);
  });
});

describe("mentionConnectorsFrom", () => {
  it("lists connected apps, then catalog apps not yet covered by a connection", () => {
    const catalogItem = { connected: false, noAuth: false };
    expect(
      mentionConnectorsFrom(
        [
          { id: "c1", displayName: "Gmail", provider: "gmail", status: "connected" },
          { id: "c2", displayName: "Notion", provider: "notion", status: "revoked" },
        ],
        [
          { ...catalogItem, connectorId: "k", slug: "GMAIL", name: "Google Mail" },
          { ...catalogItem, connectorId: "k", slug: "gmail-work", name: "gmail" },
          { ...catalogItem, connectorId: "k", slug: "notion", name: "Notion" },
          { ...catalogItem, connectorId: "k", slug: "slack", name: "Slack", connected: true },
          { ...catalogItem, connectorId: "k", slug: "weather", name: "Weather", noAuth: true },
        ],
      ),
    ).toEqual([
      { id: "c1", name: "Gmail", authStatus: "connected", connectionId: "c1" },
      { id: "catalog:k:notion", name: "Notion", authStatus: "needs_auth" },
    ]);
  });
});
