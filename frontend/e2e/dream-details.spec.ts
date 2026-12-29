import { expect, test, unique } from "./fixtures";
import { pick } from "./helpers";
import { showCard } from "./helpers-dream";

// Dream's cards come from a route: the fake Radiance makes none.
test.use({ serviceWorkers: "block" });

test("Dream's Details show why the card was made, then the result's details as the viewer does @shared", async ({
  page,
  request,
}) => {
  await showCard(page, request, "image");
  await page.getByRole("button", { name: "Details" }).first().click();
  const sheet = page.getByRole("dialog", { name: "Details" });
  const titles = sheet.getByRole("heading");
  await expect(titles.filter({ hasText: "Why Dream Made This" })).toBeVisible();
  await expect(titles.filter({ hasText: "File" })).toBeVisible();
  const order = await titles.allTextContents();
  expect(order.indexOf("Why Dream Made This")).toBeLessThan(order.indexOf("File"));
});

test("Collecting a waiting card from its viewer accepts it, and its menu leaves out what would fail @shared", async ({
  page,
  request,
}) => {
  const name = unique("Kept waders");
  // Dream holds a waiting card's result back from the gallery, however the viewer reads it.
  await page.route(/\/api\/media(\/\d+(\/marks)?)?(\?|$)/, async (route) => {
    // Marking it viewed changes nothing, as its answer and event would show it as kept.
    const url = route.request().url().replace("/marks", "");
    const response = await route.fetch({ url, method: "GET" });
    const body = (await response.json()) as { items?: object[] };
    const json = body.items
      ? { ...body, items: body.items.map((m) => ({ ...m, hidden: true })) }
      : { ...body, hidden: true };
    await route.fulfill({ response, json });
  });
  const sent: string[] = [];
  await page.route("**/api/plugins/dream/cards/9001/verdict", (route) => {
    sent.push(`accept ${(route.request().postDataJSON() as { action: string }).action}`);
    return route.fulfill({ json: {} });
  });
  await page.route(/\/api\/gallery\/collections$/, (route) => {
    if (route.request().method() === "POST") sent.push("collect");
    return route.continue();
  });
  await showCard(page, request, "image");
  await page.getByRole("button", { name: "Details" }).first().click();
  const sheet = page.getByRole("dialog", { name: "Details" });
  await sheet.getByRole("button", { name: "More", exact: true }).click();
  await pick(page, "Open");
  await expect(page).toHaveURL(/\/images\/\d+/);
  await page.getByRole("toolbar").getByRole("button", { name: "More", exact: true }).last().click();
  const row = (label: string) => page.getByRole("menuitem", { name: label, exact: true });
  await expect(row("Chat About This")).toBeVisible();
  await expect(row("Add to Dream Project")).toHaveCount(0);
  await row("Copy").click();
  await expect(row("Prompt")).toBeVisible();
  await expect(row("Link")).toHaveCount(0);
  await row("Add to Collection").click();
  await row("New Collection…").click();
  const form = page.getByRole("dialog", { name: "New Collection", exact: true });
  await form.getByRole("textbox", { name: "Name" }).fill(name);
  await form.getByRole("button", { name: "Create", exact: true }).click();
  await expect.poll(() => sent).toEqual(["accept keep", "collect"]);
});
