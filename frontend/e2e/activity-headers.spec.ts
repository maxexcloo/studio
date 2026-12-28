import { expect, test } from "./fixtures";
import { openActivity } from "./helpers";

// Routes reach the event stream only past the service worker.
test.use({ serviceWorkers: "block" });

test("Headers fold on a press and move, and both are remembered @shared", async ({ page }) => {
  const job = (id: number, status: string, groupId = id, origin = "composer") => ({
    createdAt: id,
    error: status === "failed" ? "The run timed out" : "",
    groupId,
    id,
    kind: "image",
    line: id,
    model: "fixture-image",
    origin,
    progress: 0,
    prompt: `Job ${id}`,
    title: `Job ${id}`,
    provider: "radiance",
    results: null,
    retryable: true,
    status,
    updatedAt: id,
  });
  await page.route(/\/api\/events(\?|$)/, () => {});
  await page.route("**/api/jobs?*", (route) =>
    route.fulfill({
      json: {
        items: [
          job(1, "queued"),
          job(2, "failed"),
          job(3, "failed", 30, "dream"),
          job(4, "failed", 30, "dream"),
        ],
      },
    }),
  );
  let queue = await openActivity(page);
  const header = (name: string) => queue.getByRole("button", { name, exact: true, expanded: true });
  const row = (id: number) => queue.locator(`[data-activity-job="${id}"]`);
  const headings = () => queue.getByRole("heading", { level: 3 });
  await expect(headings()).toHaveText(["Waiting", "Failed", "Images", "Dream"]);
  for (const count of [/^Waiting\s*1$/, /^Failed\s*3$/, /^Images\s*1$/, /^Dream\s*2$/])
    await expect(queue.getByText(count)).toBeVisible();

  // A run folds from anywhere on its header, not only its arrow, whose button covers the words.
  await queue.getByText("0 of 2 Done", { exact: true }).click({ force: true });
  await expect(row(3)).toBeHidden();
  await expect(row(2)).toBeVisible();
  // Moved by its grip's keys, neither a section nor a heading here touches the queue.
  await queue
    .locator("[data-order]")
    .filter({ has: page.getByRole("heading", { name: /^Failed/ }) })
    .last()
    .getByRole("button", { name: "Reorder" })
    .first()
    .focus();
  await page.keyboard.press("ArrowUp");
  await expect(headings()).toHaveText([/^Failed/, /^Images/, /^Dream/, /^Waiting/]);
  await queue
    .locator("[data-order]")
    .filter({ has: page.getByRole("heading", { name: /^Dream/ }) })
    .last()
    .getByRole("button", { name: "Reorder" })
    .first()
    .focus();
  await page.keyboard.press("ArrowUp");
  await expect(headings()).toHaveText([/^Failed/, /^Dream/, /^Images/, /^Waiting/]);
  await header("Images").click();
  await expect(row(2)).toBeHidden();
  await header("Waiting").click();
  await expect(row(1)).toBeHidden();

  queue = await openActivity(page);
  await expect(headings()).toHaveText([/^Failed/, /^Dream/, /^Images/, /^Waiting/]);
  for (const id of [1, 2, 3]) await expect(row(id)).toBeHidden();
  await queue.getByRole("button", { name: "Images", exact: true }).click();
  await expect(row(2)).toBeVisible();

  // Dragged past a taller section, a header takes its place once and stays there.
  const grip = queue
    .locator("[data-order]")
    .filter({ has: page.getByRole("heading", { name: /^Waiting/ }) })
    .last()
    .getByRole("button", { name: "Reorder" })
    .first();
  // Hovering waits for the unfolding row above to settle.
  await grip.hover();
  const from = (await grip.boundingBox())!;
  const to = (await row(2).boundingBox())!;
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2, to.y + to.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect(headings()).toHaveText([/^Waiting/, /^Failed/, /^Dream/, /^Images/]);
});

test("A run part done sits once under Running, says its reason once, and its waiting jobs move there @shared", async ({
  page,
}) => {
  const job = (id: number, line = 0) => ({
    createdAt: id,
    groupId: 100,
    id,
    kind: "image",
    line,
    model: "fixture-image",
    origin: "composer",
    progress: 0,
    prompt: `Job ${id}`,
    title: `Job ${id}`,
    provider: "radiance",
    results: null,
    retryable: true,
    status: line ? "queued" : "running",
    updatedAt: id,
    waiting: line ? "Waiting for Fixture Image to finish" : "",
  });
  await page.route(/\/api\/events(\?|$)/, () => {});
  await page.route("**/api/jobs?*", (route) =>
    route.fulfill({ json: { items: [job(10), job(11, 1), job(12, 2)] } }),
  );
  const moves: unknown[] = [];
  await page.route("**/api/queue/position", (route) => {
    moves.push(route.request().postDataJSON());
    return route.fulfill({ json: [] });
  });
  const queue = await openActivity(page);
  await expect(queue.getByRole("heading", { level: 3 })).toHaveText(["Running"]);
  await expect(queue.getByText(/ of 3 Done/).first()).toBeVisible();
  await expect(queue.getByText(/Waiting for Fixture Image/)).toHaveCount(0);
  await queue.getByRole("button", { name: "More for Job 12", exact: true }).click();
  await page.getByRole("menuitem", { name: "Move Up", exact: true }).click();
  await expect.poll(() => moves).toEqual([{ ids: [12], position: 0 }]);
});
