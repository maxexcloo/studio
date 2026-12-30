import type { StoreMedia } from "../src/api/types.gen";
import { expect, generate, holdFirst, open, test, unique } from "./fixtures";
import { selectionBar, tile } from "./helpers";

test("Join Clips plays a selection of clips as one video, in the order arranged", async ({
  page,
  request,
}) => {
  const prompt = unique("A tide over rocks");
  const ids: number[] = [];
  for (const part of ["one", "two", "three"])
    ids.push(
      (
        await generate(request, { prompt: `${prompt} ${part}` }, "done", {
          kind: "video",
          model: "fixture-video",
        })
      ).results[0]!,
    );
  await open(page, "/videos");
  await page.getByRole("button", { name: "Select", exact: true }).click();
  const bar = selectionBar(page);
  await expect(bar).toBeVisible();
  for (const id of ids) await tile(page, id).click();
  await bar.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("menuitem", { name: "Join Clips…" }).click();
  const dialog = page.getByRole("dialog", { name: "Join Clips", exact: true });
  const rows = dialog.getByRole("listitem");
  await expect(rows).toHaveCount(3);
  // The last chosen goes first, dragged past both: WebKit lets go of a pointer whose row moves.
  const grip = (await rows.nth(2).getByRole("button", { name: "Reorder" }).boundingBox())!;
  const top = (await rows.nth(0).boundingBox())!;
  await page.mouse.move(grip.x + 10, grip.y + 10);
  await page.mouse.down();
  await page.mouse.move(grip.x + 10, top.y + top.height / 2, { steps: 12 });
  await page.mouse.up();
  await expect(rows.nth(0)).toContainText(/three/i);
  // The button and the handle's arrow key move a row a place each way.
  await rows.nth(2).getByRole("button", { name: "Move Clip Up", exact: true }).click();
  await rows.nth(1).getByRole("button", { name: "Reorder", exact: true }).press("ArrowDown");
  const answered = page.waitForResponse((r) => r.url().endsWith("/api/media/join"));
  await dialog.getByRole("button", { name: "Join", exact: true }).click();
  const joined = (await (await answered).json()) as StoreMedia;
  expect(joined.settings.references?.map((r) => r.id)).toEqual([ids[2], ids[0], ids[1]]);
  expect(joined.duration).toBeCloseTo(3, 1);
  await expect(dialog).toBeHidden();
  await expect(bar).not.toContainText("3 Selected");
});

test("A clip chosen while others are joined stays selected after it @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A tide at rest");
  const ids: number[] = [];
  for (const part of ["one", "two", "three"])
    ids.push(
      (
        await generate(request, { prompt: `${prompt} ${part}` }, "done", {
          kind: "video",
          model: "fixture-video",
        })
      ).results[0]!,
    );
  await open(page, "/videos");
  await page.getByRole("button", { name: "Select", exact: true }).click();
  const bar = selectionBar(page);
  for (const id of ids.slice(0, 2)) await tile(page, id).click();
  await bar.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("menuitem", { name: "Join Clips…" }).click();
  const dialog = page.getByRole("dialog", { name: "Join Clips", exact: true });
  const joining = await holdFirst(page, (url) => url.pathname === "/api/media/join");
  await dialog.getByRole("button", { name: "Join", exact: true }).click();
  await joining.asked;
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await tile(page, ids[2]!).click();
  await expect(bar).toContainText("3 Selected");
  await joining.answer();
  await expect(bar).toContainText("1 Selected");
});
