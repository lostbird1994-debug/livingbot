import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { WorkbenchStore } from "./store.ts";
import {
  GUIDANCE_VERSION,
  createFingerprintSource,
  readPrimaryModel,
  saveRunFingerprint,
  skillsHashFor,
} from "./run-fingerprint.ts";

test("skillsHash changes when a Bot skill file changes and handles missing directories", () => {
  const root = mkdtempSync(join(tmpdir(), "livingbot-fp-"));
  try {
    assert.equal(skillsHashFor(root, "atlas"), "no-skills");
    mkdirSync(join(root, "atlas", "skills", "export"), { recursive: true });
    writeFileSync(join(root, "atlas", "skills", "export", "SKILL.md"), "first version");
    const first = skillsHashFor(root, "atlas");
    assert.notEqual(first, "no-skills");
    writeFileSync(join(root, "atlas", "skills", "export", "SKILL.md"), "second version");
    const second = skillsHashFor(root, "atlas");
    assert.notEqual(first, second);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("readPrimaryModel reads the kernel config and degrades to unknown", () => {
  const root = mkdtempSync(join(tmpdir(), "livingbot-model-"));
  try {
    const configPath = join(root, "kernel-config.json");
    assert.equal(readPrimaryModel(configPath), "unknown");
    writeFileSync(
      configPath,
      JSON.stringify({ agents: { defaults: { model: { primary: "claude-sonnet" } } } }),
    );
    assert.equal(readPrimaryModel(configPath), "claude-sonnet");
    writeFileSync(configPath, JSON.stringify({ agents: { defaults: { model: "gpt-x" } } }));
    assert.equal(readPrimaryModel(configPath), "gpt-x");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("fingerprint source captures prompt, guidance, skills and model and saves once per run", () => {
  const store = new WorkbenchStore(":memory:");
  const root = mkdtempSync(join(tmpdir(), "livingbot-fp-source-"));
  try {
    const bot = store.createBot({ name: "Atlas", agentId: "atlas" });
    const conversation = store.privateConversation(bot.id);
    mkdirSync(join(root, "atlas", "skills", "pdf"), { recursive: true });
    writeFileSync(join(root, "atlas", "skills", "pdf", "SKILL.md"), "pdf rules");
    const promptPath = join(root, "prompt.mjs");
    writeFileSync(promptPath, "export const PROMPT = 'v1';");
    const configPath = join(root, "kernel-config.json");
    writeFileSync(configPath, JSON.stringify({ agents: { defaults: { model: "m-1" } } }));
    store.put("settings", { id: "preferences", "livingbot.sharedRules": "be brief" });
    const task = {
      id: "task-1",
      botId: bot.id,
      conversationId: conversation.id,
      reportConversationId: conversation.id,
      title: "t",
      status: "running" as const,
      createdAt: 1,
      updatedAt: 2,
    };
    const source = createFingerprintSource({
      store,
      workspacesRoot: root,
      configPath,
      systemPromptPaths: [promptPath],
    });
    const versions = source(task);
    assert.equal(versions.model, "m-1");
    assert.notEqual(versions.systemPromptVersion, "unavailable");
    assert.notEqual(versions.skillsHash, "no-skills");
    const saved = saveRunFingerprint(store, { runId: "run-1", task, versions, createdAt: 5 });
    assert.equal(saved.runId, "run-1");
    assert.equal(saved.systemPromptVersion, versions.systemPromptVersion);
    assert.match(saved.guidanceVersion, /^[0-9a-f]{16}$/);
    const again = saveRunFingerprint(store, {
      runId: "run-1",
      task,
      versions: { ...versions, model: "changed" },
    });
    assert.equal(again.model, "m-1");
    assert.ok(GUIDANCE_VERSION.length > 0);
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});
