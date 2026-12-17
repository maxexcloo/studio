// Attach Files in Chat: the reference picker over the gallery and uploads.
import type { Page } from "@playwright/test";

import { expect, test, unique, upload } from "./fixtures";
import { createChat, log, messageBox, newChat, openChat, send } from "./helpers-chat";

/** Opens Attach Files, the reference picker over the gallery and uploads. */
async function attachFiles(page: Page) {
  await page.getByRole("button", { name: "Attach Files", exact: true }).click();
  return page.getByRole("dialog", { name: "Attach Files", exact: true });
}

test("Attach Files attaches gallery images from the reference picker @shared", async ({
  page,
  request,
}) => {
  await upload(request, `${unique("Attach")}.png`, [200, 40, 40]);
  const { id, title } = await createChat(request, "Attach");
  await openChat(page, { id, title });
  const picker = await attachFiles(page);
  // `pressed: false` also matches the upload tile's file input, so pick a toggle by its state.
  const pictures = picker.getByRole("group", { name: "Pictures", exact: true });
  await pictures.locator('button[aria-pressed="false"]').first().click();
  await expect(pictures.getByRole("button", { pressed: true })).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: /^Remove / })).toHaveCount(1);
  await messageBox(page).fill("fixture:reply Seen.");
  const sent = page.waitForRequest(`**/api/plugins/chat/conversations/${id}/messages`);
  await send(page).click();
  expect((await sent).postDataJSON().images).toHaveLength(1);
});

// Parity gap: an attached text file is added when sent rather than shown in the message box.
test("A text file attached to a chat message goes into it as a fenced block @shared", async ({
  page,
}) => {
  await newChat(page);
  await messageBox(page).fill("Summarise this.");
  const picker = await attachFiles(page);
  await picker.getByLabel("Upload Files", { exact: true }).setInputFiles({
    name: "shots.md",
    mimeType: "text/markdown",
    buffer: Buffer.from("# Shots\n"),
  });
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Remove shots.md", exact: true })).toBeVisible();
  await send(page).click();
  await expect(
    log(page).getByText("A deterministic Studio fixture reply.", { exact: true }),
  ).toBeVisible();
  await expect(log(page).getByText("# Shots")).toBeVisible();
});

test("A file that is neither text nor an image is refused", async ({ page }) => {
  await newChat(page);
  const picker = await attachFiles(page);
  await picker
    .getByLabel("Upload Files", { exact: true })
    .setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from([0, 1, 2]) });
  await expect(page.getByText("notes.txt isn't a text file or an image.")).toBeVisible();
});

test("The picker's rows sit one under another when it scrolls", async ({ page }) => {
  // Enough pictures to scroll, repeated in this page alone: uploads would crowd other specs' galleries.
  await page.route(/\/api\/media\?/, async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { items?: { id: number }[] };
    const items = body.items ?? [];
    const padded = Array.from({ length: 30 }, (_, i) => ({
      ...items[i % items.length],
      id: 900000 + i,
    }));
    await route.fulfill({ response, json: { ...body, items: items.length ? padded : items } });
  });
  await newChat(page);
  const picker = await attachFiles(page);
  const pictures = picker.getByRole("group", { name: "Pictures", exact: true });
  await expect(pictures.locator("button[aria-pressed]").nth(24)).toBeAttached();
  // The first tile of each of the first three rows.
  const [first, second, third] = await pictures.evaluate((grid) =>
    [0, 1, 2].map((row) => {
      const columns = getComputedStyle(grid).gridTemplateColumns.split(" ").length;
      const box = grid.children[row * columns].getBoundingClientRect();
      return { top: box.top, bottom: box.bottom };
    }),
  );
  expect(second.top).toBeGreaterThanOrEqual(first.bottom);
  expect(third.top).toBeGreaterThanOrEqual(second.bottom);
});
