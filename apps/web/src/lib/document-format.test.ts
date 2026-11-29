import { expect, it } from "vitest";
import { documentFormat, formatReadsText } from "./document-format";

it("routes the formats the app can render", () => {
  expect(documentFormat("report.md")).toBe("markdown");
  expect(documentFormat("report", "text/markdown")).toBe("markdown");
  expect(documentFormat("notes.txt")).toBe("text");
  expect(documentFormat("data.csv", "text/csv")).toBe("text");
  expect(documentFormat("shipping.json", "application/json")).toBe("text");
  expect(documentFormat("main.ts")).toBe("text");
  expect(documentFormat("page.html")).toBe("html");
  expect(documentFormat("chart.webp", "image/webp")).toBe("image");
  expect(documentFormat("diagram.svg", "text/xml")).toBe("image");
  expect(documentFormat("brief.pdf", "application/pdf")).toBe("pdf");
  expect(documentFormat("clip.mp4", "video/mp4")).toBe("video");
  expect(documentFormat("call.m4a", "audio/mp4")).toBe("audio");
});

it("leaves formats without a viewer unsupported", () => {
  expect(documentFormat("archive.zip", "application/zip")).toBe("unsupported");
  expect(documentFormat("deck.pptx")).toBe("unsupported");
  expect(documentFormat("book.epub", "application/epub+zip")).toBe("unsupported");
});

it("reads text, markdown and html from decoded text rather than bytes", () => {
  expect(formatReadsText("markdown")).toBe(true);
  expect(formatReadsText("text")).toBe(true);
  expect(formatReadsText("html")).toBe(true);
  expect(formatReadsText("image")).toBe(false);
  expect(formatReadsText("pdf")).toBe(false);
  expect(formatReadsText("unsupported")).toBe(false);
});
