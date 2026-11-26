import { Trans, useLingui } from "@lingui/react/macro";
import type { Bot } from "@livingbot/contracts";
import { Button, SectionHeading, Spinner } from "@livingbot/ui-web";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, RotateCw } from "lucide-react";
import type { ReactNode } from "react";
import { useSpaceQueries } from "../lib/query";
import { errorText } from "../lib/user-error";
import { BotRoleCardEditor } from "./BotRoleCardEditor";
import { KnowledgeSection, LoadedMemoryEditor } from "./KnowledgeSection";
import { contextDocumentLabel, NativeContextDocument } from "./NativeContextDocument";

const characters = (text: string) => Array.from(text).length;
const textClass =
  "mt-3 max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-muted/50 p-3 font-mono text-xs leading-relaxed";

function Content({
  title,
  detail,
  children,
}: {
  title: ReactNode;
  detail?: ReactNode;
  children: ReactNode;
}) {
  return (
    <details className="group/context-document rounded-xl border border-border/70 bg-card px-4 py-3 shadow-xs">
      <summary className="flex cursor-pointer list-none items-start gap-2 text-sm font-medium leading-relaxed text-foreground [&::-webkit-details-marker]:hidden">
        <ChevronRight
          aria-hidden="true"
          className="mt-1 size-3.5 shrink-0 transition-transform group-open/context-document:rotate-90"
        />
        <span className="min-w-0 flex-1 break-words">{title}</span>
        {detail ? (
          <span className="pt-0.5 text-xs font-normal text-muted-foreground">{detail}</span>
        ) : null}
      </summary>
      {children}
    </details>
  );
}

