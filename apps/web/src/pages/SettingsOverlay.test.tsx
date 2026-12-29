// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) =>
      strings.reduce((text, part, index) => `${text}${values[index - 1] ?? ""}${part}`),
    i18n: { locale: "en" },
  }),
}));

vi.mock("@livingbot/ui-web", () => ({
  Button: ({ children, ...props }: React.ComponentProps<"button">) => (
    <button type="button" {...props}>
      {children}
    </button>
  ),
  Dialog: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  DialogClose: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  DialogContent: ({
    children,
    showCloseButton: _showCloseButton,
    initialFocus: _initialFocus,
    ...props
  }: { children?: ReactNode; showCloseButton?: boolean; initialFocus?: unknown } & Omit<
    React.ComponentProps<"div">,
    "children"
  >) => <div {...props}>{children}</div>,
  DialogTitle: ({ children }: { children?: ReactNode }) => <h2>{children}</h2>,
  Input: (props: React.ComponentProps<"input">) => <input {...props} />,
  NativeSelect: ({ children, ...props }: React.ComponentProps<"select">) => (
    <select {...props}>{children}</select>
  ),
  NativeSelectOption: ({ children, ...props }: React.ComponentProps<"option">) => (
    <option {...props}>{children}</option>
  ),
  NativeSelectOptGroup: ({ children, ...props }: React.ComponentProps<"optgroup">) => (
    <optgroup {...props}>{children}</optgroup>
  ),
}));

vi.mock("./LocalKnowledgeSettings", () => ({
  LocalKnowledgeSettings: ({ view }: { view?: string }) => (
    <div data-testid="local-knowledge-pages">{view ?? "memory"}</div>
  ),
}));

vi.mock("./AccountSettingsOverlay", () => ({
  ComputerSettingsPanel: () => null,
  GeneralSettingsPanels: () => <div data-testid="general-pages" />,
  UpdatesSettingsPanel: () => null,
  UsageSettingsPanel: () => <div data-testid="usage-pages" />,
}));
vi.mock("./SpaceSettingsPanel", () => ({
  SpaceSettingsPanel: ({ space }: { space: { name: string } }) => (
    <div data-testid="space-pages">{space.name}</div>
  ),
}));
vi.mock("./ModelSettingsOverlay", () => ({
  ModelSettingsOverlay: ({ scope }: { scope: string }) => (
    <div data-testid="models-pages">{scope}</div>
  ),
}));
vi.mock("./VoiceSettingsOverlay", () => ({
  VoiceSettingsOverlay: ({ scope }: { scope: string }) => (
    <div data-testid="voice-pages">{scope}</div>
  ),
}));
vi.mock("../components/ApprovalRulesSettings", () => ({
  ApprovalRulesSettings: ({ scope }: { scope: string }) => (
    <div data-testid="confirmations-pages">{scope}</div>
  ),
}));
// The bot panel owns its own fields; the dialog only has to hand it one page at a time.
vi.mock("./shell/bot-panel", () => ({
  BotSettings: ({ bot, page }: { bot: { name: string }; page: string }) => (
    <div data-testid={`bot-page-${page}`}>{bot.name}</div>
  ),
}));
vi.mock("../lib/desktop", () => ({
  desktopBridge: () => (globalThis as { livingbotDesktop?: unknown }).livingbotDesktop,
}));
vi.mock("../lib/rpc", () => ({
  rpc: {},
  createSpaceRpc: () => ({}),
  rpcForSpace: () => ({}),
  selectedSpaceId: () => null,
}));

const { bots, navigation } = vi.hoisted(() => ({
  bots: [
    { id: "bot-1", name: "小K", archivedAt: null },
    { id: "bot-2", name: "Scout", archivedAt: null },
  ],
  navigation: {
    current: {
      id: "space-a",
      name: "Acme",
      bots: [],
      groups: [],
      externalConversations: [],
      botSections: [],
    },
    spaces: [
      {
        id: "space-a",
        name: "Acme",
        bots: [{ id: "bot-1", name: "小K", spaceId: "space-a", color: "#000" }],
      },
      {
        id: "space-b",
        name: "Beta",
        bots: [{ id: "bot-2", name: "Scout", spaceId: "space-b", color: "#000" }],
      },
    ],
  },
}));

