import type { Page } from "@playwright/test";

import { expect, open, type Seeded, settled, test } from "./fixtures";
import { shown } from "./helpers";
import { chatWithReply, messageBox } from "./helpers-chat";

type Seen = { shift: number; moved: string[]; empty: boolean };

// Each page's last part to arrive; Gallery's Select shows only once its counts are in.
const select = (page: Page) => page.getByRole("button", { name: "Select", exact: true });
const pages: Record<
  string,
  { path: string | ((seeded: Seeded) => string); last: (page: Page) => ReturnType<typeof select>[] }
> = {
  Images: {
    path: "/images",
    // Any tile: the seeded ones sit below the first screen once other specs have made enough.
    last: (page) => [select(page), page.locator(`a[data-id]${shown}`).first()],
  },
  Videos: { path: "/videos", last: (page) => [select(page)] },
  Create: {
    path: "/create",
    last: (page) => [
      select(page),
      page.getByRole("group", { name: "Generation Inputs", exact: true }),
    ],
  },
  Iterate: {
    path: "/iterate",
    last: (page) => [page.getByRole("textbox", { name: "Search Chat", exact: true })],
  },
  Chat: { path: (seeded) => `/chat/${seeded.conversation}`, last: (page) => [messageBox(page)] },
  Templates: {
    path: "/administration/templates",
    last: (page) => [page.getByRole("textbox", { name: "Search Templates" })],
  },
  Models: {
    path: "/administration/models",
    last: (page) => [page.getByRole("button", { name: /^More for Fixture Image/ }).first()],
  },
  Usage: { path: "/administration/usage", last: (page) => [page.getByRole("table").first()] },
  Workers: {
    path: "/administration/workers",
    last: (page) => [page.getByRole("button", { name: "Pause Images", exact: true })],
  },
  Appearance: {
    path: "/settings/appearance",
    last: (page) => [page.getByRole("radio", { name: "Dark", exact: true })],
  },
};

// A test each: every page loads Studio afresh, too much for one test's time on a busy runner.
for (const [name, { path, last }] of Object.entries(pages))
  test(`${name} paints once as it loads, with nothing moving and no empty gallery first @shared`, async ({
    page,
    request,
    seeded,
  }) => {
    // Held back, the event stream can't bring what other specs make meanwhile, which rightly moves tiles.
    await page.route(/\/api\/events/, () => {});
    if (name === "Chat") {
      // Pinned rows sit above a long day's, so a row drawn at another height than it held moves them.
      for (let i = 0; i < 24; i++) await chatWithReply(request, `Row ${i}`, "Listed.");
      for (let i = 0; i < 4; i++) {
        const { id } = await chatWithReply(request, `Held ${i}`, "Listed.");
        await request.put(`/api/plugins/chat/conversations/${id}`, { data: { pinned: true } });
      }
    }
    await page.addInitScript(() => {
      const seen: Seen = { shift: 0, moved: [], empty: false };
      Object.assign(window, { seen });
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries() as unknown as {
          value: number;
          sources: { node: Node | null }[];
        }[]) {
          seen.shift += entry.value;
          // What moved, as its own tag, so a failure names it.
          for (const { node } of entry.sources)
            seen.moved.push(
              node instanceof Element
                ? (node.cloneNode(false) as Element).outerHTML.slice(0, 200)
                : String(node?.nodeName),
            );
        }
      }).observe({ type: "layout-shift", buffered: true });
      new MutationObserver(() => {
        seen.empty ||= document.documentElement.textContent!.includes("No Images");
      }).observe(document, { childList: true, subtree: true });
    });
    const address = typeof path === "string" ? path : path(seeded);
    await open(page, address);
    for (const part of last(page)) await expect(part).toBeVisible();
    await settled(page);
    // A shift reaches the observer after the frame that makes it.
    const seen = await page.evaluate(
      () =>
        new Promise<Seen>((resolve) =>
          requestAnimationFrame(() =>
            requestAnimationFrame(() => resolve((window as unknown as { seen: Seen }).seen)),
          ),
        ),
    );
    expect(seen.shift, `layout shift on ${address} by ${seen.moved.join(" ")}`).toBeLessThan(0.001);
    // Its placeholder is as tall as what loads. Too small a move for the limit alone, one passes until
    // something else moves in the same frame, which multiplies the two.
    expect(
      seen.moved.filter((tag) => tag.includes("composer-dock")),
      `the composer moving on ${address}`,
    ).toEqual([]);
    expect(seen.empty, `an empty gallery before ${address}'s`).toBe(false);
  });
