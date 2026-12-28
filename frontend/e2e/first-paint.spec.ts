import { expect, open, settled, test } from "./fixtures";
import { shown } from "./helpers";
import { chatWithReply, messageBox } from "./helpers-chat";

type Seen = { shift: number; moved: string[]; empty: boolean };

test("Pages paint once as they load, with nothing moving and no empty gallery first @shared", async ({
  page,
  request,
  seeded,
}) => {
  // Held back, the event stream can't bring what other specs make meanwhile, which rightly moves tiles.
  await page.route(/\/api\/events/, () => {});
  // Pinned rows sit above a long day's, so a row drawn at another height than it held moves them.
  for (let i = 0; i < 24; i++) await chatWithReply(request, `Row ${i}`, "Listed.");
  for (let i = 0; i < 4; i++) {
    const { id } = await chatWithReply(request, `Held ${i}`, "Listed.");
    await request.put(`/api/plugins/chat/conversations/${id}`, { data: { pinned: true } });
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
  // Each page's last part to arrive; Gallery's Select shows only once its counts are in.
  const select = page.getByRole("button", { name: "Select", exact: true });
  const inputs = page.getByRole("group", { name: "Generation Inputs", exact: true });
  const pages = {
    // Any tile: the seeded ones sit below the first screen once other specs have made enough.
    "/images": [select, page.locator(`a[data-id]${shown}`).first()],
    "/videos": [select],
    "/create": [select, inputs],
    "/iterate": [page.getByRole("textbox", { name: "Search Iterate", exact: true })],
    [`/chat/${seeded.conversation}`]: [messageBox(page)],
    "/administration/templates": [page.getByRole("textbox", { name: "Search Templates" })],
    "/administration/models": [
      page.getByRole("button", { name: /^More for Fixture Image/ }).first(),
    ],
    "/administration/usage": [page.getByRole("table").first()],
    "/administration/workers": [page.getByText(/Card 0 · [\d.]+ GiB Free/)],
    "/settings/appearance": [page.getByRole("radio", { name: "Dark", exact: true })],
  };
  for (const [path, last] of Object.entries(pages)) {
    await open(page, path);
    for (const part of last) await expect(part).toBeVisible();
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
    expect(seen.shift, `layout shift on ${path} by ${seen.moved.join(" ")}`).toBeLessThan(0.001);
    expect(seen.empty, `an empty gallery before ${path}'s`).toBe(false);
  }
});