vi.mock("../lib/query", () => ({
  useSpaceQueries: () => ({
    bots: { list: { queryOptions: () => ({ queryKey: ["bots"], queryFn: async () => bots }) } },
    spaces: {
      list: {
        queryOptions: () => ({ queryKey: ["spaces"], queryFn: async () => navigation }),
      },
    },
    memory: {
      providerConfig: { queryOptions: () => ({ queryKey: ["memory"], queryFn: async () => null }) },
    },
    usage: {
      summary: { queryOptions: () => ({ queryKey: ["usage"], queryFn: async () => null }) },
    },
    spaceSettings: {
      overrides: { queryOptions: () => ({ queryKey: ["overrides"], queryFn: async () => [] }) },
    },
    models: {
      credentials: {
        queryOptions: () => ({
          queryKey: ["models", "credentials"],
          queryFn: async () => [
            {
              id: "local:synthetic",
              isDefault: true,
              modelId: "synthetic-model",
              reasoning: true,
              thinkingLevel: "high",
              contextWindow: 128000,
              maxTokens: 32000,
            },
          ],
        }),
      },
    },
  }),
  queryClient: { setQueryData: () => undefined, invalidateQueries: () => undefined },
}));

import { adoptConnection, forgetConnection } from "../lib/local-workbench";
import { SettingsOverlay } from "./SettingsOverlay";

const acme = { id: "space-a", name: "Acme" };
const spaces = [acme, { id: "space-b", name: "Beta" }];

it("opens local workspace voice settings without unsupported customization controls", async () => {
  adoptConnection({ origin: "http://127.0.0.1:1234", token: "synthetic" });
  const { container, cleanup } = await render({
    requestedSection: "space-voice",
    space: acme,
    spaces,
  });
  try {
    expect(container.querySelector('[data-testid="voice-pages"]')?.textContent).toBe("space");
    expect(container.querySelector('[data-testid="space-setting-voice"]')).toBeNull();
  } finally {
    await cleanup();
    forgetConnection();
  }
});

it.each(["vault", "space-vault"] as const)(
  "does not offer unsupported local credential writes in %s",
  async (requestedSection) => {
    adoptConnection({ origin: "http://127.0.0.1:1234", token: "synthetic" });
    const { container, cleanup } = await render({ requestedSection, space: acme, spaces });
    try {
      expect(container.querySelector('[data-testid="vault-pages"]')).toBeNull();
      expect(container.querySelector('[data-testid="space-setting-credentials"]')).toBeNull();
      expect(container.querySelector('[data-testid="local-knowledge-pages"]')).toBeNull();
      expect(shown(container)).toBe("general");
    } finally {
      await cleanup();
      forgetConnection();
    }
  },
);

async function render(props: Partial<React.ComponentProps<typeof SettingsOverlay>>) {
  i18n.loadAndActivate({ locale: "en", messages: {} });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const rerender = async (next: Partial<React.ComponentProps<typeof SettingsOverlay>>) => {
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <SettingsOverlay
            name="Jamie"
            timezone={null}
            onTimezoneChange={async () => undefined}
            onClose={() => undefined}
            requestedSection="general"
            onSectionChange={() => undefined}
            {...next}
          />
        </QueryClientProvider>,
      );
    });
  };
  await rerender(props);
  return {
    container,
    rerender,
    cleanup: async () => {
      await act(async () => root.unmount());
      container.remove();
      vi.unstubAllGlobals();
    },
  };
}

/** Lets the bot list land before the panel is inspected. */
const flush = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

const shown = (container: HTMLElement) =>
  container.querySelector("[data-settings-section]")?.getAttribute("data-settings-section");
const panelOf = (container: HTMLElement) =>
  container.querySelector("[data-settings-panel]")?.getAttribute("data-settings-panel");
const nav = (container: HTMLElement, id: string) =>
  container.querySelector(`[data-testid="settings-nav-${id}"]`);

