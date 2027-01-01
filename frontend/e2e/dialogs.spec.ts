// What asks for something, a dialog, picker or selection bar, shuts at once, rather than when Studio
// answers what it sent, and sends it once.
import type { Page } from "@playwright/test";

import { expect, open, test, unique } from "./fixtures";
import { pick } from "./helpers";
import { chatWithReply, createChat, headerMore, openChat, withActions } from "./helpers-chat";

/** Holds every `method` request to `path`, refused once the test ends. */
async function holds(page: Page, method: string, path: string) {
  const asked = Promise.withResolvers<void>();
  const over = Promise.withResolvers<void>();
  await page.route(path, async (route) => {
    if (route.request().method() !== method) return route.fallback();
    asked.resolve();
    await over.promise;
    await route.fulfill({ status: 400, json: { error: "Refused for now" } });
  });
  return { asked: asked.promise, refuse: () => over.resolve() };
}
/** The notice that says why, as the dialog has gone. */
const refusal = (page: Page) => page.getByText("Refused for now", { exact: true }).first();
const press = (page: Page, dialog: string, action: string) =>
  page
    .getByRole("dialog", { name: dialog, exact: true })
    .getByRole("button", { name: action, exact: true })
    .click();

test("Deleting a message shuts its dialog before Studio answers @shared", async ({
  page,
  request,
}) => {
  const chat = await chatWithReply(request, "Message Gone", "To delete.");
  await openChat(page, chat);
  const held = await holds(page, "DELETE", `**/conversations/${chat.id}/messages/*`);
  const reply = await withActions(page, "To delete.");
  await reply.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  await press(page, "Delete Message", "Delete");
  await held.asked;
  await expect(page.getByRole("dialog", { name: "Delete Message", exact: true })).toBeHidden();
  held.refuse();
  await expect(refusal(page)).toBeVisible();
  await expect(reply).toBeVisible();
});

test("Deleting the open chat leaves for New Chat before Studio answers, and it can be opened again if refused @shared", async ({
  page,
  request,
}) => {
  const chat = await chatWithReply(request, "Open Gone", "Still here.");
  await openChat(page, chat);
  const held = await holds(page, "DELETE", `**/conversations/${chat.id}`);
  await headerMore(page, chat.title).click();
  await pick(page, "Delete");
  await press(page, `Delete ${chat.title}`, "Delete");
  await held.asked;
  await expect(page).toHaveURL(/\/chat\/new$/);
  await expect(page.getByRole("heading", { name: "New Chat", exact: true })).toBeVisible();
  held.refuse();
  await expect(refusal(page)).toBeVisible();
  await page.getByRole("link", { name: new RegExp(`^${chat.title} `) }).click();
  await expect(page.getByRole("heading", { name: chat.title, exact: true })).toBeVisible();
});

test("Text given to a dialog shuts it before Studio answers @shared", async ({ page, request }) => {
  const chat = await createChat(request, "Instructed");
  await openChat(page, chat);
  const held = await holds(page, "PUT", `**/api/plugins/chat/conversations/${chat.id}`);
  await page.getByRole("button", { name: "Chat Settings", exact: true }).click();
  await page.getByRole("button", { name: /^Standing Instructions…/ }).click();
  const dialog = page.getByRole("dialog", { name: "Standing Instructions", exact: true });
  await dialog.getByRole("textbox", { name: "Instructions" }).fill("Answer briefly.");
  await press(page, "Standing Instructions", "Save");
  await held.asked;
  await expect(dialog).toBeHidden();
  held.refuse();
  await expect(refusal(page)).toBeVisible();
});

test("A chat's new name shuts its dialog, and a refusal says why @shared", async ({
  page,
  request,
}) => {
  const chat = await createChat(request, "Renamed");
  await openChat(page, chat);
  const held = await holds(page, "PUT", `**/api/plugins/chat/conversations/${chat.id}`);
  await headerMore(page, chat.title).click();
  await page.getByRole("menuitem", { name: "Rename…", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Rename Chat", exact: true });
  await dialog.getByRole("textbox", { name: "Title" }).fill("Another Name");
  await press(page, "Rename Chat", "Rename");
  await held.asked;
  await expect(dialog).toBeHidden();
  held.refuse();
  await expect(refusal(page)).toBeVisible();
  await expect(page.getByRole("heading", { name: chat.title, exact: true })).toBeVisible();
});

test("An action confirmed from a menu shuts its dialog before Studio answers @shared", async ({
  page,
  request,
}) => {
  const title = unique("Board Gone");
  const { id } = await (
    await request.post("/api/plugins/storyboard/storyboards", { data: { title } })
  ).json();
  await open(page, `/storyboard/${id}`);
  const held = await holds(page, "DELETE", `**/storyboards/${id}`);
  await page
    .getByRole("dialog", { name: "Storyboard", exact: true })
    .getByRole("button", { name: "More", exact: true })
    .first()
    .click();
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  await press(page, "Delete Storyboard", "Delete");
  await held.asked;
  await expect(page.getByRole("dialog", { name: "Delete Storyboard", exact: true })).toBeHidden();
  held.refuse();
  await expect(refusal(page)).toBeVisible();
  await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
});

test("A chat's Variety shuts its picker before Studio answers @shared", async ({
  page,
  request,
}) => {
  const chat = await createChat(request, "Varied");
  await openChat(page, chat);
  const held = await holds(page, "PUT", `**/api/plugins/chat/conversations/${chat.id}`);
  await page.getByRole("button", { name: "Chat Settings", exact: true }).click();
  const variety = page.getByRole("group", { name: "Variety", exact: true });
  await variety.getByRole("button", { name: /^High/ }).click();
  await held.asked;
  await expect(variety).toBeHidden();
  held.refuse();
  await expect(refusal(page)).toBeVisible();
});

test("New Model shuts before Studio answers @shared", async ({ page }) => {
  // Adding a file needs studio-agent, which the fixtures run without.
  await page.route("**/api/settings/deployment", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), agent: true } });
  });
  const held = await holds(page, "POST", "**/api/library/install");
  await open(page, "/administration/models");
  await page.getByRole("button", { name: "New Model", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New Model", exact: true });
  await dialog
    .getByLabel("Link or Search")
    .fill("https://huggingface.co/org/repo/resolve/main/new.rad");
  await press(page, "New Model", "Install");
  await held.asked;
  await expect(dialog).toBeHidden();
  held.refuse();
  await expect(refusal(page)).toBeVisible();
});

