import { MEMORY_REVISION_CONFLICT_ERROR } from "@livingbot/adapter-kit";
import { isScratchpadStatus, listScratchpadItems, mapScratchpadItem } from "@livingbot/adapters";
import { isDeletableMemoryDocument } from "@livingbot/contracts";
import { findSpaceMemoryConfig, IsolationError } from "@livingbot/db";
import { ORPCError } from "@orpc/server";
import { loadedBotContext } from "../loaded-context.js";
import { memoryOrganizationDiary } from "../memory-organization-diary.js";
import {
  listMemoryOrganizers,
  selectSharedMemoryOrganizer,
} from "../memory-organization-settings.js";
import {
  disconnectMemoryProvider,
  persistMemoryProviderConfig,
  serializeSpaceMemoryConfig,
  updateMemoryProviderDefaultScope,
} from "../memory-provider-config.js";
import type { RouterContext } from "./context.js";

export function memoryRoutes(ctx: RouterContext) {
  const { deps, repos, taughtSkills, agentSkills, authed } = ctx;
  const liveDocuments = async (
    actor: { spaceId: string; userId: string },
    input: { botId?: string; scope?: "bot" | "user" },
    signal?: AbortSignal,
  ) => {
    const bots =
      input.scope === "user"
        ? []
        : await deps.prisma.bot.findMany({
            where: {
              spaceId: actor.spaceId,
              userId: actor.userId,
              ...(input.botId ? { id: input.botId } : {}),
            },
            select: { id: true },
          });
    if (input.botId && input.scope !== "user" && !bots.length) throw new IsolationError();
    const scopes = [
      ...bots.map((bot) => ({ scope: "bot" as const, botId: bot.id })),
      ...((!input.botId || input.scope === "user") && input.scope !== "bot"
        ? [{ scope: "user" as const, botId: undefined }]
        : []),
    ];
    const snapshots = await Promise.all(
      scopes.map(async (request) => {
        const snapshot = await deps.memory.read(request, {
          ...actor,
          signal: signal ?? new AbortController().signal,
          operationId: "memory-list",
          traceId: "memory-list",
        });
        return snapshot.documents.map((doc) => ({
          ...doc,
          scope: request.scope,
          botId: request.botId ?? null,
          updatedAt: doc.updatedAt ?? new Date().toISOString(),
        }));
      }),
    );
    return snapshots.flat();
  };
  return {
    memory: {
      updateContextDocument: authed.memory.updateContextDocument.handler(
        async ({ context, input }) => {
          if (!deps.botWorkspace?.updateDocument)
            throw new ORPCError("BAD_REQUEST", {
              message: "Native context editing is unavailable",
            });
          try {
            await deps.botWorkspace.updateDocument(context.actor, input);
          } catch (error) {
            if (error instanceof Error && error.message === MEMORY_REVISION_CONFLICT_ERROR)
              throw new ORPCError("CONFLICT", {
                message: "文档已在其他位置修改，请重新读取后再保存。",
              });
            throw error;
          }
          return { ok: true as const };
        },
      ),
      loadedContext: authed.memory.loadedContext.handler(async ({ context, input }) =>
        loadedBotContext(deps, context.actor, input.botId, context.signal),
      ),
      organizers: authed.memory.organizers.handler(async ({ context }) =>
        listMemoryOrganizers(deps.prisma, context.actor),
      ),
      setSharedOrganizer: authed.memory.setSharedOrganizer.handler(async ({ context, input }) =>
        selectSharedMemoryOrganizer(deps.prisma, context.actor, input.routineId),
      ),
      organizationDiary: authed.memory.organizationDiary.handler(async ({ context, input }) =>
        memoryOrganizationDiary(deps.prisma, context.actor, input.routineId, input.before),
      ),
      list: authed.memory.list.handler(async ({ context, input }) => {
        if (deps.memory.describe().id === "openclaw-workspace")
          return liveDocuments(context.actor, input, context.signal);
        const docs = await deps.prisma.memoryDocument.findMany({
          where: {
            spaceId: context.actor.spaceId,
            userId: context.actor.userId,
            ...(input.botId ? { botId: input.botId } : {}),
            ...(input.scope ? { scope: input.scope } : {}),
          },
        });
        return docs.map((doc) => ({
          id: doc.id,
          scope: doc.scope as "bot" | "user",
          botId: doc.botId,
          path: doc.path,
          content: doc.content,
          revision: doc.revision,
          updatedAt: doc.updatedAt.toISOString(),
        }));
      }),
      update: authed.memory.update.handler(async ({ context, input }) => {
        const doc = await deps.prisma.memoryDocument.findFirst({
          where: {
            id: input.documentId,
            spaceId: context.actor.spaceId,
            userId: context.actor.userId,
          },
        });
        if (!doc) throw new IsolationError();
        const updated = await deps.memory
          .commit(
            {
              scope: doc.scope as "bot" | "user",
              botId: doc.botId ?? undefined,
              path: doc.path,
              content: input.content,
              expectedRevision: input.expectedRevision,
            },
            {
              operationId: "mem",
              traceId: "mem",
              spaceId: context.actor.spaceId,
              userId: context.actor.userId,
              signal: new AbortController().signal,
            },
          )
          .catch((error: unknown) => {
            if (error instanceof Error && error.message === MEMORY_REVISION_CONFLICT_ERROR) {
              throw new ORPCError("CONFLICT", { message: error.message });
            }
            throw error;
          });
        return {
          id: updated.id,
          scope: doc.scope as "bot" | "user",
          botId: doc.botId,
          path: updated.path,
          content: updated.content,
          revision: updated.revision,
          updatedAt: new Date().toISOString(),
        };
      }),
      revisions: authed.memory.revisions.handler(async ({ context, input }) => {
        const doc = await deps.prisma.memoryDocument.findFirst({
          where: {
            id: input.documentId,
            spaceId: context.actor.spaceId,
            userId: context.actor.userId,
          },
          select: { id: true },
        });
        if (!doc) throw new IsolationError();
        const rows = await deps.prisma.memoryRevision.findMany({
          where: { documentId: doc.id },
          orderBy: { revision: "desc" },
          select: { revision: true, content: true, createdAt: true },
        });
        return rows.map((row) => ({
          revision: row.revision,
          chars: Array.from(row.content).length,
          createdAt: row.createdAt.toISOString(),
        }));
      }),
      revision: authed.memory.revision.handler(async ({ context, input }) => {
        const doc = await deps.prisma.memoryDocument.findFirst({
          where: {
            id: input.documentId,
            spaceId: context.actor.spaceId,
            userId: context.actor.userId,
          },
          select: { id: true },
        });
        if (!doc) throw new IsolationError();
        const target = await deps.prisma.memoryRevision.findFirst({
          where: { documentId: doc.id, revision: input.revision },
        });
        if (!target) throw new ORPCError("NOT_FOUND", { message: "That revision is gone." });
        return { revision: target.revision, content: target.content };
      }),
      restore: authed.memory.restore.handler(async ({ context, input }) => {
        const doc = await deps.prisma.memoryDocument.findFirst({
          where: {
            id: input.documentId,
            spaceId: context.actor.spaceId,
            userId: context.actor.userId,
          },
        });
        if (!doc) throw new IsolationError();
        if (doc.revision !== input.expectedRevision) {
          throw new ORPCError("CONFLICT", { message: MEMORY_REVISION_CONFLICT_ERROR });
        }
        const target = await deps.prisma.memoryRevision.findFirst({
          where: { documentId: doc.id, revision: input.revision },
        });
        if (!target) throw new ORPCError("NOT_FOUND", { message: "That revision is gone." });
        // Restoring is itself a write: the old text becomes the newest revision, so the
        // history stays append-only and an undo can be undone.
        const restored = await deps.memory
          .commit(
            {
              scope: doc.scope as "bot" | "user",
              botId: doc.botId ?? undefined,
              path: doc.path,
              content: target.content,
              expectedRevision: input.expectedRevision,
            },
            {
              operationId: "mem",
              traceId: "mem",
              spaceId: context.actor.spaceId,
              userId: context.actor.userId,
              signal: new AbortController().signal,
            },
          )
          .catch((error: unknown) => {
            if (error instanceof Error && error.message === MEMORY_REVISION_CONFLICT_ERROR) {
              throw new ORPCError("CONFLICT", { message: error.message });
            }
            throw error;
          });
        return {
          id: restored.id,
          scope: doc.scope as "bot" | "user",
          botId: doc.botId,
          path: restored.path,
          content: restored.content,
          revision: restored.revision,
          updatedAt: new Date().toISOString(),
        };
      }),
      remove: authed.memory.remove.handler(async ({ context, input }) => {
        const doc = await deps.prisma.memoryDocument.findFirst({
          where: {
            id: input.documentId,
            spaceId: context.actor.spaceId,
            userId: context.actor.userId,
          },
        });
        if (!doc) throw new IsolationError();
        if (!isDeletableMemoryDocument(doc.path)) {
          throw new ORPCError("BAD_REQUEST", {
            message: `${doc.path} cannot be deleted; edit its content instead.`,
          });
        }
        await deps.memory.remove(
          {
            id: doc.id,
            scope: doc.scope as "bot" | "user",
            botId: doc.botId ?? undefined,
            path: doc.path,
          },
          {
            operationId: "mem",
            traceId: "mem",
            spaceId: context.actor.spaceId,
            userId: context.actor.userId,
            signal: new AbortController().signal,
          },
        );
        return { ok: true as const };
      }),
      exportMarkdown: authed.memory.exportMarkdown.handler(async ({ context, input }) => {
        if (deps.memory.describe().id === "openclaw-workspace") {
          const docs = await liveDocuments(context.actor, input, context.signal);
          return docs.map((doc) => `# ${doc.path}\n\n${doc.content}`).join("\n\n");
        }
        const docs = await deps.prisma.memoryDocument.findMany({
          where: {
            spaceId: context.actor.spaceId,
            userId: context.actor.userId,
            ...(input.botId ? { botId: input.botId } : {}),
          },
        });
        return docs.map((d) => `# ${d.path}\n\n${d.content}`).join("\n\n");
      }),
      providerConfig: authed.memory.providerConfig.handler(async ({ context }) => {
        const config = await findSpaceMemoryConfig(deps.prisma, context.actor.spaceId);
        return config ? serializeSpaceMemoryConfig(config) : null;
      }),
      connectProvider: authed.memory.connectProvider.handler(async ({ context, input }) =>
        persistMemoryProviderConfig(deps, context.actor, input),
      ),
      setDefaultScope: authed.memory.setDefaultScope.handler(async ({ context, input }) =>
        updateMemoryProviderDefaultScope(deps, context.actor, input.defaultMemoryScope),
      ),
      disconnectProvider: authed.memory.disconnectProvider.handler(async ({ context }) =>
        disconnectMemoryProvider(deps, context.actor),
      ),
    },
    scratchpad: {
      list: authed.scratchpad.list.handler(async ({ context, input }) => {
        await repos.getBot(context.actor, input.botId);
        return listScratchpadItems(
          { prisma: deps.prisma },
          {
            spaceId: context.actor.spaceId,
            botId: input.botId,
            status: input.status,
            includeDone: input.includeDone ?? false,
          },
        );
      }),
      create: authed.scratchpad.create.handler(async ({ context, input }) => {
        await repos.getBot(context.actor, input.botId);
        const row = await deps.prisma.scratchpadItem.create({
          data: {
            spaceId: context.actor.spaceId,
            botId: input.botId,
            userId: context.actor.userId,
            title: input.title.trim(),
            status: input.status,
            notes: input.notes.trim(),
          },
        });
        return mapScratchpadItem(row);
      }),
      update: authed.scratchpad.update.handler(async ({ context, input }) => {
        const existing = await deps.prisma.scratchpadItem.findFirst({
          where: {
            id: input.itemId,
            spaceId: context.actor.spaceId,
            userId: context.actor.userId,
          },
        });
        if (!existing) throw new IsolationError();
        if (input.status !== undefined && !isScratchpadStatus(input.status)) {
          throw new ORPCError("BAD_REQUEST", { message: "Invalid scratchpad status." });
        }
        const row = await deps.prisma.scratchpadItem.update({
          where: { id: existing.id },
          data: {
            ...(input.title !== undefined ? { title: input.title.trim() } : {}),
            ...(input.status !== undefined ? { status: input.status } : {}),
            ...(input.notes !== undefined ? { notes: input.notes.trim() } : {}),
          },
        });
        return mapScratchpadItem(row);
      }),
      remove: authed.scratchpad.remove.handler(async ({ context, input }) => {
        const existing = await deps.prisma.scratchpadItem.findFirst({
          where: {
            id: input.itemId,
            spaceId: context.actor.spaceId,
            userId: context.actor.userId,
          },
        });
        if (!existing) throw new IsolationError();
        await deps.prisma.scratchpadItem.delete({ where: { id: existing.id } });
        return { ok: true as const };
      }),
    },
    skills: {
      list: authed.skills.list.handler(async ({ context, input }) => {
        await repos.getBot(context.actor, input.botId);
        return taughtSkills.list(context.actor, input.botId);
      }),
      get: authed.skills.get.handler(async ({ context, input }) =>
        taughtSkills.get(context.actor, input.skillId),
      ),
      start: authed.skills.start.handler(async ({ context, input }) => {
        await repos.getBot(context.actor, input.botId);
        return taughtSkills.start(context.actor, input.botId, input.goal);
      }),
      appendEvent: authed.skills.appendEvent.handler(async ({ context, input }) =>
        taughtSkills.appendEvent(context.actor, input.skillId, input.event),
      ),
      snapshot: authed.skills.snapshot.handler(async ({ context, input }) =>
        taughtSkills.snapshot(context.actor, input.skillId),
      ),
      stop: authed.skills.stop.handler(async ({ context, input }) =>
        taughtSkills.stop(context.actor, input.skillId),
      ),
      updateDraft: authed.skills.updateDraft.handler(async ({ context, input }) =>
        taughtSkills.updateDraft(context.actor, input.skillId, {
          name: input.name,
          playbook: input.playbook,
        }),
      ),
      save: authed.skills.save.handler(async ({ context, input }) =>
        taughtSkills.save(context.actor, input.skillId, input.name),
      ),
      testRun: authed.skills.testRun.handler(async ({ context, input }) =>
        taughtSkills.testRun(context.actor, input.skillId, input.prompt),
      ),
      remove: authed.skills.remove.handler(async ({ context, input }) =>
        taughtSkills.remove(context.actor, input.skillId),
      ),
    },
    agentSkills: {
      list: authed.agentSkills.list.handler(async ({ context }) => agentSkills.list(context.actor)),
      get: authed.agentSkills.get.handler(async ({ context, input }) =>
        agentSkills.get(context.actor, input),
      ),
      create: authed.agentSkills.create.handler(async ({ context, input }) =>
        agentSkills.create(context.actor, input),
      ),
      update: authed.agentSkills.update.handler(async ({ context, input }) =>
        agentSkills.update(context.actor, input),
      ),
      remove: authed.agentSkills.remove.handler(async ({ context, input }) =>
        agentSkills.remove(context.actor, input.skillId),
      ),
    },
  };
}
