import { expect, open, test, unique, upload } from "./fixtures";

// Dream's cards come from a route: the fake Radiance makes none.
test.use({ serviceWorkers: "block" });

test("Dream's bar shows all kinds, narrows by kind and source, sorts, and pauses from its menu", async ({
  page,
  request,
}) => {
  const id = await upload(request, `${unique("Bar")}.png`, [90, 160, 60]);
  const media = await (await request.get(`/api/media/${id}`)).json();
  const card = (n: number, kind: string, source: string, sourceGroup: string) => ({
    choices: null,
    createdAt: n,
    format: "single",
    id: 9400 + n,
    inputs: {},
    jobs: [{ id: n, model: "fixture-image", media: [{ ...media, kind, title: `Bar card ${n}` }] }],
    kind,
    members: 1,
    prompt: `Bar card ${n}`,
    provider: "radiance",
    reason: "",
    source,
    sourceGroup,
    status: "ready",
  });
  const all = [card(1, "image", "explore", "ideas"), card(2, "video", "comparison", "comparisons")];
  const asked: URLSearchParams[] = [];
  await page.route("**/api/plugins/dream/cards?*", (route) => {
    const q = new URL(route.request().url()).searchParams;
    asked.push(q);
    const cards = all.filter(
      (c) =>
        (!q.get("kind") || c.kind === q.get("kind")) &&
        (!q.get("source") || c.sourceGroup === q.get("source")),
    );
    return route.fulfill({
      json: { cards, facets: { sources: ["comparisons", "ideas"], models: [], projects: [] } },
    });
  });
  await page.route(/\/api\/plugins\/dream\/(pause|resume)$/, (route) =>
    route.fulfill({ json: {} }),
  );
  await open(page, "/dream");
  const face = page.getByRole("button", { name: "Details" }).first();
  await expect(face).toBeVisible();
  // All is the default and holds both kinds; the bar has no Pause or Resume of its own.
  await expect(page.getByRole("button", { name: "All", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Resume", exact: true })).toHaveCount(0);

  await page.getByRole("button", { name: "All", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "Videos" }).click();
  await expect(face).toContainText("Bar card 2");

  await page.getByRole("button", { name: "Videos", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "All" }).click();
  await page.getByRole("button", { name: "Filters" }).click();
  await page.getByRole("radio", { name: "New Ideas" }).click();
  await expect.poll(() => asked.at(-1)?.get("source")).toBe("ideas");
  await page.keyboard.press("Escape");
  await expect(face).toContainText("Bar card 1");
  await expect(page.getByText("Bar card 2")).toHaveCount(0);

  await page.getByRole("button", { name: "Sort" }).click();
  await page.getByRole("menuitemradio", { name: "Oldest First" }).click();
  await expect.poll(() => asked.at(-1)?.get("sort")).toBe("oldest");

  // Pause or Resume, as Dream is.
  const toggled = page.waitForRequest(/\/api\/plugins\/dream\/(pause|resume)$/);
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: /^(Pause|Resume)$/ }).click();
  await toggled;
});
