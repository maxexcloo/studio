import { expect, generate, open, test, unique } from "./fixtures";
import { pick, viewerAction, viewerReady } from "./helpers";

// The Model choice is the account's, so it goes back to Studio's default for the other specs.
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
  await pick(page, "Model");
  await page
    .getByRole("menuitemradio", { name: "Grok Imagine Video 1.5 Lite", exact: true })
    .click();
  await page.keyboard.press("Escape");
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
