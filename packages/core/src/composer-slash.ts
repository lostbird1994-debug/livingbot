/** Keep inline mentions in the draft; only a selected skill adds a prefix. */
export function serializeComposerPrompt(draft: string, skill: { name: string } | null): string {
  const body = draft.replace(/^\s+/, "");
  if (!skill) return body.trimEnd();
  return body.trim().length > 0 ? `/${skill.name}\n${body}` : `/${skill.name}`;
}
