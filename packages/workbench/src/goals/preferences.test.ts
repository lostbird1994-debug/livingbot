import assert from "node:assert/strict";
import test from "node:test";
import type { ApprovalPreference, GoalDecision } from "../contracts.ts";
import {
  PREFERENCE_MAX_ITEMS,
  canSummarizePreferences,
  dedupePreferences,
  looksLikeAuthorization,
  preferenceHintText,
  validatePreferenceDraft,
  validatePreferenceDrafts,
} from "./preferences.ts";

function decision(id: string): GoalDecision {
  return {
    id,
    goalId: "g1",
    subject: "action",
    subjectId: `a-${id}`,
    action: "reject",
    snapshot: {},
    at: 1,
  };
}

function preference(id: string, overrides: Partial<ApprovalPreference> = {}): ApprovalPreference {
  return {
    id,
    text: "不希望改动下载目录里的旧文件",
    scope: "delete",
    evidenceDecisionIds: ["d1", "d2"],
    status: "active",
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

test("summarizing waits for at least five decisions", () => {
  assert.equal(canSummarizePreferences([]), false);
  assert.equal(canSummarizePreferences([1, 2, 3, 4].map((n) => decision(`d${n}`))), false);
  assert.equal(canSummarizePreferences([1, 2, 3, 4, 5].map((n) => decision(`d${n}`))), true);
});

test("authorization-style wording is refused, descriptive wording passes", () => {
  assert.equal(looksLikeAuthorization("以后这类删除不必问我"), true);
  assert.equal(looksLikeAuthorization("这类操作可以自动批准"), true);
  assert.equal(looksLikeAuthorization("我一般不希望改动旧文件"), false);

  const known = new Set(["d1", "d2", "d3"]);
  const refused = validatePreferenceDraft(
    { text: "以后删除不必问我", scope: "delete", evidenceDecisionIds: ["d1", "d2"] },
    known,
  );
  assert.equal(refused.ok, false);
  assert.ok(refused.issues.some((issue) => issue.code === "authorization_phrase"));

  const accepted = validatePreferenceDraft(
    { text: "我倾向于先看备份再删旧文件", scope: "delete", evidenceDecisionIds: ["d1", "d2"] },
    known,
  );
  assert.equal(accepted.ok, true);
});

test("a draft needs two known decisions as evidence", () => {
  const known = new Set(["d1", "d2"]);
  const one = validatePreferenceDraft(
    { text: "偏向保守预算", scope: "budget", evidenceDecisionIds: ["d1"] },
    known,
  );
  assert.ok(one.issues.some((issue) => issue.code === "evidence_too_few"));

  const unknown = validatePreferenceDraft(
    { text: "偏向保守预算", scope: "budget", evidenceDecisionIds: ["d1", "missing"] },
    known,
  );
  assert.ok(unknown.issues.some((issue) => issue.code === "evidence_unknown"));
});

test("validatePreferenceDrafts keeps good drafts, rejects only the bad ones, caps the count", () => {
  const known = new Set(Array.from({ length: 20 }, (_, i) => `d${i}`));
  const drafts = [
    { text: "偏向保守预算", scope: "budget" as const, evidenceDecisionIds: ["d0", "d1"] },
    { text: "以后不用问我", scope: "delete" as const, evidenceDecisionIds: ["d0", "d1"] },
    { text: "删除前喜欢先看清单", scope: "delete" as const, evidenceDecisionIds: ["d2", "d3"] },
  ];
  const review = validatePreferenceDrafts(drafts, known);
  assert.equal(review.ok, false);
  assert.equal(review.accepted.length, 2);
  assert.equal(review.rejected.length, 1);
  assert.equal(review.rejected[0]!.index, 1);

  const many = Array.from({ length: PREFERENCE_MAX_ITEMS + 3 }, (_, i) => ({
    text: `倾向 ${i}`,
    scope: "general" as const,
    evidenceDecisionIds: ["d0", "d1"],
  }));
  const capped = validatePreferenceDrafts(many, known);
  assert.equal(capped.accepted.length, PREFERENCE_MAX_ITEMS);
  assert.equal(capped.rejected.length, 3);
  assert.ok(capped.rejected.every((item) => item.issues.some((issue) => issue.code === "too_many")));
});

test("hint text lists only active preferences and disappears when the switch is off", () => {
  const list = [
    preference("p1"),
    preference("p2", { text: "预算宁保守勿超支", status: "hidden" }),
    preference("p3", { text: "偏好先备份", status: "deleted" }),
  ];
  assert.equal(preferenceHintText(list), "- 不希望改动下载目录里的旧文件");
  assert.equal(preferenceHintText(list, { enabled: false }), "");
  assert.equal(preferenceHintText([]), "");
});

test("dedupe drops case/whitespace repeats and keeps the first", () => {
  const out = dedupePreferences([
    { text: "预算 宁保守勿超支" },
    { text: "预算  宁保守勿超支" },
    { text: "偏好先备份" },
  ]);
  assert.deepEqual(out.map((item) => item.text), ["预算 宁保守勿超支", "偏好先备份"]);
});
