// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (parts: TemplateStringsArray, ...values: unknown[]) =>
      parts.reduce((text, part, index) => text + (index ? values[index - 1] : "") + part, ""),
  }),
  Trans: ({ children }: { children: ReactNode }) => children,
}));

import { ImageLightbox } from "./ImageLightbox";

afterEach(() => {
  document.body.innerHTML = "";
});

async function renderLightbox() {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(<ImageLightbox src="blob:photo" name="photo.png" open onOpenChange={() => {}} />),
  );
  const stage = document.body.querySelector<HTMLElement>("[data-testid='image-lightbox-stage']")!;
  const image = stage.querySelector("img")!;
  return { root, stage, image };
}

it("zooms the preview on double click and back again", async () => {
  const { root, stage, image } = await renderLightbox();
  try {
    expect(image.style.transform).toContain("scale(1)");
    await act(async () => {
      stage.dispatchEvent(
        new MouseEvent("dblclick", { bubbles: true, clientX: 100, clientY: 100 }),
      );
    });
    expect(image.style.transform).toContain("scale(2.5)");
    await act(async () => {
      stage.dispatchEvent(
        new MouseEvent("dblclick", { bubbles: true, clientX: 100, clientY: 100 }),
      );
    });
    expect(image.style.transform).toContain("scale(1)");
  } finally {
    await act(async () => root.unmount());
  }
});

it("zooms with the wheel and trackpad pinch", async () => {
  const { root, stage, image } = await renderLightbox();
  try {
    await act(async () => {
      stage.dispatchEvent(
        new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: -120 }),
      );
    });
    expect(image.style.transform).not.toContain("scale(1)");
    const zoomed = image.style.transform;
    await act(async () => {
      stage.dispatchEvent(
        new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 4, ctrlKey: true }),
      );
    });
    expect(image.style.transform).not.toBe(zoomed);
  } finally {
    await act(async () => root.unmount());
  }
});
