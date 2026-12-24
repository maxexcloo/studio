import { expect, open, test, unique, upload } from "./fixtures";

// Suggestions come from a route: Dream makes none against the fake Radiance.
test.use({ serviceWorkers: "block" });

test("A suggestion shows each field it changes, and its evidence opens @shared", async ({
  page,
  request,
}) => {
  const id = await upload(request, `${unique("Evidence")}.png`, [200, 120, 60]);
  const brief = { description: "A lighthouse at dusk", avoid: "" };
  const project = {
    archived: false,
    brief,
    cards: 0,
    constraints: {},
    coverIds: [],
    enabled: true,
    favoured: false,
    id: 9301,
    localTaste: false,
    name: unique("Coast"),
    stats: {},
    unseen: 0,
    version: 1,
  };
  await page.route("**/api/plugins/dream/projects", (route) =>
    route.fulfill({ json: { projects: [project] } }),
  );
  await page.route("**/api/plugins/dream/inbox?*", (route) =>
    route.fulfill({
      json: {
        proposals: [
          {
            createdAt: 1,
            draft: { ...project, brief: { ...brief, avoid: "fog" }, enabled: false },
            evidence: [id],
            id: 9302,
            kind: "brief",
            projectId: project.id,
            status: "pending",
            title: "Avoid fog",
            why: "You reported fog in 3 of its results",
          },
        ],
      },
    }),
  );
  await open(page, "/dream-settings/suggestions");
  const card = page.getByRole("article").filter({ hasText: "Avoid fog" });
  await expect(card.getByText("Avoid", { exact: true })).toBeVisible();
  await expect(card.getByText("Disabled")).toBeVisible();
  await expect(card.getByText("Brief", { exact: true })).toHaveCount(0);
  // Search narrows the list to what matches.
  const search = page.getByRole("textbox", { name: "Search Suggestions", exact: true });
  await search.fill(unique("Nothing"));
  await expect(page.getByText("No Matches", { exact: true })).toBeVisible();
  await search.fill("fog");
  await expect(card).toBeVisible();
  // Decline acts at once, asking no reason, and offers Undo.
  await page.route("**/api/plugins/dream/inbox/9302/decision", (route) =>
    route.fulfill({ json: { id: 9302, status: "dismissed", title: "Avoid fog" } }),
  );
  const declined = page.waitForRequest((r) => r.url().endsWith("/inbox/9302/decision"));
  await card.getByRole("button", { name: "Decline", exact: true }).click();
  expect((await declined).postDataJSON()).toEqual({ action: "dismiss" });
  await expect(page.getByRole("button", { name: "Undo", exact: true })).toBeVisible();
  await card.getByRole("link", { name: "Open Result" }).click();
  await expect(page).toHaveURL(new RegExp(`/images/${id}`));
});

test("Taste's tidy-ups wait beside Dream's, and Edit changes what one adds @shared", async ({
  page,
}) => {
  const suggestion = {
    change: {
      dislikes: {},
      likes: {
        add: [{ id: "long coats", kind: "words" }],
        remove: [
          { id: "red wool coat", kind: "words" },
          { id: "trench coat", kind: "words" },
        ],
      },
    },
    createdAt: 1,
    id: 9401,
    kind: "generalise",
    preview: 12,
    status: "pending",
    title: "Generalise to “long coats”",
    why: "Replaces “red wool coat” and “trench coat”.",
  };
  await page.route("**/api/plugins/taste/profile", async (route) => {
    const response = await route.fetch();
    route.fulfill({
      response,
      json: { ...(await response.json()), suggestions: [suggestion] },
    });
  });
  await open(page, "/dream-settings/suggestions");
  const card = page.getByRole("article").filter({ hasText: "Generalise to “long coats”" });
  await expect(card.getByText("Would have changed 12 of your last 100 results.")).toBeVisible();
  await expect(card.getByText("trench coat", { exact: true })).toBeVisible();
  await page.route("**/api/plugins/taste/suggestions/9401", (route) =>
    route.fulfill({ json: { ...suggestion, status: "accepted" } }),
  );
  const accepted = page.waitForRequest((r) => r.url().endsWith("/taste/suggestions/9401"));
  await card.getByRole("button", { name: "Edit", exact: true }).click();
  const entry = page.getByRole("textbox", { name: "Entry", exact: true });
  await entry.fill("long coats of any colour");
  await entry.press("Enter");
  expect((await accepted).postDataJSON()).toEqual({
    action: "accept",
    phrase: "long coats of any colour",
  });
  await expect(page.getByRole("button", { name: "Undo", exact: true })).toBeVisible();
});

test("A new project's suggestion shows what it fixes and the pictures it holds @shared", async ({
  page,
}) => {
  await page.route("**/api/plugins/dream/inbox?*", (route) =>
    route.fulfill({
      json: {
        proposals: [
          {
            createdAt: 1,
            draft: {
              brief: { description: "Harbours after dark" },
              constraints: {},
              enabled: true,
              name: "Harbour Nights",
            },
            evidence: [],
            examples: [
              "A trawler under floodlights",
              "Rain on an empty quay",
              "A crane against the stars",
              "Nets mended by lamplight",
              "Fog over moored boats",
            ],
            id: 9501,
            kind: "project",
            scope: "Fixed: harbours at night; open: boats, weather and people",
            status: "pending",
            title: "Harbour Nights",
            why: "From 14 liked harbour pictures",
          },
        ],
      },
    }),
  );
  await open(page, "/dream-settings/suggestions");
  const card = page.getByRole("article").filter({ hasText: "Harbour Nights" });
  await expect(
    card.getByText("Fixed: harbours at night; open: boats, weather and people"),
  ).toBeVisible();
  await expect(card.getByRole("listitem")).toHaveCount(5);
});
