import { expect, isPhone, test, unique } from "./fixtures";
import { pick, shown } from "./helpers";
import { backToTrails, freshTrail, pictures, row, send } from "./helpers-iterate";

// Both add to the account's list of trails, so they run one at a time.
test.describe.configure({ mode: "serial" });

test("Delete Step deletes its pictures and keeps the rest of the trail", async ({
  page,
  request,
}) => {
  await freshTrail(page);
  const first = unique("Clay Jug");
  await send(page, first);
  await expect(pictures(page, first)).toHaveCount(1, { timeout: 15_000 });
  const next = `${first} in blue`;
  await send(page, `fixture:reply {"prompt":"${next}"}`);
  await expect(pictures(page, next)).toHaveCount(1, { timeout: 15_000 });
  const id = await pictures(page, next).getAttribute("data-id");
  const step = page.getByRole("region", { name: next, exact: true });
  await step.getByRole("button", { name: "More", exact: true }).click();
  await pick(page, "Delete Step");
  const dialog = page.getByRole("dialog", { name: "Delete Step", exact: true });
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(step).toHaveCount(0);
  await expect(pictures(page, first)).toHaveCount(1);
  expect((await request.get(`/api/media/${id}`)).status()).toBe(404);
});

test("Deleting the open trail deletes its disliked pictures too and opens a fresh one", async ({
  page,
  request,
}) => {
  await freshTrail(page);
  const first = unique("Tin Whistle");
  await send(page, first);
  await expect(pictures(page, first)).toHaveCount(1, { timeout: 15_000 });
  const next = `${first} in red`;
  await send(page, `fixture:reply {"prompt":"${next}"}`);
  await expect(pictures(page, next)).toHaveCount(1, { timeout: 15_000 });
  const ids = await Promise.all(
    [first, next].map((name) => pictures(page, name).getAttribute("data-id")),
  );
  await request.put(`/api/media/${ids[0]}/verdict`, { data: { verdict: "hide" } });
  // The trail's own More, in its header, which can show after its steps'.
  const header = page.locator(`.page-bar${shown}`);
  await header.getByRole("button", { name: "More", exact: true }).click();
  await pick(page, "Delete");
  const dialog = page.getByRole("dialog", { name: "Delete Session", exact: true });
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByText("No Steps", { exact: true })).toBeVisible();
  for (const id of ids)
    await expect.poll(async () => (await request.get(`/api/media/${id}`)).status()).toBe(404);
  if (isPhone(page)) await backToTrails(page);
  await expect(row(page, first)).toHaveCount(0);
});
