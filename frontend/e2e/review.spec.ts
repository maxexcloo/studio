import { expect, generate, isPhone, open, test, unique } from "./fixtures";
import { searchGallery, viewButton } from "./helpers";

test("Review Unrated deals unrated results to like, dislike, skip and undo @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A triaged lagoon");
  const ids = (await generate(request, { prompt, count: 3 })).results;
  await open(page, "/images");
  await page.getByRole("button", { name: "Review Unrated", exact: true }).click();
  // Searching keeps the deck to this spec's results; Enter gives a phone its toolbar back.
  const field = await searchGallery(page, prompt);
  await field.press("Enter");
  await field.blur();
  const left = viewButton(page);
  await expect(left).toContainText("3 Left");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  // Desktop judges by key, phones by the deck's buttons.
  const judge = async (name: string, key: string) =>
    isPhone(page) ? button(name).click() : page.keyboard.press(key);
  await judge("Like", "f");
  await expect(left).toContainText("2 Left");
  await judge("Dislike", "d");
  await expect(left).toContainText("1 Left");
  await judge("Skip", "s");
  await expect(page.getByText("All caught up.")).toBeVisible();
  await button("Undo").click();
  await expect(button("Skip")).toBeEnabled();
  await expect(left).toContainText("1 Left");

  const items = await Promise.all(
    ids.map(
      async (id) =>
        (await request.get(`/api/media/${id}`)).json() as Promise<{
          verdict: string;
          review: string;
        }>,
    ),
  );
  expect(items.map((m) => m.verdict).sort()).toEqual(["hide", "neutral", "star"]);
  expect(items.find((m) => m.verdict === "neutral")?.review).toBe("pending");
});
