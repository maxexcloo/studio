import { expect, isPhone, open, test, unique, upload } from "./fixtures";

// Suggestions come from a route: Dream makes none against the fake Radiance.
test.use({ serviceWorkers: "block" });

test("A suggested change shows each field it changes on its project's page, and its evidence opens @shared", async ({
  page,
  request,
}) => {
  const id = await upload(request, `${unique("Evidence")}.png`, [200, 120, 60]);
  const name = unique("Coast");
  const brief = { description: "A lighthouse at dusk", avoid: "" };
  const created = await request.post("/api/plugins/dream/projects", {
    data: { name, brief, enabled: true },
  });
  const project = (await created.json()) as { id: number };
  await page.route("**/api/plugins/dream/inbox?*", (route) =>
    route.fulfill({
      json: {
        proposals: [
          {
            createdAt: 1,
            draft: { name, brief: { ...brief, avoid: "fog" }, constraints: {}, enabled: false },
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
  await open(page, "/dream-settings/projects");
  const listed = page.getByRole("article").filter({ hasText: name });
  await expect(listed.getByText("1 Suggestion", { exact: true })).toBeVisible();
  await listed.getByRole("link", { name, exact: true }).click();
  const card = page
    .getByRole("dialog", { name, exact: true })
    .getByRole("article")
    .filter({ hasText: "Avoid fog" });
  await expect(card.getByText("Avoid", { exact: true })).toBeVisible();
  await expect(card.getByText("Disabled")).toBeVisible();
  await expect(card.getByText("Brief", { exact: true })).toHaveCount(0);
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

test("Taste's tidy-ups lead its page, and Edit changes what one adds @shared", async ({ page }) => {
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
  await open(page, "/dream-settings/taste");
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

test("A suggested project starts in one press where it stands, and Undo brings the suggestion back @shared", async ({
  page,
  request,
}) => {
  const name = unique("Harbour Nights");
  const draft = {
    brief: { description: "Harbours after dark" },
    constraints: {},
    enabled: true,
    name,
  };
  const proposal = {
    createdAt: Date.now() - 6 * 86_400_000,
    draft,
    evidence: [],
    examples: ["A trawler under floodlights", "Rain on an empty quay"],
    goesAt: Date.now() + 86_000_000,
    id: 9501,
    kind: "project",
    scope: "Fixed: harbours at night; open: boats, weather and people",
    status: "pending",
    title: name,
    why: "From 14 liked harbour pictures",
  };
  let started = 0;
  await page.route("**/api/plugins/dream/inbox?*", (route) =>
    route.fulfill({ json: { proposals: started ? [] : [proposal] } }),
  );
  // A real project stands in for the one accepting makes, and its events refresh the page.
  await page.route("**/api/plugins/dream/inbox/9501/decision", async (route) => {
    if (route.request().method() === "PUT") {
      const made = await request.post("/api/plugins/dream/projects", { data: draft });
      started = (await made.json()).id;
      await route.fulfill({ json: { ...proposal, status: "accepted", appliedId: started } });
    } else {
      const gone = started;
      started = 0;
      await request.delete(`/api/plugins/dream/projects/${gone}`);
      await route.fulfill({ json: proposal });
    }
  });
  await open(page, "/dream-settings/projects");
  const card = page.getByRole("article").filter({ hasText: name });
  await expect(card).toContainText("From 14 liked harbour pictures");
  await expect(card).toContainText("Goes in 1 Day");
  await card.getByRole("button", { name: "Edit", exact: true }).click();
  const form = page.getByRole("dialog", { name: "Edit Suggestion", exact: true });
  await expect(form.getByText(proposal.scope)).toBeVisible();
  await expect(form.getByRole("listitem")).toHaveCount(2);
  await form.getByRole("button", { name: "Cancel", exact: true }).click();

  await card.getByRole("button", { name: "Start", exact: true }).click();
  await expect(card).toHaveCount(1);
  await expect(card.getByRole("switch", { name: "Enabled" })).toBeChecked();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(card.getByRole("button", { name: "Start", exact: true })).toBeEnabled();
});

test("Taste's waiting suggestions show on Dream and Taste until each is decided", async ({
  page,
  request,
}) => {
  const suggestion = (id: number, title: string, word: string) => ({
    change: { dislikes: {}, likes: { remove: [{ id: word, kind: "words" }] } },
    createdAt: 1,
    id,
    kind: "duplicate",
    preview: 0,
    status: "pending",
    title,
    why: "Another entry already covers it.",
  });
  const all = [
    suggestion(9601, "Remove “sea mist”", "sea mist"),
    suggestion(9602, "Remove “old pier”", "old pier"),
  ];
  const decided = new Map<number, string>();
  await page.route("**/api/plugins/dream/inbox?*", (route) =>
    route.fulfill({ json: { proposals: [] } }),
  );
  await page.route("**/api/plugins/taste/profile", async (route) => {
    const response = await route.fetch();
    const suggestions = all.filter((s) => !decided.has(s.id));
    await route.fulfill({ response, json: { ...(await response.json()), suggestions } });
  });
  // A real note's change stands in for the event a decision publishes.
  const changed = async () => {
    const notes = "/api/plugins/taste/notes";
    const note = await request.post(notes, { data: { text: unique("Harbour light") } });
    expect(note.ok()).toBe(true);
    expect((await request.delete(`${notes}/${(await note.json()).id}`)).ok()).toBe(true);
  };
  await page.route("**/api/plugins/taste/suggestions/*", async (route) => {
    const id = Number(route.request().url().split("/").at(-1));
    if (route.request().method() === "DELETE") decided.delete(id);
    else decided.set(id, route.request().postDataJSON().action);
    const status = { accept: "accepted", refuse: "refused" }[decided.get(id) ?? ""] ?? "pending";
    await route.fulfill({ json: { ...all.find((s) => s.id === id), status } });
    await changed();
  });

  await open(page, "/dream");
  const more = page.getByRole("button", { name: "More", exact: true });
  await expect(more).toHaveText("2");
  await more.click();
  const taste = page.getByRole("menuitem", { name: /^Taste/ });
  await expect(taste).toContainText("2");
  await taste.click();

  const layer = page.getByRole("dialog", { name: isPhone(page) ? "Taste" : "Dream", exact: true });
  const cards = layer.getByRole("article");
  const first = cards.filter({ hasText: "sea mist" });
  await first.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(cards).toHaveCount(1);
  expect(decided.get(9601)).toBe("accept");
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(cards).toHaveCount(2);
  await first.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(cards).toHaveCount(1);
  await cards.getByRole("button", { name: "Decline", exact: true }).click();
  await expect(cards).toHaveCount(0);
  expect(decided.get(9602)).toBe("refuse");
  await open(page, "/dream");
  await expect(more).toBeVisible();
  await expect(more).toHaveText("");
});

test("Clear Suggestions clears Dream's on Projects and Taste's on Taste, and Undo brings them back @shared", async ({
  page,
}) => {
  const proposal = {
    createdAt: 1,
    draft: { brief: { description: "Harbours" }, constraints: {}, enabled: true, name: "Harbours" },
    evidence: [],
    id: 9701,
    kind: "project",
    status: "pending",
    title: "Harbours",
  };
  const tidyUps = [9702, 9703].map((id) => ({
    change: { dislikes: {}, likes: { remove: [{ id: `sea mist ${id}`, kind: "words" }] } },
    createdAt: 1,
    id,
    kind: "duplicate",
    preview: 0,
    status: "pending",
    title: `Remove “sea mist ${id}”`,
    why: "Another entry already covers it.",
  }));
  await page.route("**/api/plugins/dream/inbox?*", (route) =>
    route.fulfill({ json: { proposals: [proposal] } }),
  );
  await page.route("**/api/plugins/taste/profile", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), suggestions: tidyUps } });
  });
  await page.route("**/api/plugins/dream/inbox/clear", (route) =>
    route.fulfill({ json: { dismissed: 1, ids: [proposal.id] } }),
  );
  await page.route("**/api/plugins/dream/inbox/9701/decision", (route) =>
    route.fulfill({ json: proposal }),
  );
  await page.route("**/api/plugins/taste/suggestions/*", (route) =>
    route.fulfill({ json: tidyUps.find((s) => route.request().url().endsWith(`/${s.id}`)) }),
  );
  const sent = (method: string, path: string) =>
    page.waitForRequest((r) => r.method() === method && r.url().endsWith(path));
  const undo = page.getByRole("button", { name: "Undo", exact: true });

  await open(page, "/dream-settings/projects");
  const layer = page.getByRole("dialog", {
    name: isPhone(page) ? "Projects" : "Dream",
    exact: true,
  });
  const more = layer.getByRole("button", { name: "More", exact: true });
  const [menu, create] = await Promise.all([
    more.boundingBox(),
    layer.getByRole("button", { name: "New Project", exact: true }).boundingBox(),
  ]);
  expect(create!.y).toBeLessThan(menu!.y + menu!.height);
  await more.click();
  const cleared = sent("POST", "/inbox/clear");
  await page.getByRole("menuitem", { name: "Clear Suggestions" }).click();
  await cleared;
  const restored = sent("DELETE", "/inbox/9701/decision");
  await undo.click();
  await restored;

  await open(page, "/dream-settings/taste");
  await expect(page.getByRole("article").first()).toContainText("Only tidies the list.");
  const refused = tidyUps.map((s) => sent("PUT", `/taste/suggestions/${s.id}`));
  await page.getByRole("button", { name: "Clear Suggestions", exact: true }).click();
  await Promise.all(refused);
  const undone = tidyUps.map((s) => sent("DELETE", `/taste/suggestions/${s.id}`));
  await undo.click();
  await Promise.all(undone);
});
