import { expect, generate, test, unique, viewer } from "./fixtures";

test("The viewer has Recreate's suggestions ready before its menu opens @shared", async ({
  page,
  request,
}) => {
  // The item's prompt is what the assistant reads, and the fake Radiance replies with it.
  const label = unique("Dusk Light");
  const steps = [{ label, brief: "Later light", request: "Make it dusk." }];
  const prompt = `fixture:reply ${JSON.stringify({ steps, motion: steps })}`;
  const [media] = (await generate(request, { prompt })).results;
  const asked: string[] = [];
  page.on("request", (sent) => {
    if (sent.url().includes(`/api/plugins/chat/next-steps/${media}`)) asked.push(sent.url());
  });
  await page.goto(`/images/${media}`);
  const prepared = page.waitForResponse((answer) => answer.url().includes("mode=recreate"));
  expect((await prepared).ok()).toBe(true);
  const made = asked.length;
  await viewer(page).getByRole("button", { name: "Recreate", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: label })).toBeVisible();
  expect(asked).toHaveLength(made);
});
