/** H3's description section, which holds what the clip shows; its other sections are sound. */
const DESCRIPTION = /integrated_multimodal_description:\s*([\s\S]*?)(?:\n\s*\n|\n[a-z_]+:|$)/;

/**
 * A prompt as one plain line for a card: the descriptive part's first sentence without the
 * structure models read, such as H3's section labels, [Shot N] and cut times, <d> lines and speaker
 * tags. The whole prompt stays in Details.
 */
export function plainPrompt(prompt: string): string {
  const text = (DESCRIPTION.exec(prompt)?.[1] ?? prompt)
    .replace(/^[a-z]+(?:_[a-z]+)+:\s*/gm, "")
    .replace(/<d>\s*(?:\[[^\]]*\]\s*)?([^<]*)<\/d>/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/\[[^\]]*\]/g, "")
    .replace(/\bAt \d+:\d+(?:\.\d+)?,\s*/g, "")
    .replace(/\(S\d+(?:,\s*S\d+)*\)/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return /^.+?[.!?](?=\s|$)/.exec(text)?.[0] ?? text;
}

/** A card's short title: its plain prompt up to the first comma, colon or full stop. */
export const titleOf = (prompt: string) =>
  plainPrompt(prompt)
    .split(/[,;:]|\.(?=\s|$)/)[0]!
    .trim();
