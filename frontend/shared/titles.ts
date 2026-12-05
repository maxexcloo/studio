/** Short Title Case titles: the ones text models write for gallery items, sets and labels, and the stand-in until they have. */

/** How every title writer asks for one. */
export const titleRule =
  "a Title Case title of two to five words naming the concrete subject and a distinguishing action, setting or detail, without generation settings or batch labels";

// Lower case inside a title.
const minor =
  /^(a|an|and|as|at|but|by|for|from|in|into|nor|of|on|onto|or|per|the|to|via|vs|with)$/i;
// Where a phrase can end before the next begins: a shortened title stops before one of these.
const boundary =
  /^(a|an|and|as|at|but|by|for|from|in|into|nor|of|on|onto|or|per|the|to|via|vs|with|above|across|after|against|along|among|around|before|behind|below|beneath|beside|between|beyond|during|holding|inside|near|outside|over|through|under|underneath|while|wearing|within|without)$/i;

const videoPromptWrapper =
  /^(?:(?:integrated[ _]*multimodal[ _]*description)\b\s*:?\s*(?:(?:\[shot\s*\d+\]|shot\s+\d+\b)\s*)?|\[shot\s*\d+\]\s*)?(?:live-action,\s*)?/i;

/** The description in a prompt, without the technical header some video models expect. */
export function promptDescription(prompt: unknown) {
  return String(prompt || "")
    .trim()
    .replace(videoPromptWrapper, "")
    .trim();
}

/** Title Case: each word capitalised, minor words lower case except first and last. */
export function titleCase(text: string) {
  const words = text.trim().split(/\s+/).filter(Boolean);
  return words
    .map((word, index) =>
      index > 0 && index < words.length - 1 && minor.test(word)
        ? word.toLowerCase()
        : // A word with its own capitals (NASA, iPhone) or a version (v1.0) keeps its case.
          /\p{Lu}|\d/u.test(word)
          ? word
          : word.replace(/(^|[-/])\p{L}/gu, (letter) => letter.toUpperCase()),
    )
    .join(" ");
}

/**
 * At most `max` words, shortened by whole phrases rather than cut mid-phrase: it ends before the
 * last phrase boundary that fits ("Red Barn by the River beneath Storm Clouds" is "Red Barn by the
 * River"), or with none, keeps the noun phrase's last words, where English puts its head ("Tiny
 * Sleeping Maltese Shih Tzu Puppy" is "Sleeping Maltese Shih Tzu Puppy").
 */
function shorten(words: string[], max: number) {
  if (words.length <= max) return words;
  for (let end = max; end > 0; end--)
    if (boundary.test(words[end])) {
      const kept = words.slice(0, end);
      // Never end on a word that starts the phrase cut off ("Lighthouse at Dusk Over").
      while (kept.length > 1 && boundary.test(kept.at(-1)!)) kept.pop();
      return kept;
    }
  return words.slice(-max);
}

const numberedRun =
  /(?:\bbatch|^(?:run|set)|\b(?:variety|test|sample|generation) (?:run|set))\s+#?\d+$/i;

export function placeholderTitle(title: unknown) {
  const text = String(title || "").trim();
  return (
    numberedRun.test(text) ||
    /^(?:(?:candid|cinematic|close-up|documentary|dslr|full-color|high-resolution|photorealistic|realistic|studio|wide-angle)\s+)+(?:image|photo(?:graph)?|portrait|shot|snapshot)$/i.test(
      text,
    ) ||
    /^(?:untitled(?: (?:chat|set|generation|result))?|(?:ai )?(?:images?|videos?|pictures?|photos?|portraits?|results?|outputs?)|generation|batch|set|run|test|comparison|variant|variation|draft|more like this)(?:\s+#?\d+)?$/i.test(
      text,
    )
  );
}

const promptLead =
  /^(?:please\s+)?(?:generate|create|make|draw|render)\s+(?:(?:an?|some|\d+)\s+)?(?:images?|pictures?|photos?|illustrations?|videos?)\s+(?:of\s+)?/i;
// Framing and medium introduce the subject in many prompts, but do not name it.
const compositionLead =
  /^(?:an?\s+)?(?:(?:aerial|candid|cinematic|documentary|dslr|establishing|eye-level|full-body|full-length|medium|photorealistic|tight|wide|[a-z]+-angle)[, ]+)*(?:close-up|image|photo(?:graph)?|portrait|shot|snapshot|view)(?:\s+(?:of|showing|featuring)\s+|,\s*)/i;

/** A prompt's first clause, without weights, tags or request wording, as a title; empty for an empty prompt. */
export function promptWords(prompt: unknown) {
  const text = promptDescription(prompt)
    .replace(/<[^>]*>/g, " ")
    .replace(/[()[\]{}]/g, "")
    .replace(/:\s*-?\d+(\.\d+)?/g, "")
    .trim();
  const subject = text.replace(promptLead, "").replace(compositionLead, "");
  const clause = (subject.split(/[,.;|!?\n]/)[0].trim() || subject).replace(/\s+/g, " ");
  return replyTitle(clause.replace(/^(?:an?|the)\s+/i, ""));
}

/** Text as a Title Case title of at most `max` words, shortened by whole phrases. */
export function shortTitle(text: string, max = 5) {
  return titleCase(shorten(text.trim().split(/\s+/).filter(Boolean), max).join(" "));
}

/** A model's reply as a title: its first line, at most five words, without quotes or a label. */
export function replyTitle(reply: unknown) {
  const title = promptDescription(
    String(reply || "")
      .trim()
      .replace(/^title:\s*/i, ""),
  )
    .split("\n")[0]
    .replace(/["'\u201c\u201d\u2018\u2019*_`#]/g, "")
    .replace(/[\s.,;:!?-]+$/, "");
  return placeholderTitle(title) ? "" : shortTitle(title);
}
