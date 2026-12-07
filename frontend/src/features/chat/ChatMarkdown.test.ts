import { MantineProvider } from "@mantine/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";

import { ChatMarkdown } from "./ChatMarkdown.tsx";

const render = (text: string) =>
  renderToStaticMarkup(createElement(MantineProvider, null, createElement(ChatMarkdown, { text })));

test("a reply's Markdown renders tables, code with Copy and links that open apart", () => {
  const html = render(
    "**Bold** and a [link](https://example.com).\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n```go\nfmt.Println()\n```",
  );
  expect(html).toContain("<strong>Bold</strong>");
  expect(html).toMatch(/<a [^>]*href="https:\/\/example.com"[^>]*target="_blank"/);
  expect(html).toContain("<table>");
  expect(html).toMatch(/<pre><code class="language-go">fmt.Println\(\)\n<\/code><\/pre>/);
  expect(html).toContain('aria-label="Copy Code"');
});

test("a reply's raw HTML shows as text and its images as links", () => {
  const html = render(
    '<img src="https://example.com/x.png" onerror="alert(1)">\n\n![A cat](https://example.com/cat.png)',
  );
  expect(html).not.toContain("<img");
  expect(html).toContain("&lt;img src=");
  expect(html).toMatch(/<a [^>]*href="https:\/\/example.com\/cat.png"[^>]*>A cat<\/a>/);
});
