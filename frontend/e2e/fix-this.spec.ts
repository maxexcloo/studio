import { expect, test } from "./fixtures";
import { pick, viewerAction, viewNew } from "./helpers";

test("Fix This marks the fault a person names and repairs only that as a new version", async ({
  page,
  request,
}) => {
  const { media } = await viewNew(page, request, "A gum tree to fix");
  await viewerAction(page, "Edit");
  await pick(page, "Fix This…");
  const dialog = page.getByRole("dialog", { name: "Fix This", exact: true });
  const fault = dialog.getByRole("textbox", { name: "What's Wrong", exact: true });
  const change = dialog.getByRole("textbox", { name: "What to Change", exact: true });
  const fix = dialog.getByRole("button", { name: "Fix", exact: true });
  const painted = (x: number, y: number) =>
    dialog
      .locator("canvas")
      .evaluate(
        (c: HTMLCanvasElement, at) =>
          c
            .getContext("2d")!
            .getImageData(Math.floor(at.x * c.width), Math.floor(at.y * c.height), 1, 1).data[3],
        { x, y },
      );
  await expect(fix).toBeDisabled();

  // Keys the mask editor takes are typed in the fields as they are.
  await fault.click();
  await page.keyboard.type("nothing behind here");
  await expect(fault).toHaveValue("nothing behind here");
  await page.keyboard.press("Enter");
  await expect(dialog.getByText("Paint the place instead.")).toBeVisible();
  expect(await painted(0.25, 0.3)).toBe(0);

  await fault.fill("The branch is cut short");
  await dialog.getByRole("button", { name: "Find", exact: true }).click();
  await expect(change).toHaveValue(
    /^Redraw the cut upper branch.*Keep everything else exactly as it is\.$/,
  );
  await expect.poll(() => painted(0.25, 0.3)).toBeGreaterThan(0);
  expect(await painted(0.8, 0.8)).toBe(0);

  const sent = page.waitForRequest((r) => r.url().endsWith("/api/jobs") && r.method() === "POST");
  await fix.click();
  const job = (await sent).postDataJSON() as {
    fault: string;
    parentId: number;
    request: { feather: number; mask: string; prompt: string };
  };
  expect(job.parentId).toBe(media);
  expect(job.fault).toBe("The branch is cut short");
  expect(job.request.feather).toBeGreaterThan(0);
  expect(job.request.mask).toMatch(/^data:image\/png/);
  expect(job.request.prompt).toMatch(/^Redraw the cut upper branch/);
  await expect(dialog).toBeHidden();
  await expect
    .poll(async () => (await (await request.get(`/api/media/${media}/versions`)).json()).length)
    .toBe(2);
});
