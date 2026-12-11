// @vitest-environment jsdom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

const skills = vi.hoisted(() => [
  {
    key: "openclaw-workshop:alpha",
    name: "alpha-skill",
    description: "处理甲类单据时使用；先看金额，再看科目，最后才看附件。",
    source: "openclaw-workshop",
  },
  {
    key: "openclaw-workspace:beta",
    name: "beta-skill",
    description: "处理乙类单据时使用。",
    source: "openclaw-workspace",
  },
]);
const documentFile = vi.hoisted(() => ({
  skill: {
    key: "openclaw-workshop:alpha",
    name: "alpha-skill",
    description: "",
    source: "openclaw-workshop",
  },
  path: "SKILL.md",
  content: "---\nname: alpha-skill\n---\n# Alpha 文档正文",
  files: ["SKILL.md"],
  changes: [],
}));
vi.mock("../../lib/local-workbench", () => ({
  localConnection: async () => ({ origin: "http://127.0.0.1:1", token: "token" }),
}));
vi.mock("../../lib/local-abilities", () => ({
  localAbilityRequest: () => async (path: string) =>
    path.includes("/skills/document") ? documentFile : skills,
}));
vi.mock("@livingbot/chat-ui/web", () => ({
  ChatMarkdown: ({ children }: { children: string }) => <div>{children}</div>,
}));
vi.mock("@livingbot/ui-web", () => ({
  Button: ({ children, ...props }: any) => <button {...props}>{children}</button>,
  Input: (props: any) => <input {...props} />,
  NativeSelect: (props: any) => <select {...props} />,
  NativeSelectOption: (props: any) => <option {...props} />,
}));
vi.mock("../../components/ai/primitives", () => ({ LoadingState: () => <p>Loading</p> }));

import { ExclusiveSkills } from "./skill-document";

// The drill-down header is a Lingui macro, so it needs a real provider rather than a mock.
i18n.loadAndActivate({ locale: "en", messages: {} });

it("opens one skill in the panel and comes back to the list", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  try {
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <I18nProvider i18n={i18n}>
            <ExclusiveSkills botId="bot-a" />
          </I18nProvider>
        </QueryClientProvider>,
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    // Both groups show their count, and the subject line survives whole rather than clamped away.
    expect(host.textContent).toContain("系统沉淀1");
    expect(host.textContent).toContain("主动沉淀1");
    expect(host.textContent).toContain("先看金额，再看科目，最后才看附件");
    expect(host.querySelector("input")).toBeNull();

    await act(async () => {
      (host.querySelector("button[title='alpha-skill']") as HTMLButtonElement).click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(host.textContent).toContain("Alpha 文档正文");
    expect(host.textContent).not.toContain("beta-skill");

    await act(async () => {
      (host.querySelector("button[aria-label='Back']") as HTMLButtonElement).click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(host.textContent).toContain("beta-skill");
    expect(host.textContent).not.toContain("Alpha 文档正文");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    client.clear();
  }
});
