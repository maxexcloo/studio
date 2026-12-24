import { describe, expect, it } from "vitest";

import { tailLexer } from "./markdown-lex";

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
});
