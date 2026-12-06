// Lower case inside a title.
const minor =
  /^(a|an|and|as|at|but|by|for|from|in|into|nor|of|on|onto|or|per|the|to|via|vs|with)$/i;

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
