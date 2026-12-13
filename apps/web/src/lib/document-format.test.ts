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

it("recognizes an image by its name when the file carries no MIME type", () => {
  expect(documentFormat("screenshot.png")).toBe("image");
  expect(documentFormat("photo.JPG")).toBe("image");
  expect(documentFormat("anim.gif")).toBe("image");
  expect(documentFormat("icon.ico")).toBe("image");
  // A folder listing is the source with no MIME type, so the name is all it has.
  expect(documentFormat("ci 截图 2026-11-20.png")).toBe("image");
});

it("leaves formats without a viewer unsupported", () => {
  expect(documentFormat("archive.zip", "application/zip")).toBe("unsupported");
  expect(documentFormat("book.epub", "application/epub+zip")).toBe("unsupported");
  expect(documentFormat("sheet.ods")).toBe("unsupported");
  // The page cannot draw these, so a name alone never opens them in the panel.
  expect(documentFormat("scan2.heic")).toBe("unsupported");
  expect(documentFormat("scan3.tiff")).toBe("unsupported");
});

it("routes Office documents to the computer's editor engine", () => {
  expect(documentFormat("经营简报-2026年11月.docx")).toBe("office");
  expect(documentFormat("资产报告.docm")).toBe("office");
  expect(documentFormat("存货明细表-2026年11月.xls")).toBe("office");
  expect(documentFormat("deck.pptx")).toBe("office");
  // CSV stays text: it is a document of values, not a layout the engine must draw.
  expect(documentFormat("data.csv")).toBe("text");
});

it("reads text, markdown and html from decoded text rather than bytes", () => {
  expect(formatReadsText("markdown")).toBe(true);
  expect(formatReadsText("text")).toBe(true);
  expect(formatReadsText("html")).toBe(true);
  expect(formatReadsText("image")).toBe(false);
  expect(formatReadsText("pdf")).toBe(false);
  expect(formatReadsText("unsupported")).toBe(false);
});