it("searches actual settings across scopes without changing the open page", async () => {
  adoptConnection({ origin: "http://127.0.0.1:1234", token: "synthetic" });
  const onSectionChange = vi.fn();
  const { container, cleanup } = await render({ requestedSection: "general", onSectionChange });
  try {
    const input = container.querySelector<HTMLInputElement>('input[type="search"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input,
        "上下文",
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(shown(container)).toBe("general");
    expect(nav(container, "general")).toBeNull();
    expect(nav(container, "models")).not.toBeNull();
    // A filtered mobile picker must not imply the model page is already open.
    expect(container.querySelector<HTMLSelectElement>('select[aria-label="设置分类"]')?.value).toBe(
      "",
    );
    await act(async () => (nav(container, "models") as HTMLButtonElement).click());
    expect(onSectionChange).toHaveBeenCalledWith("models");
  } finally {
    await cleanup();
    forgetConnection();
  }
});

it("offers a Bot its own model choice on the native Bot model page", async () => {
  adoptConnection({ origin: "http://127.0.0.1:1234", token: "synthetic" });
  const { container, cleanup } = await render({
    requestedSection: "bot-model",
    space: acme,
    botId: "bot-1",
  });
  try {
    await flush();
    await flush();
    const settings = container.querySelector('[data-testid="bot-model-settings"]');
    expect(settings).not.toBeNull();
    expect(settings?.textContent).toContain("synthetic-model");
    expect(settings?.textContent).toContain("跟随全局");
  } finally {
    await cleanup();
    forgetConnection();
  }
});

it("mounts the unified embedded navigation in its portal", async () => {
  const host = document.createElement("div");
  host.id = "workspace-settings-host";
  document.body.append(host);
  const observe = vi.fn();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = observe;
      disconnect() {}
    },
  );
  const { cleanup } = await render({ embedded: true, requestedSection: "models" });
  try {
    expect(host.querySelector('[data-testid="settings-nav-models"]')).not.toBeNull();
    expect(host.querySelector('input[aria-label="搜索设置"]')).not.toBeNull();
  } finally {
    await cleanup();
    host.remove();
  }
});

it("shows the current scope categories and keeps scope switching available", async () => {
  const { container, cleanup } = await render({ requestedSection: "models", space: acme, spaces });
  try {
    expect(panelOf(container)).toBe("global");
    expect(container.querySelector(".settings-page-heading")?.textContent).toContain("Models");
    expect(nav(container, "models")).not.toBeNull();
    // Workspace pages stay out of the account panel.
    expect(nav(container, "usage")).toBeNull();
    expect(nav(container, "space-models")).toBeNull();
    // The account panel says it covers every workspace, and offers nothing to pick.
    const scope = container.querySelector('[data-testid="settings-scope"]');
    expect(container.querySelector('fieldset[aria-label="设置范围"]')?.textContent).toContain(
      "全局",
    );
    expect(scope?.querySelector("select")).toBeUndefined();
    expect(container.querySelector('[data-testid="models-pages"]')?.textContent).toBe("account");
  } finally {
    await cleanup();
  }
});

it("opens the workspace panel with that workspace's pages", async () => {
  adoptConnection({ origin: "http://127.0.0.1:1234", token: "synthetic" });
  const { container, cleanup } = await render({ requestedSection: "space", space: acme, spaces });
  try {
    expect(panelOf(container)).toBe("workspace");
    expect(container.querySelector(".settings-page-heading")?.textContent).toContain("概览");
    for (const id of [
      "space",
      "space-rules",
      "space-chat",
      "space-models",
      "space-voice",
      "space-maintenance",
      "space-confirmations",
      "space-file-fence",
      "space-tools",
      "memory",
      "usage",
    ]) {
      expect(nav(container, id)).not.toBeNull();
    }
    // Account pages stay out of the workspace panel.
    expect(nav(container, "general")).toBeNull();
    expect(nav(container, "billing")).toBeNull();
    expect(container.querySelector('[data-testid="settings-scope"]')?.textContent).toContain(
      "Acme",
    );
  } finally {
    await cleanup();
    forgetConnection();
  }
});

