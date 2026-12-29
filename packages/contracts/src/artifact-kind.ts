/**
 * What kind of file an artifact is, for the list icon, the badge beside it, and the filter.
 *
 * The stored media type is often generic (`application/octet-stream`) or a long vendor string
 * (`application/vnd.openxmlformats-…presentation`), so the file's own extension is the better
 * signal and the media type is only the fallback.
 *
 * This lives in contracts because the list filters by kind on the server: the SQL predicate is
 * derived from these same tables, so a name classified here as "image" is the one the server
 * returns for "image".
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

export const EXTENSION_KINDS: Record<string, ArtifactKind> = {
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

export type MimeKindRule = {
  kind: ArtifactKind;
  /** Matches the whole media type. */
  exact?: string;
  /** Matches every media type starting with this. */
  prefix?: string;
  /** Matches a vendor type that carries this fragment. */
  contains?: string;
};

/** Tried in order, first match wins; an exact match beats a broader prefix. */
export const MIME_KIND_RULES: readonly MimeKindRule[] = [
  { kind: "pdf", exact: "application/pdf" },
  { kind: "image", prefix: "image/" },
  { kind: "video", prefix: "video/" },
  { kind: "audio", prefix: "audio/" },
  { kind: "sheet", exact: "text/csv" },
  { kind: "code", exact: "text/html" },
  // Everything else readable as text — markdown, plain text, source — is its own kind.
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

const MIME_LABELS: Record<string, string> = {
  "text/html": "HTML",
  "text/markdown": "MD",
  "text/plain": "TXT",
  "text/csv": "CSV",
  "application/pdf": "PDF",
  "application/json": "JSON",
  "application/zip": "ZIP",
  "application/msword": "DOC",
  "application/vnd.ms-excel": "XLS",
  "application/vnd.ms-powerpoint": "PPT",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "DOCX",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "XLSX",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "PPTX",
};

/** The extension as the file name spells it, or "" when it has none worth trusting. */
export function artifactExtension(name: string): string {
  const dot = name.lastIndexOf(".");
  if (dot < 0) return "";
  // Only a short alphanumeric tail counts; "20261111171627" after a dot is part of the name.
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

export function artifactKind(mimeType: string, name: string): ArtifactKind {
  return EXTENSION_KINDS[artifactExtension(name)] ?? kindFromMime(mimeType);
}

/** The badge text: the file's own extension when it has one, otherwise a short media type. */
export function artifactLabel(mimeType: string, name: string): string {
  const extension = artifactExtension(name);
  if (extension) return extension.toUpperCase();
  const mime = mimeType.toLowerCase();
  const known = MIME_LABELS[mime];
  if (known) return known;
  const slash = mime.indexOf("/");
  const tail = slash === -1 ? mime : mime.slice(slash + 1);
  const short = tail.split("+")[0]?.replace(/^x-/, "") ?? "";
  return short && short !== "octet-stream" ? short.toUpperCase().slice(0, 6) : "FILE";
}
