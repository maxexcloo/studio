import { Lexer, Marked, type Token, type TokenizerExtension, type Tokens } from "marked";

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
/** How much text was left as each top-level block began, by its place, during the lexing under way. */
let left: number[] = [];
/** Reads nothing itself: it hears where each block begins, which their `raw` can't tell, as marked drops and rewrites some text. */
const places: TokenizerExtension = {
  name: "places",
  level: "block",
  tokenizer(src, tokens) {
    if (tokens === this.lexer.tokens) left[tokens.length] = src.length;
    return undefined;
  },
};
// marked asks the last extension first, so `places` hears of every block.
const md = new Marked({ extensions: [mathBlock, math, places] });

const isDef = (t: Token): t is Tokens.Def => t.type === "def";

/** `src`'s blocks and where each starts in it, `defs` being the link definitions before it. */
function lexFrom(src: string, defs: Tokens.Def[]) {
  const lexer = new Lexer(md.defaults);
  for (const { tag, href, title } of defs) lexer.tokens.links[tag] = { href, title };
  left = [];
  const tokens: Token[] = [...lexer.lex(src)];
  return { tokens, starts: tokens.map((_, i) => src.length - left[i]!) };
}

/**
 * A lexer for a reply that grows at its end. Blocks before the last two are kept from the previous
 * text, as streaming only adds to them, so a long reply re-lexes its tail rather than the whole;
 * only a link definition, once it is whole, lexes all of it again, as earlier words may be its link.
 */
export function tailLexer() {
  let text = "",
    tokens: Token[] = [],
    starts: number[] = [],
    defined = new Set<string>();
  return (raw: string) => {
    // As marked reads it, so places in the text are places in what it lexes.
    const next = raw.includes("\r") ? raw.replace(/\r\n?/g, "\n") : raw;
    const keep = next.startsWith(text) ? Math.max(tokens.length - 2, 0) : 0;
    const at = keep ? starts[keep]! : 0;
    const kept = tokens.slice(0, keep);
    const tail = lexFrom(next.slice(at), kept.filter(isDef));
    tokens = [...kept, ...tail.tokens];
    starts = [...starts.slice(0, keep), ...tail.starts.map((start) => at + start)];
    const whole = tokens.filter((t) => isDef(t) && t.raw.endsWith("\n")) as Tokens.Def[];
    if (keep && whole.some((t) => !defined.has(t.tag))) ({ tokens, starts } = lexFrom(next, []));
    defined = new Set(whole.map((t) => t.tag));
    text = next;
    return tokens;
  };
}

/** Whether a code block is a fence still to be closed, as one being written is. */
export function openFence(raw: string) {
  const fence = /^ {0,3}(`{3,}|~{3,})/.exec(raw)?.[1];
  return !!fence && !new RegExp(`\\n {0,3}${fence}${fence[0]}* *\\n*$`).test(raw);
}
