// @vitest-environment jsdom
import { i18n } from "@lingui/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  credentials: [
    {
      id: "local:alpha",
      provider: "alpha",
      label: "Alpha",
      modelId: "model-a",
      isDefault: true,
      hasKey: true,
    },
    {
      id: "local:beta",
      provider: "beta",
      label: "Beta",
      modelId: "model-b",
      isDefault: false,
      hasKey: true,
      reasoning: true,
      thinkingLevel: "high",
      thinkingLevels: ["low", "high"],
    },
  ],
  onToggle: undefined as undefined | ((values: string[]) => void),
}));

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) =>
      strings.reduce((text, part, index) => `${text}${values[index - 1] ?? ""}${part}`),
    i18n: { locale: "en" },
  }),
  Trans: ({ children }: { children?: ReactNode }) => children,
}));

vi.mock("../components/ChatBackgroundSettings", () => ({
  ChatBackgroundSection: ({ botId, group }: { botId: string; group?: boolean }) => (
    <div data-testid="chat-background" data-target={botId} data-group={group ? "1" : "0"} />
  ),
}));

vi.mock("../lib/query", () => ({
  useSpaceQueries: () => ({
    models: {
      credentials: {
        queryOptions: () => ({
          queryKey: ["models", "credentials"],
          queryFn: async () => h.credentials,
        }),
      },
    },
    autoReview: {
      get: {
        queryOptions: () => ({
          queryKey: ["autoReview"],
          queryFn: async () => ({ mode: "ask" }),
        }),
      },
    },
  }),
}));

vi.mock("@livingbot/ui-web", () => ({
  Button: ({ size: _size, variant: _variant, ...props }: ComponentProps<"button"> & Record<string, unknown>) => (
    <button type="button" {...props} />
  ),
  NativeSelect: ({ size: _size, ...props }: ComponentProps<"select"> & Record<string, unknown>) => (
    <select {...props} />
  ),
  NativeSelectOption: (props: ComponentProps<"option">) => <option {...props} />,
  Switch: ({
    checked,
    onCheckedChange,
    ...props
  }: {
    checked: boolean;
    onCheckedChange: (next: boolean) => void;
  } & Record<string, unknown>) => (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onCheckedChange(!checked)}
      {...props}
    />
  ),
  ToggleGroup: ({
    children,
    onValueChange,
    ...props
  }: {
    children?: ReactNode;
    onValueChange?: (values: string[]) => void;
  } & Record<string, unknown>) => {
    h.onToggle = onValueChange;
    return <div {...props}>{children}</div>;
  },
  ToggleGroupItem: ({
    value,
    children,
    ...props
  }: { value: string; children?: ReactNode } & Record<string, unknown>) => (
    <button type="button" data-value={value} onClick={() => h.onToggle?.([value])} {...props}>
      {children}
    </button>
  ),
}));

import {
  hydrateBotSpaces,
  hydrateLayeredSettings,
} from "../lib/layered-settings";
import { GroupApprovalSettings } from "./GroupApprovalSettings";
import { GroupChatSettings } from "./GroupChatSettings";
import { BotModelSettings, GroupModelSettings } from "./ModelInheritanceSettings";

async function mount(node: ReactNode) {
  i18n.loadAndActivate({ locale: "en", messages: {} });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
  });
  // Let query results land.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return {
    container,
    cleanup: async () => {
      await act(async () => root.unmount());
      container.remove();
      vi.unstubAllGlobals();
    },
  };
}

function setup(
  groupSettings: Record<string, Record<string, unknown>> = {},
  botSettings: Record<string, Record<string, unknown>> = {},
  botSpaces: Record<string, string> = {},
) {
  const writes: Record<string, unknown>[] = [];
  hydrateBotSpaces(botSpaces);
  hydrateLayeredSettings(
    {
      "livingbot.groupSettings": groupSettings,
      "livingbot.botSettings": botSettings,
    },
    async (patch) => {
      writes.push(patch);
    },
  );
  return writes;
}

