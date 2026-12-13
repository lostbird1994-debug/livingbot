/** How a file is shown beside the chat. Only the formats the app can actually render get a viewer. */
export type DocumentFormat =
  | "markdown"
  | "text"
  | "html"
  | "image"
  | "pdf"
  | "video"
  | "audio"
  | "office"
  | "unsupported";

/** Extensions worth showing as plain text when a file arrives without a usable MIME type. */
const TEXT_EXTENSIONS =
  /\.(md|markdown|txt|log|csv|tsv|json|jsonc|jsonl|ya?ml|toml|ini|cfg|conf|env|properties|xml|css|scss|less|js|jsx|mjs|cjs|ts|tsx|vue|svelte|py|rb|rs|go|java|kt|kts|swift|m|mm|c|h|cc|cpp|hpp|cs|php|pl|lua|r|jl|sh|bash|zsh|fish|ps1|bat|sql|graphql|gql|proto|diff|patch|gitignore|dockerignore|editorconfig)$/i;

/** Formats only this computer's Office engine can lay out; the page never decodes them itself. */
const OFFICE_EXTENSIONS =
  /\.(doc|docx|dot|dotx|docm|dotm|wps|wpt|xls|xlsx|xlt|xltx|xlsm|xltm|ppt|pptx|pps|ppsx|ppsm|pot|potx|potm)$/i;

/**
 * Image names a file can carry without a MIME type. Only what the page can actually draw:
 * HEIC and TIFF are left out because framing them would show an empty frame.
 */
const IMAGE_EXTENSIONS = /\.(png|jpe?g|gif|webp|avif|bmp|ico|svg)$/i;

/**
 * The viewer for a name and MIME type. A MIME type is the better answer when the file has one;
 * a folder listing carries none, so the name answers instead.
 */
export function documentFormat(name: string, mimeType?: string): DocumentFormat {
  const type = mimeType?.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  if (type === "text/markdown" || /\.(md|markdown)$/i.test(name)) return "markdown";
  if (type === "text/html" || type === "application/xhtml+xml" || /\.html?$/i.test(name))
    return "html";
  if (type === "application/pdf" || /\.pdf$/i.test(name)) return "pdf";
  if (type.startsWith("image/")) return "image";
  if (type.startsWith("video/")) return "video";
  if (type.startsWith("audio/")) return "audio";
  // A folder listing has no MIME type, and SVG is often labelled text/xml, so the name decides.
  if (IMAGE_EXTENSIONS.test(name)) return "image";
  if (OFFICE_EXTENSIONS.test(name)) return "office";
  if (
    type.startsWith("text/") ||
    type === "application/json" ||
    type === "application/xml" ||
    type === "application/x-yaml" ||
    type === "application/javascript" ||
    TEXT_EXTENSIONS.test(name)
  )
    return "text";
  return "unsupported";
}

/** Files whose viewer reads the decoded text rather than raw bytes. */
export function formatReadsText(format: DocumentFormat): boolean {
  return format === "markdown" || format === "text" || format === "html";
}

/**
 * Whether a file of this format can be shown beside the chat. Every source hands over its
 * bytes, so the answer depends on the format alone — not on whether the file is text.
 */
export function previewsInPanel(format: DocumentFormat): boolean {
  return format !== "unsupported";
}
