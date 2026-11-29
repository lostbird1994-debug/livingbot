/** How a file is shown beside the chat. Only the formats the app can actually render get a viewer. */
export type DocumentFormat =
  | "markdown"
  | "text"
  | "html"
  | "image"
  | "pdf"
  | "video"
  | "audio"
  | "unsupported";

/** Extensions worth showing as plain text when a file arrives without a usable MIME type. */
const TEXT_EXTENSIONS =
  /\.(md|markdown|txt|log|csv|tsv|json|jsonc|jsonl|ya?ml|toml|ini|cfg|conf|env|properties|xml|css|scss|less|js|jsx|mjs|cjs|ts|tsx|vue|svelte|py|rb|rs|go|java|kt|kts|swift|m|mm|c|h|cc|cpp|hpp|cs|php|pl|lua|r|jl|sh|bash|zsh|fish|ps1|bat|sql|graphql|gql|proto|diff|patch|gitignore|dockerignore|editorconfig)$/i;

/**
 * The viewer for a name and MIME type. Images, PDF, audio and video need the file's bytes, so
 * they are only reachable for artifacts; everything text is readable from either source.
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
  // SVG is delivered as an image by name even when the server labels it text/xml.
  if (/\.svg$/i.test(name)) return "image";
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
