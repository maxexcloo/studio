import { Marked, type Token, type TokenizerExtension } from "marked";

/** Maths on lines of its own: `$$…$$` or `\[…\]`. */
const mathBlock: TokenizerExtension = {
  name: "mathBlock",
  level: "block",
  start: (src) => /^ {0,3}(?:\$\$|\\\[)/m.exec(src)?.index,
  tokenizer(src) {
    const m = /^ {0,3}(?:\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\])[ \t]*(?:\n+|$)/.exec(src);
    if (m) return { type: "mathBlock", raw: m[0], text: (m[1] ?? m[2]!).trim() };
  },
};
/** Maths in a line: `$…$`, which can't open on a space or close before a digit, so prices stay text, or `\(…\)`; `$$…$$` displays. */
const math: TokenizerExtension = {
  name: "math",
  level: "inline",
  start: (src) => /\$|\\\(/.exec(src)?.index,
  tokenizer(src) {
    const m =
      /^(?:\$\$([\s\S]+?)\$\$|\$(?![\s$])((?:\\.|[^\\$\n])+?)(?<!\s)\$(?!\d)|\\\(([\s\S]+?)\\\))/.exec(
        src,
      );
    if (m)
      return { type: "math", raw: m[0], text: (m[1] ?? m[2] ?? m[3]!).trim(), display: !!m[1] };
  },
};
const md = new Marked({ extensions: [mathBlock, math] });

/**
 * A lexer for a reply that grows at its end. Blocks before the last two are kept from the previous
 * text, as streaming only adds to them, so a long reply re-lexes its tail rather than the whole.
 */
export function tailLexer() {
  let text = "",
    tokens: Token[] = [];
  return (next: string) => {
    let keep = 0,
      at = 0;
    // Kept blocks must cover the text exactly; anything else lexes it all again.
    if (next.startsWith(text) && tokens.reduce((n, t) => n + t.raw.length, 0) === text.length) {
      keep = Math.max(tokens.length - 2, 0);
      for (const t of tokens.slice(0, keep)) at += t.raw.length;
    }
    tokens = [...tokens.slice(0, keep), ...md.lexer(next.slice(at))];
    text = next;
    return tokens;
  };
}
