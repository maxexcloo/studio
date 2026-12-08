import { expandComposer, expect, finishTyping, test, unique } from "./fixtures";

test("Draft Then Upscale makes a one-megapixel draft, then upscales it @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A draft of a jetty");
  await page.goto("/images");
  const composer = await expandComposer(page);
  await composer.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
  await finishTyping(page);
  await composer.getByRole("button", { name: "Presets", exact: true }).click();
  const presets = page.getByRole("dialog", { name: "Presets", exact: true });
  await presets.getByRole("button", { name: "Actions for Preset", exact: true }).click();
  const draft = page.getByRole("menuitemcheckbox", { name: "Draft Then Upscale", exact: true });
  await draft.click();
  await expect(draft).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");

  const queued = page.waitForRequest(
    (sent) => sent.method() === "POST" && new URL(sent.url()).pathname === "/api/jobs",
  );
  await composer.getByRole("button", { name: "Generate Image", exact: true }).click();
  const { request: sent } = (await queued).postDataJSON();
  expect(sent).toMatchObject({ prompt, size: "1024x1024", upscaleAfter: true });

  // Radiance upscales one image at a time, so this waits behind any other spec's upscale.
  await expect
    .poll(
      async () => {
        const jobs = await (await request.get("/api/jobs?status=done&limit=20")).json();
        const made = jobs.items.find((job: { prompt: string }) => job.prompt === prompt);
        if (!made) return undefined;
        return (await (await request.get(`/api/media/${made.resultIds[0]}`)).json()).upscaleId;
      },
      { timeout: 60_000 },
    )
    .toBeTruthy();
});
