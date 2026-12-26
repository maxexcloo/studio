import { expect, open, test, unique, upload } from "./fixtures";

// Dream's cards come from a route: the fake Radiance makes none.
test.use({ serviceWorkers: "block" });

test("Dream's bar defaults to Images, narrows by kind and source, sorts, and pauses from its menu", async ({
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
  const all = [
    card(1, "image", "explore", "ideas"),
    card(3, "image", "explore", "ideas"),
    card(2, "video", "comparison", "comparisons"),
  ];
  const asked: URLSearchParams[] = [];
  await page.route("**/api/plugins/dream/count", (route) =>
    route.fulfill({
      json: {
        image: { comparisons: 0, failed: 0, pending: 0, ready: 2 },
        video: { comparisons: 1, failed: 0, pending: 0, ready: 0 },
      },
    }),
  );
  await page.route("**/api/plugins/dream/cards?*", (route) => {
    const q = new URL(route.request().url()).searchParams;
    asked.push(q);
    const filtered = all.filter(
      (c) =>
        (!q.get("kind") || c.kind === q.get("kind")) &&
        (!q.get("source") || c.sourceGroup === q.get("source")),
    );
    const cards =
      q.get("sort") === "oldest"
        ? filtered.toSorted((a, b) => a.id - b.id)
        : filtered.toSorted((a, b) => b.id - a.id);
    return route.fulfill({
      json: {
        cards,
        total: cards.length,
        facets: {
          aspects: ["landscape", "portrait"],
          formats: ["pair", "single"],
          lengths: [],
          loras: [],
          sources: ["comparisons", "ideas"],
          models: [],
          projects: [],
        },
      },
    });
  });
  await page.route(/\/api\/plugins\/dream\/(pause|resume)$/, (route) =>
    route.fulfill({ json: {} }),
  );
  await open(page, "/dream");
  const face = page.getByRole("button", { name: "Details" }).first();
  await expect(face).toBeVisible();
  // Images is the default with its ready count; Filters sits left of Undo; Sort sits directly left of More.
  const imagesBtn = page.getByRole("button", { name: /^Images\b/ });
  await expect(imagesBtn).toContainText("2");
  await expect(page.getByRole("button", { name: "Resume", exact: true })).toHaveCount(0);
  const filtersBox = (await page.getByRole("button", { name: "Filters" }).boundingBox())!;
  const undoBox = (await page.getByRole("button", { name: "Undo" }).first().boundingBox())!;
  expect(filtersBox.x + filtersBox.width).toBeLessThanOrEqual(undoBox.x + 2);
  const sortBox = (await page.getByRole("button", { name: "Sort" }).boundingBox())!;
  const moreBox = (await page.getByRole("button", { name: "More" }).boundingBox())!;
  expect(sortBox.x + sortBox.width).toBeLessThanOrEqual(moreBox.x + 2);
  expect(moreBox.x - (sortBox.x + sortBox.width)).toBeLessThan(24);

  await imagesBtn.click();
  await expect(page.getByRole("menuitemradio", { name: /^All\b/ })).toHaveCount(0);
  await expect(page.getByRole("menuitemradio", { name: /^Images\b/ })).toContainText("2");
  await expect(page.getByRole("menuitemradio", { name: /^Videos\b/ })).toContainText("1");
  await page.getByRole("menuitemradio", { name: /^Videos\b/ }).click();
  await expect(face).toContainText("Bar card 2");

  const videosBtn = page.getByRole("button", { name: /^Videos\b/ });
  await expect(videosBtn).toContainText("1");
  await videosBtn.click();
  await page.getByRole("menuitemradio", { name: /^Images\b/ }).click();
  await page.getByRole("button", { name: "Filters" }).click();
  await expect(page.getByRole("radiogroup", { name: "Aspect Ratio" })).toBeVisible();
  await expect(page.getByRole("radiogroup", { name: "Format" })).toBeVisible();
  await page.getByRole("radio", { name: "New Ideas" }).click();
  await expect.poll(() => asked.at(-1)?.get("source")).toBe("ideas");
  await page.keyboard.press("Escape");
  await expect(face).toContainText("Bar card 3");
  await expect(page.getByText("Bar card 2")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Images\b/ })).toContainText("2");

  // Changing sort updates the shown card immediately instead of staying pinned on the previous top card.
  await page.getByRole("button", { name: "Sort" }).click();
  await page.getByRole("menuitemradio", { name: "Oldest First" }).click();
  await expect.poll(() => asked.at(-1)?.get("sort")).toBe("oldest");
  await expect(face).toContainText("Bar card 1");

  await page.getByRole("button", { name: "Sort" }).click();
  await page.getByRole("menuitemradio", { name: "Newest First" }).click();
  await expect.poll(() => asked.at(-1)?.get("sort")).toBe("newest");
  await expect(face).toContainText("Bar card 3");

  // Pause or Resume, as Dream is.
  const toggled = page.waitForRequest(/\/api\/plugins\/dream\/(pause|resume)$/);
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: /^(Pause|Resume)$/ }).click();
  await toggled;
});
