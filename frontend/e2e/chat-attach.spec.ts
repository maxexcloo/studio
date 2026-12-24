// Attach Files in Chat: the reference picker over the gallery and uploads.
import type { Locator, Page } from "@playwright/test";

import { expect, test, unique, upload } from "./fixtures";
import { createChat, log, messageBox, newChat, openChat, send, withActions } from "./helpers-chat";

/** Opens Attach Files, the reference picker over the gallery and uploads. */
async function attachFiles(page: Page) {
  await page.getByRole("button", { name: "Attach Files", exact: true }).click();
  return page.getByRole("dialog", { name: "Attach Files", exact: true });
}

/** Upload's file input, beside the picker's search. */
async function uploadInput(picker: Locator) {
  const input = picker.getByLabel("Upload Files", { exact: true });
  await input.focus();
  return input;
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
  // A picture that isn't square fills its square cropped, never stretched.
  await expect(
    page.getByRole("link", { name: "Open Image", exact: true }).locator("img"),
  ).toHaveCSS("object-fit", "cover");
});

// An attached text file is added when sent rather than shown in the message box.
test("A text file attached to a chat message goes with it and opens from its chip @shared", async ({
  page,
}) => {
  await newChat(page);
  await messageBox(page).fill("Summarise this.");
  const picker = await attachFiles(page);
  await (
    await uploadInput(picker)
  ).setInputFiles({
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
  const chip = log(page).getByRole("link", { name: "shots.md" });
  await expect(chip).toBeVisible();
  const file = await page.request.get((await chip.getAttribute("href"))!);
  expect(await file.text()).toBe("# Shots\n");
  // An edited message keeps its file.
  await (
    await withActions(page, "Summarise this.")
  )
    .getByRole("button", { name: "Edit", exact: true })
    .click();
  await page.getByRole("textbox", { name: "Edit Message", exact: true }).fill("Shorten this.");
  await page.getByRole("button", { name: "Send", exact: true }).first().click();
  await expect(log(page).getByText("Shorten this.", { exact: true })).toBeVisible();
  await expect(chip).toBeVisible();
});

test("A file that is neither text nor an image is refused", async ({ page }) => {
  await newChat(page);
  const picker = await attachFiles(page);
  await (
    await uploadInput(picker)
  ).setInputFiles({
    name: "notes.txt",
    mimeType: "text/plain",
    buffer: Buffer.from([0xff, 0xfe, 0]),
  });
  await expect(page.getByText(/^notes\.txt: Attach a PDF or a text file/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Remove notes.txt" })).toBeHidden();
});

test("A PDF is offered only to a model that reads PDFs, and a refusal shows on it", async ({
  page,
}) => {
  // The fake Radiance's chat model reads no PDFs, so its card says it does and the send refuses.
  await page.route("**/api/plugins/chat/models", async (route) => {
    const models = await (await route.fetch()).json();
    for (const m of models.data) m.capabilities = { ...m.capabilities, documents: true };
    await route.fulfill({ json: models });
  });
  await page.route("**/api/plugins/chat/conversations/*/messages", (route) =>
    route.request().method() === "POST"
      ? route.fulfill({
          status: 400,
          json: { error: "This text model cannot read PDFs", field: "files" },
        })
      : route.fallback(),
  );
  await newChat(page);
  await messageBox(page).fill("Read this.");
  const picker = await attachFiles(page);
  const upload = await uploadInput(picker);
  await expect(upload).toHaveAttribute("accept", /application\/pdf/);
  await upload.setInputFiles({
    name: "brief.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-1.4\n%%EOF\n"),
  });
  await page.keyboard.press("Escape");
  await send(page).click();
  await expect(page.getByText("This text model cannot read PDFs").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Remove brief.pdf" })).toBeVisible();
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
