import { expandComposer, expect, finishTyping, generate, test, unique, viewer } from "./fixtures";

// The assistant writes through the fake Radiance's chat model, which always gives the same reply.

test("Write Negative fills the negative prompt and its Undo takes it back", async ({ page }) => {
  await page.goto("/images");
  const composer = await expandComposer(page);
  const prompt = composer.getByRole("textbox", { name: "Prompt", exact: true });
  await prompt.fill("A lighthouse at dawn");
  await finishTyping(page);
  // The model reads a negative prompt only with guidance above 1.
  const negative = composer.getByRole("textbox", { name: "Negative Prompt", exact: true });
  await expect(negative).toBeHidden();
  await composer.getByRole("button", { name: "Settings", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "Settings", exact: true });
  await settings.getByRole("textbox", { name: "Guidance", exact: true }).fill("4");
  await page.keyboard.press("Escape");
  await expect(settings).toBeHidden();
  await composer.getByRole("button", { name: "AI for Negative Prompt", exact: true }).click();
  await page.getByRole("menuitem", { name: "Write Negative", exact: true }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "Negative prompt written" }),
  ).toBeVisible();
  await expect(negative).toHaveValue("A deterministic Studio fixture reply.");
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(negative).toHaveValue("");
  await expect(prompt).toHaveValue("A lighthouse at dawn");
});

test("The assistant sees the draft's references @shared", async ({ page, request }) => {
  const [reference] = (await generate(request, { prompt: unique("A reference gull") })).results;
  const prompt = unique("The gull over the pier");
  const [media] = (await generate(request, { prompt, referenceIds: [reference] })).results;
  await page.goto(`/images/${media}`);
  await viewer(page).getByRole("button", { name: "Recreate", exact: true }).click();
  await page.getByRole("menuitem", { name: "Recreate in Composer", exact: true }).click();
  const composer = page.getByRole("region", { name: "Generate", exact: true });
  await expect(composer.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(prompt);
  await composer.getByRole("button", { name: "Settings", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "Settings", exact: true });
  await settings.getByRole("textbox", { name: "Guidance", exact: true }).fill("4");
  await page.keyboard.press("Escape");
  await composer.getByRole("button", { name: "AI for Negative Prompt", exact: true }).click();
  await page.getByRole("menuitem", { name: "Write Negative", exact: true }).click();
  // The fake chat model answers images by counting them.
  await expect(composer.getByRole("textbox", { name: "Negative Prompt", exact: true })).toHaveValue(
    /^I see 1 image\./,
  );
});

test("With Review Prompt off, an improved prompt runs at once @shared", async ({ page }) => {
  await page.goto("/images");
  const composer = await expandComposer(page);
  await composer.getByRole("textbox", { name: "Prompt", exact: true }).fill(unique("A tidal pool"));
  await finishTyping(page);
  await composer.getByRole("button", { name: "AI for Prompt", exact: true }).click();
  // The menu sits above the composer, so it moves under the pointer as its suggestions settle.
  const menu = page.getByRole("menu", { name: "AI for Prompt", exact: true });
  await expect(menu.getByText("Loading…", { exact: true })).toHaveCount(0);
  const review = menu.getByRole("menuitemcheckbox", { name: "Review Prompt", exact: true });
  await expect(review).toHaveAttribute("aria-checked", "true");
  await review.click();
  await expect(review).toHaveAttribute("aria-checked", "false");
  // Library's seeded styles are Improve Prompt's choices, each checkable; Enhance leads General.
  // The keyboard picks it, with the pointer off the menu, which moves under a still pointer.
  await page.mouse.move(0, 0);
  await menu.getByRole("menuitem", { name: "General", exact: true }).focus();
  await page.keyboard.press("ArrowRight");
  const enhance = page
    .getByRole("menu", { name: "General", exact: true })
    .getByRole("menuitemcheckbox", { name: "Enhance", exact: true });
  await expect(enhance).toBeFocused();
  // The fake chat model's reply becomes the prompt, which runs without a second step.
  const queued = page.waitForRequest(
    (request) =>
      request.method() === "POST" &&
      new URL(request.url()).pathname === "/api/jobs" &&
      String(request.postDataJSON()?.request?.prompt).startsWith(
        "A deterministic Studio fixture reply",
      ),
  );
  await page.keyboard.press("Enter");
  await queued;
});
