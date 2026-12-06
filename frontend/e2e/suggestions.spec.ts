import { expect, generate, test, unique, viewer } from "./fixtures";

// The item's prompt is what the assistant reads, and the fake Radiance replies with it.
async function suggesting(request: Parameters<typeof generate>[0]) {
  const label = unique("Golden Fog");
  const steps = [{ label, brief: "Soft morning haze", request: "Add golden fog." }];
  const prompt = `fixture:reply ${JSON.stringify({ steps, motion: steps })}`;
  const [media] = (await generate(request, { prompt })).results;
  return { label, media: media! };
}

test("The viewer's Edit menu groups templates and lists the item's suggestions with briefs @shared", async ({
  page,
  request,
}) => {
  const { label, media } = await suggesting(request);
  await page.goto(`/images/${media}`);
  await viewer(page).getByRole("button", { name: "Edit", exact: true }).click();
  // Library's seeded Golden Hour style sits in its group's submenu.
  await expect(
    page.getByRole("menuitem", { name: "Lighting & Weather", exact: true }),
  ).toBeVisible();
  const suggestion = page.getByRole("menuitem", { name: label });
  await expect(suggestion).toBeVisible();
  await expect(suggestion).toHaveAccessibleDescription("Soft morning haze");
  await expect(page.getByRole("menuitem", { name: "Refresh", exact: true })).toBeVisible();
});

test("Picking a suggestion counts it for its surface, without who or what @shared", async ({
  page,
  request,
}) => {
  const { label, media } = await suggesting(request);
  await page.goto(`/images/${media}`);
  await viewer(page).getByRole("button", { name: "Recreate", exact: true }).click();
  const counted = page.waitForRequest(
    (sent) => sent.url().endsWith("/api/usage-events") && sent.method() === "POST",
  );
  await page.getByRole("menuitem", { name: label }).click();
  expect((await counted).postDataJSON()).toEqual({
    action: "suggestion-picked",
    outcome: "selected",
    surface: "viewer",
    wait: "none",
  });
});
