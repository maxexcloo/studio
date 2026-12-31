import { expect, generate, open, test, unique } from "./fixtures";
import { viewerReady } from "./helpers";

test("Recent pins the current prompt from its footer @shared", async ({ page }) => {
  const prompt = unique("A pinned lantern");
  await open(page, "/create");
  await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
  await page.getByRole("button", { name: "Recent", exact: true }).click();
  const recent = page.getByRole("dialog", { name: "Recent", exact: true });
  await expect(recent.getByRole("button", { name: "Clear All", exact: true })).toBeVisible();
  await recent.getByRole("button", { name: "Pin Current", exact: true }).click();
  await recent.getByRole("textbox", { name: "Search Recent Prompts", exact: true }).fill(prompt);
  await expect(recent.getByText(prompt, { exact: true })).toBeVisible();
});

test("Recent swaps a replaced draft back in from Earlier Drafts @shared", async ({
  page,
  request,
}) => {
  const typed = unique("A typed harbour"),
    made = unique("A recreated meadow");
  const [id] = (await generate(request, { prompt: made })).results;
  await open(page, "/create");
  const prompt = page.getByRole("textbox", { name: "Prompt", exact: true }).first();
  await prompt.fill(typed);
  await open(page, `/images/${id}`);
  await viewerReady(page);
  await page.keyboard.press("p");
  await expect(prompt).toHaveValue(made);
  const recent = page.getByRole("dialog", { name: "Recent", exact: true });
  const earlier = recent.getByRole("list", { name: "Earlier Drafts", exact: true });
  await page.getByRole("button", { name: "Recent", exact: true }).click();
  await earlier.getByText(typed, { exact: true }).click();
  await expect(prompt).toHaveValue(typed);
  await page.getByRole("button", { name: "Recent", exact: true }).click();
  await expect(earlier.getByText(made, { exact: true })).toBeVisible();
  await expect(earlier.getByText(typed, { exact: true })).toBeHidden();
});

test("Up in an empty prompt opens Recent on the newest prompt and Enter loads it @shared", async ({
  page,
}) => {
  const record = { field: "prompt", kind: "image", model: "", uses: 1 };
  await page.route(/\/api\/prompts\?/, (route) =>
    route.fulfill({
      json: [
        { ...record, id: 1, prompt: "A pinned kestrel", pinned: true, updatedAt: 1 },
        { ...record, id: 2, prompt: "A newest wren", pinned: false, updatedAt: Date.now() },
      ],
    }),
  );
  await open(page, "/create");
  const prompt = page.getByRole("textbox", { name: "Prompt", exact: true });
  await prompt.fill("");
  await page.keyboard.press("ArrowUp");
  const recent = page.getByRole("dialog", { name: "Recent", exact: true });
  await expect(recent.locator("[data-highlighted]")).toContainText("A newest wren");
  await page.keyboard.press("Enter");
  await expect(prompt).toHaveValue("A newest wren");
});

test("Each kind keeps its own Recent @shared", async ({ page }) => {
  const still = unique("A still orchard"),
    clip = unique("A drifting orchard");
  await open(page, "/create");
  const prompt = page.getByRole("textbox", { name: "Prompt", exact: true });
  const recent = page.getByRole("dialog", { name: "Recent", exact: true });
  const search = recent.getByRole("textbox", { name: "Search Recent Prompts", exact: true });
  const pin = async (text: string) => {
    await prompt.fill(text);
    await page.getByRole("button", { name: "Recent", exact: true }).click();
    await recent.getByRole("button", { name: "Pin Current", exact: true }).click();
    await search.fill("orchard");
    await expect(recent.getByText(text, { exact: true })).toBeVisible();
  };
  await pin(still);
  await page.keyboard.press("Escape");
  await page
    .getByRole("navigation", { name: "Output", exact: true })
    .getByRole("link", { name: "Video", exact: true })
    .click();
  await pin(clip);
  await expect(recent.getByText(still, { exact: true })).toBeHidden();
});

test("An empty Recent says when it is off, and leads to its setting @shared", async ({ page }) => {
  let promptHistory = false;
  await page.route("**/api/preferences", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), promptHistory } });
  });
  await page.route(/\/api\/prompts\?/, (route) => route.fulfill({ json: [] }));
  const recent = page.getByRole("dialog", { name: "Recent", exact: true });
  const start = async () => {
    await open(page, "/create");
    await page.getByRole("button", { name: "Recent", exact: true }).click();
  };
  await start();
  await recent.getByRole("link", { name: "Recent Prompts Is Off", exact: true }).click();
  await expect(page).toHaveURL(/\/settings\/account$/);
  await expect(page.getByRole("switch", { name: "Recent Prompts", exact: true })).not.toBeChecked();
  // On, it only has none yet.
  promptHistory = true;
  await start();
  await expect(recent.getByText("No Recent Prompts", { exact: true })).toBeVisible();
});
