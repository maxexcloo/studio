import { Lexer } from "marked";
import { describe, expect, it, vi } from "vitest";

import { openFence, tailLexer } from "./markdown-lex";

const reply = [
  "# Plan\n\nSome **bold** text costs $5 and $10, while $e^{i\\pi} + 1 = 0$ holds.\n\n",
  "1. First\n2. Second\n\n   continued\n\n",
  "```ts\nconst a = 1;\n\nconst b = 2;\n```\n\n",
  "$$\nE = mc^2\n$$\n\n",
  "| a | b |\n|---|---|\n| 1 | 2 |\n\n> quoted\n\nThe end.",
].join("");

describe("tailLexer", () => {
  it("lexes a streamed reply as it would the whole", () => {
    const lex = tailLexer(),
      whole = tailLexer();
    let tokens = lex("");
    for (let at = 1; at <= reply.length; at += 7) tokens = lex(reply.slice(0, at));
    tokens = lex(reply);
    expect(JSON.parse(JSON.stringify(tokens))).toEqual(JSON.parse(JSON.stringify(whole(reply))));
  });

  it("reads maths and leaves prices as text", () => {
    const types = (src: string) =>
      tailLexer()(src).flatMap((t) => ("tokens" in t ? (t.tokens ?? []) : [t]).map((i) => i.type));
    expect(types("costs $5 and $10")).not.toContain("math");
    expect(types("so $x^2$ and \\(y\\)")).toEqual(["text", "math", "text", "math"]);
    expect(tailLexer()("$$\nE = mc^2\n$$")[0]!.type).toBe("mathBlock");
  });

  const long = Array.from({ length: 40 }, (_, i) => `Paragraph ${i} of a long reply.`);
  it.each([
    ["Windows line ends", long.join("\r\n\r\n")],
    ["link definitions", `${long.join("\n\n")}\n\n[a]: https://a.example\n\n${long.join("\n\n")}`],
    [
      "one link defined twice",
      `[a]: https://a.example\n[A]: https://b.example\n\n${long.join("\n\n")}`,
    ],
  ])("keeps to the tail of a long reply with %s", (_, text) => {
    const lexed = vi.spyOn(Lexer.prototype, "lex");
    const lex = tailLexer();
    let most = 0,
      whole = 0;
    for (let at = 1; at <= text.length; at += 5) {
      lexed.mockClear();
      lex(text.slice(0, at));
      for (const [src] of lexed.mock.calls)
        most = Math.max(most, src.length === at ? 0 : src.length);
      if (at > 200 && lexed.mock.calls.some(([src]) => src.length > at / 2)) whole++;
    }
    lexed.mockRestore();
    expect(most).toBeLessThan(200);
    // A definition reads the whole once, as words before it may be its link.
    expect(whole).toBeLessThanOrEqual(1);
    const plain = (tokens: unknown) => JSON.parse(JSON.stringify(tokens));
    expect(plain(lex(text))).toEqual(plain(tailLexer()(text)));
  });

  it("links words to a definition that comes after them", () => {
    const text = `See [the docs][d].\n\n${long.join("\n\n")}\n\n[d]: https://d.example\n\nDone.`;
    const lex = tailLexer();
    for (let at = 1; at < text.length; at += 3) lex(text.slice(0, at));
    const [first] = lex(text) as { tokens: { type: string; href?: string }[] }[];
    expect(first!.tokens[1]).toMatchObject({ type: "link", href: "https://d.example" });
  });
});

describe("openFence", () => {
  it.each([
    ["```ts\nconst a = 1;", true],
    ["```ts\nconst a = 1;\n``", true],
    ["~~~\n```\n", true],
    ["```ts\nconst a = 1;\n```", false],
    ["```ts\nconst a = 1;\n````\n\n", false],
    ["    indented", false],
  ])("%j is open: %s", (raw, open) => expect(openFence(raw)).toBe(open));
});
