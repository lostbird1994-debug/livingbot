// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";

interface LocalSessionState {
  isPending: boolean;
  data: { user: { id: string } } | null;
}

const state = vi.hoisted(() => ({
  session: { isPending: false, data: { user: { id: "local-owner" } } } as LocalSessionState,
  syncCallIdentity: vi.fn(),
  syncLogoAvatarIdentity: vi.fn(),
}));

vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
  useLingui: () => ({ t: (parts: TemplateStringsArray) => parts.join("") }),
}));
vi.mock("@livingbot/ui-web", () => ({
  Button: ({ children, ...props }: { children: ReactNode } & React.ComponentProps<"button">) => (
    <button type="button" {...props}>
      {children}
    </button>
  ),
}));
vi.mock("./lib/local-workbench", () => ({
  useLocalSession: () => ({
    ...state.session,
    error: null,
    isRefetching: false,
    refetch: async () => undefined,
  }),
}));
vi.mock("./lib/call-session", () => ({ syncCallIdentity: state.syncCallIdentity }));
vi.mock("./lib/logo-avatar-activity", () => ({
  syncWebLogoAvatarIdentity: state.syncLogoAvatarIdentity,
}));
vi.mock("./lib/remote-images-preference", () => ({
  getRemoteImagesEnabled: () => false,
  subscribeRemoteImages: () => () => {},
}));
vi.mock("./lib/performance", () => ({ markOnce: () => {}, markAfterPaint: () => {} }));
vi.mock("./lib/rpc", () => ({
  rpc: { links: { favicon: vi.fn(async () => null) } },
}));
vi.mock("./lib/query", () => ({
  QueryUserProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("./components/PageLoading", () => ({
  PageLoading: (props: { "data-app-state"?: string }) => (
    <div data-app-state={props["data-app-state"] ?? "loading"}>Loading</div>
  ),
}));
vi.mock("./components/ErrorBoundary", () => ({
  ErrorBoundary: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("./components/ai/primitives", () => ({
  LoadingState: ({ label }: { label: string }) => <div>{label}</div>,
}));
vi.mock("./pages/Shell", () => ({
  ShellPage: () => <div data-testid="shell">Shell</div>,
}));
vi.mock("./components/markdown-link-prompt", () => ({
  MarkdownLinkPrompt: ({ children }: { children: ReactNode }) => children,
}));

import { App } from "./App";

async function render(path: string, session: LocalSessionState = state.session) {
  state.session = session;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>,
    );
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

it("sends the root to the local shell", async () => {
  const { container, cleanup } = await render("/");
  try {
    expect(container.querySelector('[data-testid="shell"]')).not.toBeNull();
    expect(container.querySelector('[data-app-state="ready"]')).not.toBeNull();
    expect(state.syncCallIdentity).toHaveBeenCalledWith("local-owner");
    expect(state.syncLogoAvatarIdentity).toHaveBeenCalledWith("local-owner");
  } finally {
    await cleanup();
  }
});

it.each(["/app", "/app/bot-1", "/app/g/group-1", "/app/artifacts", "/sign-in"])(
  "renders the local shell for %s",
  async (path) => {
    const { container, cleanup } = await render(path);
    try {
      expect(container.querySelector('[data-testid="shell"]')).not.toBeNull();
      expect(container.querySelector('[data-app-state="ready"]')).not.toBeNull();
    } finally {
      await cleanup();
    }
  },
);

it("waits for the local connection before showing the shell", async () => {
  const { container, cleanup } = await render("/app", { isPending: true, data: null });
  try {
    expect(container.querySelector('[data-app-state="session-pending"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="shell"]')).toBeNull();
  } finally {
    await cleanup();
  }
});

it("explains how to reach the local service when the desktop app has not connected", async () => {
  const { container, cleanup } = await render("/app", { isPending: false, data: null });
  try {
    expect(container.textContent).toContain("Connecting to the local service");
    expect(container.textContent).toContain(
      "Open LivingBot from the desktop app to connect to this computer's service.",
    );
    expect(container.querySelector('[data-testid="shell"]')).toBeNull();
  } finally {
    await cleanup();
  }
});
