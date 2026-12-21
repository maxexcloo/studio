import { expect, open, settled, test } from "./fixtures";
import { tile } from "./helpers";
import { messageBox } from "./helpers-chat";

type Seen = { shift: number; empty: boolean };

test("Pages paint once as they load, with nothing moving and no empty gallery first @shared", async ({
  page,
  seeded,
}) => {
  // Held back, the event stream can't bring what other specs make meanwhile, which rightly moves tiles.
  await page.route(/\/api\/events/, () => {});
  await page.addInitScript(() => {
    const seen: Seen = { shift: 0, empty: false };
    Object.assign(window, { seen });
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries())
        seen.shift += (entry as unknown as { value: number }).value;
    }).observe({ type: "layout-shift", buffered: true });
    new MutationObserver(() => {
      seen.empty ||= document.documentElement.textContent!.includes("No images yet");
    }).observe(document, { childList: true, subtree: true });
  });
  // Each page's last part to arrive; Gallery's Select shows only once its counts are in.
  const select = page.getByRole("button", { name: "Select", exact: true });
  const inputs = page.getByRole("group", { name: "Generation Inputs", exact: true });
  const pages = {
    "/images": [select, tile(page, seeded.media[0]!)],
    "/videos": [select],
    "/create": [select, inputs],
    "/iterate": [inputs],
    [`/chat/${seeded.conversation}`]: [messageBox(page)],
    "/library/templates": [page.getByRole("textbox", { name: "Search Templates" })],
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
    expect(seen.shift, `layout shift on ${path}`).toBeLessThan(0.001);
    expect(seen.empty, `an empty gallery before ${path}'s`).toBe(false);
  }
});