it("a group chat page overrides one preference and can follow global again", async () => {
  const writes = setup({ g1: { conclusionFirst: false } });
  const { container, cleanup } = await mount(<GroupChatSettings spaceId="g1" spaceName="角色扮演" />);
  try {
    expect(container.querySelector('[data-testid="group-chat-settings"]')).not.toBeNull();
    const conclusion = container.querySelector<HTMLButtonElement>(
      '[data-testid="group-chat-conclusion-first"]',
    )!;
    expect(conclusion.getAttribute("aria-checked")).toBe("false");
    expect(
      container.querySelector('[data-testid="group-chat-conclusion-first-follow"]'),
    ).not.toBeNull();
    // Untouched rows follow the global default and offer no restore button.
    const avatar = container.querySelector<HTMLButtonElement>(
      '[data-testid="group-chat-avatar"]',
    )!;
    expect(avatar.getAttribute("aria-checked")).toBe("true");
    expect(container.querySelector('[data-testid="group-chat-avatar-follow"]')).toBeNull();
    // Restoring follows the global default again (true) and drops the override.
    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('[data-testid="group-chat-conclusion-first-follow"]')!
        .click();
    });
    expect(writes.at(-1)).toEqual({ "livingbot.groupSettings": {} });
    expect(
      container.querySelector('[data-testid="group-chat-conclusion-first"]')?.getAttribute("aria-checked"),
    ).toBe("true");
    // Switching one row saves only that group's override.
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="group-chat-avatar"]')!.click();
    });
    expect(writes.at(-1)).toEqual({
      "livingbot.groupSettings": { g1: { chatAvatar: false } },
    });
    // The backdrop belongs to this group, not to one Bot.
    const background = container.querySelector('[data-testid="chat-background"]');
    expect(background?.getAttribute("data-target")).toBe("group:g1");
    expect(background?.getAttribute("data-group")).toBe("1");
  } finally {
    await cleanup();
  }
});

it("a group model overrides the global default and a Bot follows its group until it overrides", async () => {
  const writes = setup(
    { g1: { model: { credentialId: "local:beta", modelId: "model-b", thinkingLevel: "high" } } },
    { b1: { model: { credentialId: "local:alpha", modelId: "model-a" } } },
    { b1: "g1", b2: "g1" },
  );
  const group = await mount(<GroupModelSettings spaceId="g1" spaceName="角色扮演" />);
  try {
    const select = group.container.querySelector<HTMLSelectElement>(
      '[data-testid="group-model-settings"] select',
    )!;
    expect(select.value).toBe("local:beta|model-b");
    expect(group.container.textContent).toContain("已单独设置");
  } finally {
    await group.cleanup();
  }

  const bot = await mount(<BotModelSettings botId="b1" botName="A" />);
  try {
    const select = bot.container.querySelector<HTMLSelectElement>(
      '[data-testid="bot-model-settings"] select',
    )!;
    expect(select.value).toBe("local:alpha|model-a");
    expect(bot.container.textContent).toContain("已单独设置，只对这个 Bot 生效");
  } finally {
    await bot.cleanup();
  }

  const follower = await mount(<BotModelSettings botId="b2" botName="B" />);
  try {
    const select = follower.container.querySelector<HTMLSelectElement>(
      '[data-testid="bot-model-settings"] select',
    )!;
    expect(select.value).toBe("__follow__");
    expect(follower.container.textContent).toContain("跟随分组（model-b）");
    await act(async () => {
      select.value = "local:beta|model-b";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(writes.at(-1)).toEqual({
      "livingbot.botSettings": {
        b1: { model: { credentialId: "local:alpha", modelId: "model-a" } },
        b2: { model: { credentialId: "local:beta", modelId: "model-b", thinkingLevel: "high" } },
      },
    });
  } finally {
    await follower.cleanup();
  }

  const cleared = await mount(<GroupModelSettings spaceId="g1" spaceName="角色扮演" />);
  try {
    const select = cleared.container.querySelector<HTMLSelectElement>(
      '[data-testid="group-model-settings"] select',
    )!;
    await act(async () => {
      select.value = "__follow__";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(writes.at(-1)).toEqual({ "livingbot.groupSettings": {} });
  } finally {
    await cleared.cleanup();
  }
});

it("a group approval mode overrides the account mode and can follow it again", async () => {
  const writes = setup({ g1: { approvalMode: "auto" } });
  const { container, cleanup } = await mount(<GroupApprovalSettings spaceId="g1" />);
  try {
    expect(container.querySelector('[data-testid="group-approval-settings"]')).not.toBeNull();
    expect(container.textContent).toContain("已单独设置，只对这个分组生效");
    expect(container.textContent).toContain("全局当前是「询问我」");
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="group-approval-mode"] [data-value="follow"]')!.click();
    });
    expect(writes.at(-1)).toEqual({ "livingbot.groupSettings": {} });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="group-approval-mode"] [data-value="never"]')!.click();
    });
    expect(writes.at(-1)).toEqual({
      "livingbot.groupSettings": { g1: { approvalMode: "never" } },
    });
  } finally {
    await cleanup();
  }
});
