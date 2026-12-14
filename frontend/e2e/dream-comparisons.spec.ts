import { expect, open, test, unique, upload } from "./fixtures";

// Dream's comparisons come from a route: the fake Radiance makes none, and a verdict would change the account.
test.use({ serviceWorkers: "block" });

test("Dream's comparisons wait on their own page and are judged one result at a time @shared", async ({
  page,
  request,
}) => {
  const media = await Promise.all(
    [
      [200, 90, 60],
      [60, 90, 200],
    ].map(async (colour) => {
      const id = await upload(request, `${unique("Side")}.png`, colour);
      return (await request.get(`/api/media/${id}`)).json();
    }),
  );
  const comparison = {
    choices: null,
    createdAt: 1,
    format: "pair",
    id: 9100,
    inputs: { sides: [{ label: "Warm" }, { label: "Cool" }] },
    jobs: media.map((m, i) => ({ id: 1 + i, model: "fixture-image", media: [m], status: "done" })),
    kind: "image",
    members: 2,
    prompt: "A compared card",
    provider: "radiance",
    question: "Warm or Cool?",
    reason: "",
    source: "comparison",
    status: "ready",
  };
  await page.route("**/api/plugins/dream/comparisons?*", (route) =>
    route.fulfill({ json: { cards: [comparison] } }),
  );
  const sent = page.waitForRequest(
    (each) =>
      each.method() === "PUT" && each.url().includes("/api/plugins/dream/cards/9100/verdict"),
  );
  await page.route("**/api/plugins/dream/cards/9100/verdict", (route) =>
    route.fulfill({ json: {} }),
  );
  await open(page, "/dream/comparisons");
  await page.getByRole("button", { name: /^Warm or Cool\?/ }).click();
  await expect(page.getByRole("heading", { name: "Warm or Cool?", level: 1 })).toBeVisible();
  await expect(page.getByText("Warm · 1 of 2")).toBeVisible();
  await page.getByRole("button", { name: "Like", exact: true }).click();
  await expect(page.getByText("Cool · 2 of 2")).toBeVisible();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.getByText("Warm · 1 of 2")).toBeVisible();
  await page.getByRole("button", { name: "Dislike", exact: true }).click();
  await page.getByRole("button", { name: "Accept", exact: true }).click();
  expect((await sent).postDataJSON()).toEqual({
    action: "members",
    members: { [media[0].id]: "dislike", [media[1].id]: "keep" },
  });
  await expect(page).toHaveURL(/\/dream\/comparisons$/);
  await expect(page.getByText("No comparisons waiting.")).toBeVisible();
});