it("switches the workspace from inside the panel", async () => {
  const onSpaceChange = vi.fn();
  const { container, cleanup } = await render({
    requestedSection: "space-models",
    space: acme,
    spaces,
    onSpaceChange,
  });
  try {
    const select = container.querySelector<HTMLSelectElement>(
      '[data-testid="settings-scope"] select',
    );
    if (!select) throw new Error("Missing workspace picker");
    await act(async () => {
      select.value = "space-b";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(onSpaceChange).toHaveBeenCalledWith("space-b");
    expect(panelOf(container)).toBe("workspace");
    expect(shown(container)).toBe("space-models");
  } finally {
    await cleanup();
  }
});

it("opens the bot panel with a bot picker and that bot's pages", async () => {
  const { container, cleanup } = await render({
    requestedSection: "bot-role",
    space: acme,
    spaces,
  });
  try {
    await flush();
    expect(panelOf(container)).toBe("bot");
    expect(container.querySelector(".settings-page-heading")?.textContent).toContain(
      "Role and instructions",
    );
    for (const id of ["bot-role", "bot-model", "bot-memory", "bot-notifications", "bot-voice", "bot-tools"]) {
      expect(nav(container, id)).not.toBeNull();
    }
    const options = [...container.querySelectorAll('[data-testid="settings-scope"] option')].map(
      (option) => option.textContent,
    );
    expect(options).toEqual(["小K", "Scout"]);
    // Bots from every space are offered, grouped by their space.
    const groups = [...container.querySelectorAll('[data-testid="settings-scope"] optgroup')].map(
      (group) => group.getAttribute("label"),
    );
    expect(groups).toEqual(["Acme", "Beta"]);
    expect(container.querySelector('[data-testid="bot-page-role"]')?.textContent).toBe("小K");
  } finally {
    await cleanup();
  }
});

it("gives each bot page its own fields and says what the bot inherits", async () => {
  const { container, rerender, cleanup } = await render({
    requestedSection: "bot-model",
    space: acme,
    spaces,
    botId: "bot-1",
  });
  try {
    await flush();
    await flush();
    // A bot without its own model follows the workspace default.
    const settings = container.querySelector('[data-testid="bot-model-settings"]');
    expect(settings?.textContent).toContain("synthetic-model");
    expect(settings?.textContent).toContain("跟随全局");
    await rerender({ requestedSection: "bot-tools", space: acme, spaces, botId: "bot-1" });
    expect(container.textContent).toContain("工具与连接由所有 Bot 共用");
    expect(container.querySelector('[data-testid="bot-model-settings"]')).toBeNull();
  } finally {
    await cleanup();
  }
});

it("switches the bot from inside the panel", async () => {
  const onBotChange = vi.fn();
  const { container, cleanup } = await render({
    requestedSection: "bot-voice",
    space: acme,
    spaces,
    botId: "bot-1",
    onBotChange,
  });
  try {
    await flush();
    const select = container.querySelector<HTMLSelectElement>(
      '[data-testid="settings-scope"] select',
    );
    if (!select) throw new Error("Missing bot picker");
    await act(async () => {
      select.value = "bot-2";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(onBotChange).toHaveBeenCalledWith("bot-2");
    expect(container.querySelector('[data-testid="bot-page-voice"]')).not.toBeNull();
  } finally {
    await cleanup();
  }
});

it("opens a bot that belongs to another space from the bot panel", async () => {
  const { container, cleanup } = await render({
    requestedSection: "bot-role",
    space: acme,
    spaces,
    botId: "bot-2",
  });
  try {
    await flush();
    await flush();
    const select = container.querySelector<HTMLSelectElement>(
      '[data-testid="settings-scope"] select',
    );
    expect(select?.value).toBe("bot-2");
    expect(container.querySelector('[data-testid="bot-page-role"]')?.textContent).toBe("Scout");
  } finally {
    await cleanup();
  }
});

it("opens the panel's first page when the requested section no longer exists", async () => {
  const { container, rerender, cleanup } = await render({
    requestedSection: "billing",
  });
  try {
    expect(shown(container)).toBe("general");
    await rerender({ requestedSection: "wallet" });
    expect(shown(container)).toBe("general");
  } finally {
    await cleanup();
  }
});

it("hides Updates outside the desktop app", async () => {
  const { container, cleanup } = await render({});
  try {
    expect(nav(container, "updates")).toBeNull();
  } finally {
    await cleanup();
  }
});
