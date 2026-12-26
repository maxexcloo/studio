import { expect, generate, isPhone, open, test, unique } from "./fixtures";
import {
  chooseView,
  closeFilters,
  openFilters,
  pickFilter,
  searchGallery,
  viewButton,
} from "./helpers";

test("Review deals unrated results to like, dislike, skip and undo @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A triaged lagoon");
  const ids = (await generate(request, { prompt, count: 3 })).results;
  await open(page, "/images");
  await chooseView(page, "Review");
  // Searching keeps the deck to this spec's results; Enter gives a phone its toolbar back.
  const field = await searchGallery(page, prompt);
  await field.press("Enter");
  await field.blur();
  const left = viewButton(page);
  // The whole count: the unsearched deck may hold 13 or 203, and a key then judges its top card.
  await expect(left).toHaveText(/\D3 Left$/);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  // Desktop judges by key, phones by the deck's buttons.
  const judge = async (name: string, key: string) =>
    isPhone(page) ? button(name).click() : page.keyboard.press(key);
  await judge("Like", "f");
  await expect(left).toContainText("2 Left");
  await judge("Dislike", "d");
  await expect(left).toContainText("1 Left");
  await judge("Skip", "s");
  await expect(page.getByText("All Caught Up", { exact: true })).toBeVisible();
  await button("Undo").click();
  await expect(button("Skip")).toBeEnabled();
  await expect(left).toContainText("1 Left");

  // Undo shows at once and saves a moment later.
  const items = async () =>
    (
      await Promise.all(
        ids.map(
          async (id) =>
            (await (await request.get(`/api/media/${id}`)).json()) as {
              verdict: string;
              review: string;
            },
        ),
      )
    )
      .map((m) => (m.verdict === "neutral" ? `neutral, ${m.review}` : m.verdict))
      .sort();
  await expect.poll(items).toEqual(["hide", "neutral, pending", "star"]);
});

test("Review's info button opens the shown result's Details @shared", async ({ page, request }) => {
  const prompt = unique("A described delta");
  await generate(request, { prompt });
  await open(page, "/images");
  await chooseView(page, "Review");
  await (await searchGallery(page, prompt)).press("Enter");
  await expect(viewButton(page)).toHaveText(/\D1 Left$/);
  await page.getByRole("button", { name: "Details" }).first().click();
  const sheet = page.getByRole("dialog", { name: "Details" });
  await expect(sheet.getByText(prompt)).toBeVisible();
  await expect(sheet.getByRole("heading").filter({ hasText: "File" })).toBeVisible();
});

test("Review's Use Default puts back Unrated and Unviewed @shared", async ({ page, request }) => {
  await generate(request, { prompt: unique("A reviewed reef") });
  await open(page, "/images");
  await chooseView(page, "Review");
  await expect(page.getByRole("button", { name: /^Remove / })).toHaveCount(0);
  const panel = await openFilters(page);
  const reset = panel.getByRole("button", { name: "Use Default", exact: true });
  const choice = (group: string, name: string) =>
    panel
      .getByRole("radiogroup", { name: group, exact: true })
      .getByRole("radio", { name, exact: true });
  await expect(reset).toBeDisabled();
  await pickFilter(panel, "Rating", "Liked");
  await expect(reset).toBeEnabled();
  await expect(page.getByRole("button", { name: /^Remove / })).toHaveCount(0);
  await reset.click();
  await expect(choice("Rating", "Unrated")).toBeChecked();
  await expect(choice("Viewed", "Unviewed")).toBeChecked();
  await expect(reset).toBeDisabled();
  await closeFilters(panel);
});

test("Review's More menu marks older items viewed and leaves the current card @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("An aged harbour");
  const [older] = (await generate(request, { prompt })).results;
  const [newer] = (await generate(request, { prompt })).results;
  await open(page, "/images");
  await chooseView(page, "Review");
  const field = await searchGallery(page, prompt);
  await field.press("Enter");
  await field.blur();
  const left = viewButton(page);
  await expect(left).toHaveText(/\D2 Left$/);

  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Older Than Current Card", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Mark Older Viewed", exact: true })
    .getByRole("button", { name: "Mark Viewed", exact: true })
    .click();
  await expect(left).toHaveText(/\D1 Left$/);

  const stateOf = async (id: number) =>
    (await (await request.get(`/api/media/${id}`)).json()) as {
      viewedAt?: number;
      review: string;
    };
  await expect.poll(async () => (await stateOf(older)).review).toBe("reviewed");
  expect((await stateOf(older)).viewedAt).toBeTruthy();
  expect((await stateOf(newer)).review).toBe("pending");

  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Mark All Viewed", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Mark All Viewed", exact: true })
    .getByRole("button", { name: "Mark Viewed", exact: true })
    .click();
  await expect(page.getByText("All Caught Up", { exact: true })).toBeVisible();
  await expect.poll(async () => (await stateOf(newer)).review).toBe("reviewed");
});
