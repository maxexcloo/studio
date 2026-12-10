import { expect, generate, openDetails, test, tile, unique, viewer } from "./fixtures";

test("The viewer shows a display copy and Download saves the original", async ({
  page,
  request,
}) => {
  const prompt = unique("A saved compass");
  const [media] = (await generate(request, { prompt })).results;
  await page.goto(`/images/${media}`);
  await expect(
    viewer(page).getByRole("button", { name: "Change Image Zoom", exact: true }).locator("img"),
  ).toHaveAttribute("src", `/api/media/${media}/file?size=display`);
  const download = page.waitForEvent("download");
  await viewer(page).getByRole("button", { name: "Share", exact: true }).click();
  await page.getByRole("menuitem", { name: "Download", exact: true }).click();
  expect((await download).suggestedFilename()).toBe(`studio-${media}.png`);
  expect((await download).url()).toMatch(new RegExp(`/api/media/${media}/file$`));
});

test("A title and notes set in Details rename the item in the gallery", async ({
  page,
  request,
}) => {
  const prompt = unique("An untitled bridge");
  const title = unique("Bridge at dusk");
  const [media] = (await generate(request, { prompt })).results;
  await page.goto(`/images/${media}`);
  const details = await openDetails(page, prompt);
  await details.getByRole("button", { name: "Edit Title & Notes", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Edit Title & Notes", exact: true });
  await dialog.getByRole("textbox", { name: "Title", exact: true }).fill(title);
  await dialog.getByRole("textbox", { name: "Notes", exact: true }).fill("Keep for the series.");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toBeHidden();
  await page.goto("/images");
  await expect(tile(page, title)).toBeVisible();
  await expect(tile(page, prompt)).toHaveCount(0);
});

test("Details formats a result's size once and shows its timing", async ({ page, request }) => {
  const prompt = unique("A timed kettle");
  await generate(request, { prompt, size: "1024x768" });
  await page.goto("/images");
  await tile(page, prompt).click();
  const details = await openDetails(page, prompt);
  const row = (label: string) =>
    details
      .getByRole("row")
      .filter({ has: page.getByRole("rowheader", { name: label, exact: true }) });
  await expect(row("Size")).toContainText("1024 × 768");
  await expect(row("Total")).toBeVisible();
});

test("The viewer opens with the tile's picture already on its stage", async ({ page, request }) => {
  const prompt = unique("A first-frame lantern");
  await generate(request, { prompt });
  await page.goto("/images");
  await expect(tile(page, prompt)).toBeVisible();
  // Watches every frame from the click on: the first one with the viewer's stage must hold a picture.
  const firstFrame = page.evaluate(
    () =>
      new Promise<boolean>((resolve) => {
        const check = () => {
          const stage = document.querySelector("[data-viewer-stage]");
          if (!stage) return requestAnimationFrame(check);
          const picture = stage.querySelector<HTMLElement>("[aria-label='Change Image Zoom']");
          const image = picture?.querySelector("img");
          resolve(
            Boolean(
              picture?.style.backgroundImage ||
              (image?.complete && image.naturalWidth) ||
              stage.querySelector("img[aria-hidden]"),
            ),
          );
        };
        requestAnimationFrame(check);
      }),
  );
  await tile(page, prompt).click();
  expect(await firstFrame).toBe(true);
  await expect(viewer(page)).toBeVisible();
});

test("The tile's picture morphs into the viewer as it opens and back as it closes @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A morphing kite");
  await generate(request, { prompt });
  await page.addInitScript(() => {
    const start = document.startViewTransition.bind(document);
    (window as unknown as { morphs: number }).morphs = 0;
    document.startViewTransition = (...args: Parameters<typeof start>) => {
      (window as unknown as { morphs: number }).morphs++;
      return start(...args);
    };
  });
  const morphs = () => page.evaluate(() => (window as unknown as { morphs: number }).morphs);
  // The browser specs reduce motion, which skips the morph.
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/images");
  await tile(page, prompt).click();
  await expect(viewer(page)).toBeVisible();
  await expect.poll(morphs).toBeGreaterThan(0);
  const opened = await morphs();
  await viewer(page).getByRole("button", { name: "Close Generation", exact: true }).click();
  await expect(viewer(page)).toBeHidden();
  await expect.poll(morphs).toBeGreaterThan(opened);
});

test("A result made from a reference lists it in Details and Recreate brings it back @shared", async ({
  page,
  request,
}) => {
  const [reference] = (await generate(request, { prompt: unique("A reference fox") })).results;
  const prompt = unique("The fox in snow");
  const [media] = (
    await generate(request, { prompt, references: [{ id: reference, role: "reference" }] })
  ).results;
  await page.goto(`/images/${media}`);
  const details = await openDetails(page, prompt);
  await expect(details.getByRole("link", { name: "Open Reference", exact: true })).toHaveAttribute(
    "href",
    new RegExp(`/images/${reference}$`),
  );
  await page.goto(`/images/${media}`);
  await viewer(page).getByRole("button", { name: "Recreate", exact: true }).click();
  await page.getByRole("menuitem", { name: "Recreate in Composer", exact: true }).click();
  // The viewer's own Prompt stays until its close finishes, so the composer is named.
  const composer = page.getByRole("region", { name: "Generate", exact: true });
  await expect(composer.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(prompt);
  await expect(
    composer.getByRole("button", { name: "Choose References", exact: true }).getByRole("img"),
  ).toHaveCount(1);
});

test("Lineage lists the results that took this one as a reference @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A carved owl");
  const derived = unique("An owl lamp");
  const [media] = (await generate(request, { prompt })).results;
  const [child] = (
    await generate(request, { prompt: derived, references: [{ id: media, role: "reference" }] })
  ).results;
  await page.goto(`/images/${media}`);
  const details = await openDetails(page, prompt);
  await details.getByRole("link", { name: `Derived ${derived}`, exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/images/${child}$`));
});