/** Current private-chat inputs, with exact memory excerpts supplied by the executor's renderer. */
export function LoadedContextPanel({
  botId,
  active = true,
  bot,
  publicProfile,
  spaceName,
}: {
  botId: string;
  active?: boolean;
  bot?: Bot;
  publicProfile?: ReactNode;
  spaceName?: string;
}) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const query = useQuery({
    ...queries.memory.loadedContext.queryOptions({ input: { botId } }),
    refetchOnMount: "always",
    enabled: active,
  });
  const data = query.data;
  if (!data && query.isPending) return <Spinner aria-label={t`Loading context…`} />;
  if (!data && query.isError)
    return (
      <div role="alert" className="space-y-3">
        <p className="text-sm text-destructive">{errorText(query.error)}</p>
        <Button variant="outline" size="sm" onClick={() => void query.refetch()}>
          <Trans>Retry</Trans>
        </Button>
      </div>
    );
  if (!data) return null;
  if (data.nativeContext) {
    const native = data.nativeContext;
    const fixed = native.fixedContext;
    const total = fixed?.alwaysLoadedChars;
    return (
      <div className="space-y-5" data-testid="loaded-context-panel">
        <div className="flex items-center justify-between gap-2">
          <div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              {fixed
                ? `当前配置下每轮常驻系统提示 · ${total?.toLocaleString()} 字符`
                : `工作区文档预览 · ${native.documents
                    .reduce((sum, doc) => sum + doc.shownChars, 0)
                    .toLocaleString()} 字符`}
            </p>
            {fixed ? (
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                技能目录和工作区文档已包含在系统提示中；工具清单、对话内容和附件不计入此数。
              </p>
            ) : null}
          </div>
          <Button
            variant="ghost"
            size="icon-sm"
            disabled={query.isFetching}
            aria-label={t`Refresh loaded context`}
            onClick={() => void query.refetch()}
          >
            <RotateCw className="size-4" />
          </Button>
        </div>
        {query.isError ? (
          <p role="alert" className="text-xs text-destructive">
            刷新失败，当前显示上次预览。
          </p>
        ) : null}
        {fixed ? (
          <section className="space-y-2">
            <SectionHeading variant="label">运行时常驻上下文</SectionHeading>
            <Content
              title="技能目录（系统提示内含）"
              detail={`${fixed.skillsPrompt.length.toLocaleString()} 字符`}
            >
              <pre className={textClass}>{fixed.skillsPrompt || "暂无技能目录"}</pre>
            </Content>
            <Content
              title="完整系统提示"
              detail={`${fixed.systemPrompt.length.toLocaleString()} 字符`}
            >
              <pre className={textClass}>{fixed.systemPrompt}</pre>
            </Content>
            <Content
              title="预览中的工具定义（未计入常驻提示）"
              detail={`${fixed.toolDefinitionsChars.toLocaleString()} 字符，紧凑格式`}
            >
              <pre className={textClass}>{fixed.tools}</pre>
            </Content>
            {fixed.prependContext ? (
              <Content title="本次预览前置上下文（不保证每轮相同）">
                <pre className={textClass}>{fixed.prependContext}</pre>
              </Content>
            ) : null}
            {fixed.appendContext ? (
              <Content title="本次预览追加上下文（不保证每轮相同）">
                <pre className={textClass}>{fixed.appendContext}</pre>
              </Content>
            ) : null}
          </section>
        ) : null}
        {(["bot", "user"] as const).map((scope) => {
          const documents = native.documents.filter((doc) => doc.scope === scope);
          if (!documents.length) return null;
          return (
            <section key={scope} className="space-y-2">
              <SectionHeading variant="label">
                {scope === "bot" ? "Bot 私有上下文" : "工作区共享上下文"}
              </SectionHeading>
              <div className="space-y-2">
                {documents.map((doc) => (
                  <Content
                    key={doc.path}
                    title={contextDocumentLabel(doc.name)}
                    detail={
                      doc.shownChars === doc.totalChars
                        ? `${doc.shownChars.toLocaleString()} 字符`
                        : `${doc.shownChars.toLocaleString()} / ${doc.totalChars.toLocaleString()} 字符`
                    }
                  >
                    <NativeContextDocument
                      botId={botId}
                      document={doc}
                      onSaved={() => query.refetch()}
                    />
                  </Content>
                ))}
              </div>
            </section>
          );
        })}
        <section className="space-y-2">
          <SectionHeading variant="label">当前待办</SectionHeading>
          <Content title="产品待办" detail="私聊中注入">
            <pre className={textClass}>{data.scratchpad || "暂无待办"}</pre>
          </Content>
        </section>
        <section className="space-y-2">
          <SectionHeading variant="label">按需能力</SectionHeading>
          <Content title="流程图与可视化规范" detail="调用时读取">
            <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
              Bot 会按问题判断何时使用可视化；创建复杂图表或交互内容前，再读取完整设计规范。
            </p>
          </Content>
        </section>
        {publicProfile ? (
          <section className="space-y-2" data-testid="bot-collaboration-profile">
            <SectionHeading variant="label">协作简介</SectionHeading>
            <div className="rounded-xl border border-border/70 bg-card px-4 py-3 shadow-xs">
              {publicProfile}
              <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
                其他 Bot 通过这段简介了解你的职责和分工。
              </p>
            </div>
          </section>
        ) : null}
        <details className="border-t border-border pt-4">
          <summary className="cursor-pointer text-sm">按需读取的记忆</summary>
          <p className="mt-2 text-xs text-muted-foreground">
            memory/ 中的文档由 Bot 按需检索，不会每轮全文加载。
          </p>
          <div className="mt-3">
            <KnowledgeSection
              botId={botId}
              excludePaths={native.documents
                .filter((doc) => doc.scope === "bot")
                .map((doc) => doc.name)}
            />
          </div>
        </details>
      </div>
    );
  }
  const loaded = data.memory.documents.filter((doc) => doc.shownChars > 0);
  const onDemand = data.memory.documents.filter((doc) => doc.shownChars < doc.totalChars);
  const shared = loaded
    .filter((doc) => doc.scope === "user")
    .reduce((sum, doc) => sum + doc.shownChars, 0);
  return (
    <div className="space-y-6" data-testid="loaded-context-panel">
      <div>
        <div className="flex items-center justify-between gap-2">
          <SectionHeading>
            <Trans>Automatic inputs</Trans>
          </SectionHeading>
          <Button
            variant="ghost"
            size="icon-sm"
            disabled={query.isFetching}
            aria-label={t`Refresh loaded context`}
            onClick={() => void query.refetch()}
          >
            <RotateCw className="size-4" />
          </Button>
        </div>
        <p
          className="mt-1 text-xs leading-relaxed text-muted-foreground"
          title={t`Current preview for a private chat. Not a record of a past model request.`}
        >
          <Trans>Preview for the current private-chat settings</Trans>
        </p>
        {query.isError ? (
          <p role="alert" className="mt-2 text-xs text-destructive">
            <Trans>Refresh failed. Showing the previous preview.</Trans>
          </p>
        ) : null}
      </div>
      {bot ? (
        <BotRoleCardEditor
          bot={bot}
          publicProfile={publicProfile}
          onSaved={() => {
            void query.refetch();
          }}
        />
      ) : null}
      <div className="space-y-2">
        <div>
          <SectionHeading variant="label">
            <Trans>Automatically loaded memory</Trans>
          </SectionHeading>
          <p className="my-2 text-xs leading-relaxed text-muted-foreground">
            <Trans>
              Memory block: {characters(data.memory.body)} / {data.budgets.body} characters.
              Workspace-shared source text: {shared} characters.
            </Trans>
          </p>
          <div className="space-y-2">
            {(["bot", "user"] as const).map((scope) => (
              <section key={scope} className="space-y-2 pt-2">
                <SectionHeading variant="label">
                  {scope === "bot" ? (
                    <Trans>Bot private memory</Trans>
                  ) : (
                    <Trans>Workspace-shared memory</Trans>
                  )}
                </SectionHeading>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {scope === "bot"
                    ? (bot?.name ?? t`This bot only`)
                    : spaceName
                      ? t`Workspace “${spaceName}” · shared by your bots`
                      : t`Current workspace · shared by your bots`}
                </p>
                {loaded
                  .filter((doc) => doc.scope === scope)
                  .map((doc) => (
                    <Content
                      key={`${doc.scope}:${doc.path}`}
                      title={<span className="break-all">{doc.path}</span>}
                      detail={
                        doc.shownChars < doc.totalChars ? (
                          <Trans>Partial</Trans>
                        ) : (
                          <Trans>Full</Trans>
                        )
                      }
                    >
                      <p className="mt-2 text-xs text-muted-foreground">
                        v{doc.revision} ·{" "}
                        <Trans>
                          {doc.shownChars} / {doc.totalChars} source characters loaded
                        </Trans>
                      </p>
                      <pre className={textClass}>{doc.excerpt}</pre>
                      {scope === "user" ? (
                        <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
                          <Trans>
                            Edits affect your bots using this document in this workspace.
                          </Trans>
                        </p>
                      ) : null}
                      <LoadedMemoryEditor botId={botId} scope={doc.scope} path={doc.path} />
                    </Content>
                  ))}
                {!loaded.some((doc) => doc.scope === scope) &&
                !(scope === "user" && data.sharedProfileExcluded) ? (
                  <p className="text-xs text-muted-foreground">
                    <Trans>No memory text is automatically loaded.</Trans>
                  </p>
                ) : null}
              </section>
            ))}
          </div>
        </div>
        {data.memory.index ? (
          <Content
            title={<Trans>Memory files read on demand</Trans>}
            detail={t`${onDemand.length} documents`}
          >
            <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
              <Trans>
                This directory is loaded automatically; the listed documents are not loaded in full.
              </Trans>
            </p>
            <pre className={textClass}>{data.memory.index.trim()}</pre>
          </Content>
        ) : null}
        <Content
          title={<Trans>Open work</Trans>}
          detail={data.scratchpad ? t`${characters(data.scratchpad)} characters` : t`None`}
        >
          {data.scratchpad ? (
            <pre className={textClass}>{data.scratchpad}</pre>
          ) : (
            <p className="mt-2 text-sm text-muted-foreground">
              <Trans>No open work is currently included.</Trans>
            </p>
          )}
        </Content>
      </div>
      <Content title={<Trans>View assembled inputs</Trans>}>
        <div className="mt-3 space-y-2">
          <Content
            title={<Trans>Assembled identity and instructions</Trans>}
            detail={t`${characters(data.identity)} characters`}
          >
            <pre className={textClass}>{data.identity}</pre>
          </Content>
          <Content title={<Trans>Exact assembled memory block</Trans>}>
            <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
              <Trans>
                Includes source headings and truncation notices. Directory entries have a separate
                budget.
              </Trans>
            </p>
            <pre className={textClass}>{data.memory.context || t`No memory context`}</pre>
          </Content>
          <Content title={<Trans>Other inputs depend on the conversation</Trans>}>
            <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
              <Trans>
                LivingBot also adds built-in behavior and safety rules, available tools, skills and
                environment information. Recent messages, attachments, group context and retrieved
                content depend on the task and model window. Working files such as README.md and
                TOOLS.md are not automatically included just because they exist. External messaging
                channels use different loading rules.
              </Trans>
            </p>
          </Content>
        </div>
      </Content>
      <details className="border-t border-border pt-4">
        <summary className="cursor-pointer text-sm">
          <Trans>View and edit all private memory</Trans>
        </summary>
        <div className="mt-3">
          <KnowledgeSection botId={botId} />
        </div>
      </details>
    </div>
  );
}