test("A selection's Mark Reviewed ends it before Studio answers @shared", async ({
  page,
  request,
}) => {
  const words = unique("Harbour marks");
  const names = [`${words} one`, `${words} two`];
  for (const name of names)
    await request.put(`/api/library/items/styles/${name.toLowerCase().replace(/\W+/g, "-")}`, {
      data: { name, data: { kind: "change", instruction: "Add harbor fog.", group: "Scene" } },
    });
  await open(page, "/administration/templates");
  await page.getByRole("textbox", { name: "Search Templates", exact: true }).fill(words);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  for (const name of names) await page.getByText(name, { exact: true }).click();
  const marked: string[] = [];
  const over = Promise.withResolvers<void>();
  await page.route("**/api/library/reviewed/**", async (route) => {
    marked.push(route.request().url());
    await over.promise;
    await route.fallback();
  });
  const bar = page.getByRole("toolbar", { name: "Selection", exact: true });
  await bar.getByRole("button", { name: "Mark Reviewed", exact: true }).click();
  await expect.poll(() => marked.length).toBe(2);
  await expect(bar).toBeHidden();
  over.resolve();
  await expect(page.getByText(/^Not Reviewed/)).toHaveCount(0);
});

test("A pin Studio refuses says why @shared", async ({ page, request }) => {
  const chat = await chatWithReply(request, "Pinned", "Not yet.");
  await openChat(page, chat);
  const held = await holds(page, "PUT", `**/api/plugins/chat/conversations/${chat.id}`);
  await headerMore(page, chat.title).click();
  await pick(page, "Pin");
  await held.asked;
  held.refuse();
  await expect(refusal(page)).toBeVisible();
});

test.describe("With motion", () => {
  // A dialog playing its exit still has its form and buttons, which a reduced one doesn't.
  test.use({ reducedMotion: "no-preference" });

  test("Enter pressed twice in a dialog sends its text once @shared", async ({ page, request }) => {
    const chat = await createChat(request, "Renamed Once");
    await openChat(page, chat);
    const sent: unknown[] = [];
    await page.route(`**/api/plugins/chat/conversations/${chat.id}`, (route) => {
      if (route.request().method() === "PUT") sent.push(route.request().postDataJSON());
      return route.fallback();
    });
    await headerMore(page, chat.title).click();
    await pick(page, "Rename…");
    const box = page
      .getByRole("dialog", { name: "Rename Chat", exact: true })
      .getByRole("textbox", { name: "Title" });
    const title = unique("Once");
    await box.fill(title);
    // Both within one frame, before the closing dialog stops taking keys.
    await box.evaluate((field: HTMLInputElement) => {
      const { form } = field;
      form!.requestSubmit();
      form!.requestSubmit();
    });
    await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
    expect(sent).toEqual([{ title }]);
  });

  test("A second press on a dialog that chooses several runs them once @shared", async ({
    page,
  }) => {
    const asked: unknown[] = [];
    // The fixture server has one benchmark, and Run All shows from two.
    await page.route("**/api/admin/benchmarks", (route) =>
      route.fulfill({
        json: { results: [], runner: { installed: ["mediabench", "qualitybench"], runs: [] } },
      }),
    );
    await page.route("**/api/admin/benchmarks/run", (route) => {
      asked.push(route.request().postDataJSON());
      return route.fulfill({ status: 202, json: { installed: [], runs: [] } });
    });
    await open(page, "/administration/performance");
    await page.getByRole("button", { name: "Run Benchmark", exact: true }).click();
    await page.getByRole("button", { name: "Run All", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Choose Models", exact: true });
    await dialog.getByText("Fixture Image", { exact: true }).click();
    await dialog
      .getByRole("button", { name: "Run", exact: true })
      .evaluate((button: HTMLButtonElement) => {
        button.click();
        button.click();
      });
    await expect(dialog).toBeHidden();
    await expect.poll(() => asked).toEqual([{ model: "fixture-image", quick: true }]);
  });
});
