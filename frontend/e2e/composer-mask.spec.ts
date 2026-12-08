import { expect, test, unique, upload, viewer } from "./fixtures";

test("A painted mask survives zoom, Hand pan, Undo and Redo, and its edit runs @shared", async ({
  page,
  request,
}) => {
  // Large enough to overflow the painter once zoomed, so Hand can pan it.
  const media = await upload(request, `${unique("Lantern")}.png`, [180, 120, 60], [1200, 900]);
  await page.goto(`/images/${media}`);
  await viewer(page).getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("menuitem", { name: "Edit in Composer", exact: true }).click();
  // Only a model whose card says its edits take a mask offers Paint Mask.
  await page.getByRole("combobox", { name: "Model", exact: true }).click();
  await page.getByRole("option", { name: /^Fixture Inpaint/ }).click();
  await page.getByRole("button", { name: "Paint Mask", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Paint the Area to Edit", exact: true });
  const canvas = dialog.getByLabel("Mask Painting", { exact: true });
  /** How many pixels are painted, and a hash of them. */
  const pixels = () =>
    canvas.evaluate((node: HTMLCanvasElement) => {
      const data = node.getContext("2d")!.getImageData(0, 0, node.width, node.height).data;
      let painted = 0;
      let hash = 2166136261;
      for (let index = 3; index < data.length; index += 4) {
        if (data[index]) painted++;
        hash = Math.imul(hash ^ data[index]!, 16777619);
      }
      return { painted, hash };
    });
  await canvas.click();
  await expect.poll(async () => (await pixels()).painted).toBeGreaterThan(0);
  const painted = await pixels();

  const fitted = (await canvas.boundingBox())!;
  await canvas.hover();
  await page.mouse.wheel(0, -480);
  await expect.poll(async () => (await canvas.boundingBox())!.width).toBeGreaterThan(fitted.width);
  await dialog.getByText("Hand", { exact: true }).click();
  const zoomed = (await canvas.boundingBox())!;
  const viewport = (await dialog.getByLabel("Mask Viewport", { exact: true }).boundingBox())!;
  const [x, y] = [viewport.x + viewport.width / 2, viewport.y + viewport.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 40, y + 30, { steps: 4 });
  await page.mouse.up();
  await expect
    .poll(async () => {
      const panned = (await canvas.boundingBox())!;
      return Math.abs(panned.x - zoomed.x) + Math.abs(panned.y - zoomed.y);
    })
    .toBeGreaterThan(5);
  expect(await pixels()).toEqual(painted);

  await dialog.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(async () => (await pixels()).painted).toBe(0);
  await dialog.getByRole("button", { name: "Redo", exact: true }).click();
  await expect.poll(pixels).toEqual(painted);
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toBeHidden();

  // The saved mask comes back as the painting, solid where any paint was.
  await page.getByRole("button", { name: "Edit Mask", exact: true }).click();
  await expect.poll(async () => (await pixels()).painted).toBeGreaterThanOrEqual(painted.painted);
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  const queued = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" && new URL(response.url()).pathname === "/api/jobs",
  );
  const composer = page.getByRole("region", { name: "Generate", exact: true });
  await composer.getByRole("textbox", { name: "Prompt", exact: true }).fill("A brighter flame");
  await composer.getByRole("button", { name: "Edit Image", exact: true }).click();
  const response = await queued;
  expect(response.request().postDataJSON().request.mask).toMatch(/^data:image\/png;base64,/);
  const job = (await response.json()) as { id: number };
  // The fake Radiance refuses a mask that doesn't match its picture's size.
  await expect
    .poll(async () => (await (await request.get(`/api/jobs/${job.id}`)).json()).status)
    .toBe("done");
});
