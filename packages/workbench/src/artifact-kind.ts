/**
 * Which kind a delivered file is, for the artifact list's category filter.
 *
 * The product side answers this same question in `@livingbot/contracts`
 * (`artifact-kind.ts`). This package is type-stripped at run time and cannot import it, so the
 * table is mirrored here: a format added on one side has to be added on the other, or the list
 * and its filter disagree about what a file is.
 */
export const ARTIFACT_KINDS = [
  "image",
  "pdf",
  "word",
  "sheet",
  "slide",
  "code",
  "text",
  "video",
  "audio",
  "archive",
  "file",
] as const;

export type ArtifactKind = (typeof ARTIFACT_KINDS)[number];

const EXTENSION_KINDS: Record<string, ArtifactKind> = {
  png: "image",
  jpg: "image",
  jpeg: "image",
  gif: "image",
  webp: "image",
  avif: "image",
  heic: "image",
  heif: "image",
  bmp: "image",
  tif: "image",
  tiff: "image",
  svg: "image",
  pdf: "pdf",
  doc: "word",
  docx: "word",
  rtf: "word",
  odt: "word",
  pages: "word",
  wps: "word",
  xls: "sheet",
  xlsx: "sheet",
  csv: "sheet",
  tsv: "sheet",
  ods: "sheet",
  numbers: "sheet",
  ppt: "slide",
  pptx: "slide",
  odp: "slide",
  key: "slide",
  md: "text",
  markdown: "text",
  txt: "text",
  log: "text",
  html: "code",
  htm: "code",
  css: "code",
  js: "code",
  mjs: "code",
  ts: "code",
  tsx: "code",
  jsx: "code",
  json: "code",
  py: "code",
  rs: "code",
  go: "code",
  java: "code",
  sh: "code",
  sql: "code",
  yml: "code",
  yaml: "code",
  toml: "code",
  xml: "code",
  mp4: "video",
  mov: "video",
  webm: "video",
  mkv: "video",
  avi: "video",
  mp3: "audio",
  wav: "audio",
  m4a: "audio",
  aac: "audio",
  ogg: "audio",
  flac: "audio",
  zip: "archive",
  tar: "archive",
  gz: "archive",
  tgz: "archive",
  rar: "archive",
  "7z": "archive",
};

type MimeKindRule = {
  kind: ArtifactKind;
  exact?: string;
  prefix?: string;
  contains?: string;
};

/** Tried in order, first match wins; an exact match beats a broader prefix. */
const MIME_KIND_RULES: readonly MimeKindRule[] = [
  { kind: "pdf", exact: "application/pdf" },
  { kind: "image", prefix: "image/" },
  { kind: "video", prefix: "video/" },
  { kind: "audio", prefix: "audio/" },
  { kind: "sheet", exact: "text/csv" },
  { kind: "code", exact: "text/html" },
  { kind: "text", prefix: "text/" },
  { kind: "word", contains: "wordprocessingml" },
  { kind: "word", contains: "msword" },
  { kind: "sheet", contains: "spreadsheetml" },
  { kind: "sheet", contains: "ms-excel" },
  { kind: "slide", contains: "presentationml" },
  { kind: "slide", contains: "ms-powerpoint" },
  { kind: "code", contains: "javascript" },
  { kind: "code", contains: "json" },
  { kind: "code", contains: "xml" },
  { kind: "archive", contains: "zip" },
];

/** The extension as the file name spells it, or "" when it has none worth trusting. */
export function artifactExtension(name: string): string {
  const dot = name.lastIndexOf(".");
  if (dot < 0) return "";
  const extension = name.slice(dot + 1).toLowerCase();
  return /^[a-z0-9]{1,5}$/.test(extension) ? extension : "";
}

function kindFromMime(mimeType: string): ArtifactKind {
  const mime = mimeType.toLowerCase();
  for (const rule of MIME_KIND_RULES) {
    if (rule.exact !== undefined && mime === rule.exact) return rule.kind;
    if (rule.prefix !== undefined && mime.startsWith(rule.prefix)) return rule.kind;
    if (rule.contains !== undefined && mime.includes(rule.contains)) return rule.kind;
  }
  return "file";
}

export function artifactKind(mediaType: string, name: string): ArtifactKind {
  return EXTENSION_KINDS[artifactExtension(name)] ?? kindFromMime(mediaType);
}

export function isArtifactKind(value: string): value is ArtifactKind {
  return (ARTIFACT_KINDS as readonly string[]).includes(value);
}
