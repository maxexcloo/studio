import { expect, generate, isPhone, open, test, unique } from "./fixtures";
import { tile } from "./helpers";

test("A hovered tile likes and dislikes from its own buttons", async ({ page, request }) => {
  test.skip(isPhone(page), "Tile buttons show for a hovering pointer");
  const [starred] = (await generate(request, { prompt: unique("A starred pier") })).results;
  const [hidden] = (await generate(request, { prompt: unique("A hidden pier") })).results;
  await open(page, "/images");
  await tile(page, starred!).hover();
  await tile(page, starred!).getByRole("button", { name: "Like", exact: true }).click();
  await expect(
    tile(page, starred!).getByRole("button", { name: "Unlike", exact: true }),
  ).toBeAttached();
  await tile(page, hidden!).hover();
  await tile(page, hidden!).getByRole("button", { name: "Dislike", exact: true }).click();
  await expect(tile(page, hidden!)).toBeHidden();
});

test("Failed runs stay out of the gallery, Dream's and the rest @shared", async ({ page }) => {
  const job = (id: number, origin: string) => ({
    action: "",
    createdAt: Date.now(),
    error: `Run ${id} broke`,
    groupId: id,
    id,
    kind: "image",
    model: "fixture-image",
    origin,
    progress: 0,
    prompt: `Job ${id}`,
    provider: "radiance",
    queuePosition: 0,
    requestSummary: {},
    results: null,
    retryable: true,
    status: "failed",
    updatedAt: Date.now(),
  });
  await page.route("**/api/jobs?*", (route) =>
    route.fulfill({ json: { items: [job(1, "dream"), job(2, "composer")] } }),
  );
  await open(page, "/images");
  await expect(page.getByRole("button", { name: "Queue", exact: true })).toBeVisible();
  await expect(page.getByText("Run 1 broke", { exact: true })).toBeHidden();
  await expect(page.getByText("Run 2 broke", { exact: true })).toBeHidden();
});
