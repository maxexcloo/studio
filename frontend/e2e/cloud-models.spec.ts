import { expect, generate, open, test, unique } from "./fixtures";
import { pick, viewerAction, viewerReady } from "./helpers";

test.describe("Animate on a cloud model", () => {
  // The Model choice is the account's, so it goes back to Studio's default for the other specs.
  // Only after this case: the file's cases run side by side, and a reset after another would undo
  // the choice here before it runs.
  test.afterEach(async ({ request }) => {
    await request.patch("/api/preferences", { data: { videoModel: "" } });
  });

  test("An image's Animate offers the cloud's video models and queues on the cloud @shared", async ({
    page,
    request,
  }) => {
    const [id] = (await generate(request, { prompt: unique("A lighthouse at dusk") })).results;
    await open(page, `/images/${id}`);
    await viewerReady(page);
    await viewerAction(page, "Animate");
    // Suggestions landing move the menu's rows under a resting pointer, and a mouse then heading
    // for the submenu closes it, so the keyboard picks the model.
    const menu = page.getByRole("menu", { name: "Animate", exact: true });
    await menu.getByRole("menuitem", { name: "Model" }).press("Enter");
    const model = page.getByRole("menuitemradio", {
      name: "Grok Imagine Video 1.5 Lite",
      exact: true,
    });
    await model.press("Enter");
    await expect(model).toBeChecked();
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await viewerAction(page, "Animate");
    await pick(page, "Custom…");
    const dialog = page.getByRole("dialog", { name: "Custom Motion" });
    await dialog.getByRole("textbox", { name: "Motion" }).fill("the light turns slowly");
    await dialog.getByRole("button", { name: "Animate", exact: true }).click();
    // Review Prompt is on by default, so the assistant's motion prompt waits for Run.
    await page
      .getByRole("dialog", { name: "Review Prompt" })
      .getByRole("button", { name: "Run", exact: true })
      .click();
    let job: { id: number; provider: string } | undefined;
    await expect(async () => {
      const jobs = (await (await request.get("/api/jobs")).json()) as {
        items: { id: number; parentId?: number; model: string; provider: string }[];
      };
      job = jobs.items.find((j) => j.parentId === id && j.model === "grok-imagine-video-1.5-lite");
      expect(job?.provider).toBe("cloud");
    }).toPass();
    // The fake gateway holds it running; cancelling keeps it out of other specs' queue counts.
    await request.delete(`/api/jobs/${job!.id}`);
  });
});

test("A cloud image model makes several images as jobs of one run @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A tram at night");
  await open(page, "/create");
  await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
  const inputs = page.getByRole("group", { name: "Generation Inputs", exact: true });
  await inputs
    .getByRole("button", { name: /Fixture Image/ })
    .first()
    .click();
  const picker = page.getByRole("dialog", { name: "Model", exact: true });
  await picker.getByRole("textbox", { name: "Search Models", exact: true }).fill("Grok Imagine");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(picker).toBeHidden();
  await inputs.getByRole("button", { name: "1 Image", exact: true }).click();
  await page.getByRole("button", { name: "3 Images", exact: true }).click();
  await page.getByRole("button", { name: "Generate 3 Images", exact: true }).click();
  let jobs: { id: number; provider: string; groupId: number }[] = [];
  await expect(async () => {
    const all = (await (await request.get("/api/jobs")).json()) as {
      items: { id: number; prompt?: string; provider: string; groupId: number }[];
    };
    jobs = all.items.filter((j) => j.prompt === prompt);
    expect(jobs.map((j) => j.provider)).toEqual(["cloud", "cloud", "cloud"]);
  }).toPass();
  expect(new Set(jobs.map((j) => j.groupId)).size).toBe(1);
  // The fake gateway holds them running; cancelling keeps them out of other specs' queue counts.
  for (const job of jobs) await request.delete(`/api/jobs/${job.id}`);
});
