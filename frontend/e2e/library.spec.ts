import type { Page } from "@playwright/test";

import { expect, generate, isPhone, open, test, unique } from "./fixtures";
import { closeFilters, openFilters, pick, pickFilter } from "./helpers";

/** Administration's layer, named on phones by the section its title picks. */
const library = (page: Page) =>
  page
    .getByRole("dialog")
    .filter({ has: page.getByRole("button", { name: "Close", exact: true }) })
    .first();

/** A section's search field; phones open it from its button first. */
async function search(page: Page, label: string, text: string) {
  const field = page.getByRole("textbox", {
    name: `Search ${label}`,
    exact: true,
  });
  if (isPhone(page) && !(await field.isVisible()))
    await page.getByRole("button", { name: `Search ${label}`, exact: true }).click();
  await field.fill(text);
}

test("Administration opens on Library's sections and each one has its own address", async ({
  page,
}) => {
  test.skip(isPhone(page), "A phone's title picks the section");
  await open(page, "/administration");
  const nav = page.getByRole("navigation", {
    name: "Administration Sections",
    exact: true,
  });
  await expect(nav.getByRole("heading", { level: 3 })).toHaveText([
    "Administration",
    "Library",
    "Monitoring",
  ]);
  for (const [section, address] of [
    ["Templates", "templates"],
    ["LoRAs", "loras"],
    ["Workers", "workers"],
  ] as const) {
    await nav.getByRole("link", { name: section, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/administration/${address}$`));
  }
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect(page).not.toHaveURL(/\/administration/);
});

test("A link from before Library's sections moved lands on their new address @shared", async ({
  page,
}) => {
  for (const [old, now] of [
    ["/library/models", "/administration/models"],
    ["/library/taste", "/dream-settings/taste"],
    ["/library/projects?project=none", "/dream-settings/projects?project=none"],
    ["/settings/admin", "/administration"],
    ["/settings/dream", "/dream-settings/settings"],
    ["/settings/prompt-rules", "/dream-settings/taste"],
    ["/settings/workers", "/administration/workers"],
  ] as const) {
    await open(page, old);
    await expect(page).toHaveURL((url) => url.pathname + url.search === now);
  }
});

test("Models › Guide… opens the guide filed under the model's family @shared", async ({ page }) => {
  await open(page, "/administration/models");
  await search(page, "Models", "fixture-image");
  await page.getByRole("button", { name: "More for Fixture Image", exact: true }).click();
  await page.getByRole("menuitem", { name: "Guide…", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "New Guide", exact: true });
  await expect(editor.getByRole("textbox", { name: "ID", exact: true })).toHaveValue("sdxl");
  await editor.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(editor).toBeHidden();
});

test("Models lists a pool once and opens a model's editor @shared", async ({ page }) => {
  await open(page, "/administration/models");
  await expect(page.getByRole("button", { name: /^More for Fixture Pool/ })).toHaveCount(1);
  await search(page, "Models", "fixture-image");
  const row = page.getByRole("button", { name: /^Fixture Image( |$)/ });
  await expect(library(page).getByRole("heading", { level: 3 })).toContainText([/Images · SDXL/i]);
  // A collapsible group folds and unfolds its rows from its header.
  const toggle = library(page).getByRole("button", { name: /Images · SDXL/i });
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(row).toBeHidden();
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await row.click();
  await expect(page.getByRole("dialog", { name: /Model$/ })).toBeVisible();
});

test("Models sorts by name either way and opens Civitai from its toolbar @shared", async ({
  page,
}) => {
  await open(page, "/administration/models");
  // Two models of one group, as the groups keep their order whichever way their models sort.
  const order = async () =>
    (await page.getByRole("button", { name: /^Fixture (Inpaint|Pool)/ }).allTextContents())
      .map((row) => /^Fixture (Inpaint|Pool)/.exec(row)?.[1])
      .filter((name, i, all) => all.indexOf(name) === i);
  await page.getByRole("button", { name: "Sort", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "Name A–Z", exact: true }).click();
  await expect.poll(order).toEqual(["Inpaint", "Pool"]);
  await page.getByRole("button", { name: "Sort", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "Name Z–A", exact: true }).click();
  await expect.poll(order).toEqual(["Pool", "Inpaint"]);
  await page.getByRole("button", { name: "More", exact: true }).click();
  await pick(page, "Browse Civitai");
  await expect(page.getByRole("dialog", { name: "Browse", exact: true })).toBeVisible();
});

test("A phone's Library search clears and closes on Close Search", async ({ page }) => {
  test.skip(!isPhone(page), "Phones only");
  await open(page, "/administration/models");
  await search(page, "Models", unique("Nothing"));
  await expect(page.getByText("No Matches", { exact: true })).toBeVisible();
  // One × clears and closes it.
  await expect(page.getByRole("button", { name: "Clear", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Close Search", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sort", exact: true })).toBeVisible();
  await expect(page.getByText("No Matches", { exact: true })).toHaveCount(0);
});

test("LoRAs groups by type and family and filters by family, named as its model's card names it @shared", async ({
  page,
}) => {
  await page.route("**/api/models", async (route) => {
    const response = await route.fetch();
    const models = await response.json();
    Object.assign(models.data[0], {
      family: "harbour",
      familyName: "Harbour Family",
    });
    await route.fulfill({ response, json: models });
  });
  await page.route(/\/api\/library\/items\/loras/, (route) =>
    route.fulfill({
      json: {
        items: ["Harbour Light", "Reef Glow"].map((name, i) => ({
          id: name.toLowerCase().replace(" ", "-"),
          kind: "loras",
          name,
          description: "",
          installed: true,
          uncensored: false,
          version: 1,
          data: { family: i ? "reef" : "harbour" },
        })),
      },
    }),
  );
  await open(page, "/administration/loras");
  const reef = page.getByRole("button", {
    name: "More for Reef Glow",
    exact: true,
  });
  await expect(reef).toBeVisible();
  // A family no model here runs has no type of its own to sit under.
  await expect(
    library(page)
      .getByRole("heading", { level: 3 })
      .filter({ hasText: /^(Images · Harbour Family|Other · reef)$/ }),
  ).toHaveText(["Images · Harbour Family", "Other · reef"]);
  const panel = await openFilters(page);
  await pickFilter(panel, "Family", "Harbour Family");
  await page.keyboard.press("Escape");
  await expect(reef).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "More for Harbour Light", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Remove Harbour Family", exact: true }).click();
  await expect(reef).toBeVisible();
  await library(page).getByRole("button", { name: "All", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "Images", exact: true }).click();
  await expect(reef).toHaveCount(0);
});

test("Templates lists a new template, filters it by where it is used and finds it by its instruction @shared", async ({
  page,
}) => {
  const name = unique("Harbour template");
  await open(page, "/administration/templates");
  await page.getByRole("button", { name: "New Template", exact: true }).click();
  const dialog = page.getByRole("dialog", {
    name: "New Template",
    exact: true,
  });
  await dialog.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await dialog.getByRole("textbox", { name: "Instruction", exact: true }).fill("Add harbor light.");
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await expect(dialog).toBeHidden();
  await search(page, "Templates", name);
  const row = page.getByRole("button", {
    name: `More for ${name}`,
    exact: true,
  });
  await expect(row).toBeVisible();
  await page.getByRole("button", { name: "All", exact: true }).click();
  await pick(page, "Animate");
  await expect(row).toHaveCount(0);
  await page.getByRole("button", { name: "Animate", exact: true }).click();
  await pick(page, "All");
  await expect(row).toBeVisible();
  await search(page, "Templates", "Add harbor light");
  await expect(row).toBeVisible();
});

test("A model's editor offers the Rebalance its card lists and saves On as a switch @shared", async ({
  page,
  request,
}) => {
  await page.route("**/api/models", async (route) => {
    const response = await route.fetch();
    const models = await response.json();
    for (const m of models.data)
      if (m.id === "fixture-image") m.capabilities.rebalance = [false, true, "legacy", "balanced"];
    await route.fulfill({ response, json: models });
  });
  let saved: { data?: { defaults?: unknown } } = {};
  await page.route("**/api/library/items/models/fixture-image", (route) => {
    if (route.request().method() !== "PUT") return route.continue();
    saved = route.request().postDataJSON();
    return route.fulfill({ status: 409, json: { error: "Not saved" } });
  });
  await open(page, "/administration/models");
  await page.getByRole("button", { name: /^Fixture Image( |$)/ }).click();
  const editor = page.getByRole("dialog").last();
  await editor.getByRole("button", { name: /Rebalance/ }).click();
  await expect(page.getByRole("option")).toHaveText(["Default", "Off", "On", "Legacy", "Balanced"]);
  // A run refreshes the models, which leaves the open list be.
  const refreshed = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/models");
  await generate(request, { prompt: unique("A refresh") });
  await refreshed;
  await page.getByRole("option", { name: "On", exact: true }).click();
  await editor.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => saved.data?.defaults).toMatchObject({ rebalance: true });
});

test("Files filters by family, status and type, and Use Default shows every file again @shared", async ({
  page,
}) => {
  // Files lists what studio-agent keeps beside Radiance, which these tests run without.
  await page.route("**/api/settings/deployment", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), agent: true } });
  });
  await page.route("**/api/library/fleet", (route) =>
    route.fulfill({ json: { version: "1", models: [] } }),
  );
  const file = (
    directory: string,
    name: string,
    type: string,
    family: string,
    orphaned = false,
  ) => ({
    directory,
    name,
    path: `/${directory}/${name}`,
    size: 1024,
    modified: Date.now(),
    type,
    family,
    orphaned,
  });
  await page.route("**/api/library/files", (route) =>
    route.fulfill({
      json: {
        files: [
          file("models", "harbour-image.safetensors", "image", "SDXL"),
          file("models", "harbour-video.safetensors", "video", "Wan", true),
          file("loras", "harbour-ink.safetensors", "lora", "SDXL"),
        ],
        downloads: [],
        disks: [{ directories: ["loras", "models"], free: 1 << 30, total: 2 ** 31 }],
      },
    }),
  );
  await open(page, "/administration/files");
  const names = library(page).getByText(/^harbour-/);
  await expect(names).toHaveCount(3);
  // Show picks a folder.
  await page.getByRole("button", { name: "All", exact: true }).click();
  await pick(page, "LoRAs");
  await expect(names).toHaveText(["harbour-ink.safetensors"]);
  await page.locator('button[aria-haspopup="true"]', { hasText: /^LoRAs$/ }).click();
  await pick(page, "All");
  await expect(names).toHaveCount(3);
  const filters = page.getByRole("button", { name: "Filters", exact: true });
  let panel = await openFilters(page);
  await pickFilter(panel, "Type", "Video");
  await closeFilters(panel);
  await expect(names).toHaveText(["harbour-video.safetensors"]);
  await expect(filters).toContainText("1");
  panel = await openFilters(page);
  await pickFilter(panel, "Type", "Any");
  await pickFilter(panel, "Family", "SDXL");
  await pickFilter(panel, "Status", "In Radiance");
  await closeFilters(panel);
  await expect(names).toHaveText(["harbour-image.safetensors"]);
  await expect(filters).toContainText("2");
  panel = await openFilters(page);
  await panel.getByRole("button", { name: "Use Default", exact: true }).click();
  await closeFilters(panel);
  await expect(names).toHaveCount(3);
  // Sort orders the files within each folder; the choice is remembered, so it goes back.
  const models = library(page).getByText(/^harbour-(image|video)/);
  await page.getByRole("button", { name: "Sort", exact: true }).click();
  await pick(page, "Name Z–A");
  await expect(models).toHaveText(["harbour-video.safetensors", "harbour-image.safetensors"]);
  await page.getByRole("button", { name: "Sort", exact: true }).click();
  await pick(page, "Name A–Z");
  await expect(models).toHaveText(["harbour-image.safetensors", "harbour-video.safetensors"]);
});

test("A file opens the LoRA it holds @shared", async ({ page, request }) => {
  const id = `anchor-${Date.now()}`;
  await request.put(`/api/library/items/loras/${id}`, {
    data: { name: "Harbour Anchor", data: { family: "SDXL" } },
  });
  await page.route("**/api/settings/deployment", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), agent: true } });
  });
  const name = `${id}.safetensors`;
  const file = { directory: "loras", name, path: `/loras/${name}`, size: 1024, item: id };
  await page.route("**/api/library/files", (route) =>
    route.fulfill({
      json: { files: [{ ...file, modified: Date.now() }], downloads: [], disks: [] },
    }),
  );
  await open(page, "/administration/files");
  await expect(library(page).getByText("Harbour Anchor", { exact: true })).toBeVisible();
  await library(page).getByText(name, { exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue(
    "Harbour Anchor",
  );
});

test("Files selects several files and deletes them together @shared", async ({ page }) => {
  await page.route("**/api/settings/deployment", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), agent: true } });
  });
  const file = (directory: string, name: string) => ({
    directory,
    name,
    path: `/${directory}/${name}`,
    size: 1024,
    modified: Date.now(),
    orphaned: true,
  });
  await page.route("**/api/library/files", (route) =>
    route.fulfill({
      json: {
        files: [file("loras", "pick-a.safetensors"), file("loras", "pick-b.safetensors")],
        downloads: [],
        disks: [],
      },
    }),
  );
  const deleted: string[] = [];
  await page.route("**/api/library/files/loras/*", (route) => {
    deleted.push(decodeURIComponent(new URL(route.request().url()).pathname.split("/").pop()!));
    return route.fulfill({ status: 204 });
  });
  await open(page, "/administration/files");
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await library(page).getByText("pick-a.safetensors", { exact: true }).click();
  await library(page).getByText("pick-b.safetensors", { exact: true }).click();
  const bar = page.getByRole("toolbar", { name: "Selection", exact: true });
  await expect(bar.getByRole("status")).toHaveText("2 Selected");
  await bar.getByRole("button", { name: "Delete", exact: true }).click();
  await page
    .getByRole("alertdialog")
    .or(page.getByRole("dialog", { name: "Delete Files" }))
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await expect.poll(() => deleted.toSorted()).toEqual(["pick-a.safetensors", "pick-b.safetensors"]);
  await expect(bar).toBeHidden();
});

test("Fill Details opens a LoRA's editor with what it found and suggested @shared", async ({
  page,
}) => {
  await page.route("**/api/settings/deployment", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), agent: true } });
  });
  const lora = {
    id: "harbour-ink",
    kind: "loras",
    name: "Harbour Ink",
    description: "",
    installed: true,
    uncensored: false,
    version: 0,
    data: {},
  };
  await page.route(/\/api\/library\/items\/loras/, (route) =>
    route.fulfill({ json: { items: [lora] } }),
  );
  await page.route("**/api/library/fill/loras/harbour-ink", (route) =>
    route.fulfill({
      json: {
        entry: { ...lora, data: { triggers: ["harbour ink"], base: "SDXL", family: "sdxl" } },
        found: ["triggers"],
        suggested: ["base", "family"],
      },
    }),
  );
  await open(page, "/administration/loras");
  await page.getByRole("button", { name: "More for Harbour Ink", exact: true }).click();
  await pick(page, "Fill Details…");
  const editor = page.getByRole("dialog", { name: "Edit LoRA", exact: true });
  await expect(
    editor.getByText("Found Trigger Words. Suggested Base Model and Family. Save to keep them."),
  ).toBeVisible();
});

test("A LoRA's editor names the fields Fill Details gave and those a person changed since @shared", async ({
  page,
}) => {
  const lora = {
    id: "harbour-wash",
    kind: "loras",
    name: "Harbour Wash",
    description: "",
    installed: true,
    uncensored: false,
    version: 2,
    data: {
      triggers: ["harbour wash"],
      base: "Pony",
      filled: {
        triggers: { by: "found", value: ["harbour wash"] },
        base: { by: "suggested", value: "SDXL 1.0" },
      },
    },
  };
  await page.route(/\/api\/library\/items\/loras/, (route) =>
    route.fulfill({ json: { items: [lora] } }),
  );
  await open(page, "/administration/loras");
  await page.getByRole("button", { name: /^Harbour Wash/ }).click();
  const editor = page.getByRole("dialog", { name: "Edit LoRA", exact: true });
  await expect(
    editor.getByText("Found Trigger Words. Set by a person: Base Model.", { exact: true }),
  ).toBeVisible();
});

test("A video LoRA opens Videos from Show in Gallery and Use in Composer @shared", async ({
  page,
}) => {
  const lora = {
    id: "harbour-swell",
    kind: "loras",
    name: "Harbour Swell",
    description: "",
    installed: true,
    uncensored: false,
    version: 0,
    data: { family: "ltx2" },
  };
  await page.route(/\/api\/library\/items\/loras/, (route) =>
    route.fulfill({ json: { items: [lora] } }),
  );
  await open(page, "/administration/loras");
  const more = page.getByRole("button", { name: "More for Harbour Swell", exact: true });
  await more.click();
  await pick(page, "Show in Gallery");
  await expect(page).toHaveURL(/\/videos$/);
  await page.goBack();
  await more.click();
  await pick(page, "Use in Composer");
  await expect(page.getByRole("button", { name: "Generate Video", exact: true })).toBeVisible();
});

test("A template made elsewhere waits as Not Reviewed until an administrator marks it, and as Changed after a change made elsewhere @shared", async ({
  page,
}) => {
  const name = unique("Harbour review");
  const path = `/api/library/items/styles/${name.toLowerCase().replace(/\W+/g, "-")}`;
  const data = { kind: "change", instruction: "Add harbor fog.", group: "Scene" };
  await open(page, "/administration/templates");
  await page.request.put(path, { data: { name, data } });
  await search(page, "Templates", name);
  const row = page.getByRole("button", { name: `More for ${name}`, exact: true });
  await expect(page.getByText(/^Not Reviewed/).first()).toBeVisible();
  await row.click();
  await pick(page, "Mark Reviewed");
  await expect(row).toBeVisible();
  await expect(page.getByText(/^Not Reviewed/)).toHaveCount(0);
  await page.request.put(path, {
    data: { name, version: 1, data: { ...data, instruction: "Add thick harbor fog." } },
  });
  await expect(page.getByText(/^Changed/).first()).toBeVisible();
  await row.click();
  await pick(page, "Mark Reviewed");
  await expect(page.getByText(/^Changed/)).toHaveCount(0);
});

test("The model picker leaves out a model no one has reviewed and names it for administrators @shared", async ({
  page,
}) => {
  await page.route("**/api/models", async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { data: { id: string }[] };
    for (const m of body.data) if (m.id === "fixture-cold") Object.assign(m, { unreviewed: true });
    await route.fulfill({ response, json: body });
  });
  await open(page, "/create");
  await page
    .getByRole("group", { name: "Generation Inputs", exact: true })
    .getByRole("button", { name: /Fixture Image/ })
    .first()
    .click();
  const picker = page.getByRole("dialog", { name: "Model", exact: true });
  await expect(picker.getByText("Fixture Image", { exact: true })).toBeVisible();
  await expect(picker.getByText("Fixture Cold", { exact: true })).toHaveCount(0);
  await picker.getByRole("button", { name: "1 Not Reviewed", exact: true }).click();
  await expect(page).toHaveURL(/\/administration\/models\?reviewed=no/);
});

test("An upload from New LoRA says when it lands, by its name without the extension @shared", async ({
  page,
}) => {
  await page.route("**/api/settings/deployment", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), agent: true } });
  });
  await page.route("**/api/library/files/loras/**", (route) =>
    route.fulfill({ status: 201, json: {} }),
  );
  await open(page, "/administration/loras");
  await page.getByRole("button", { name: "New LoRA", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New LoRA" });
  await dialog.getByLabel("Upload a File").setInputFiles({
    name: "harbour-ink.safetensors",
    mimeType: "application/octet-stream",
    buffer: Buffer.from("weights"),
  });
  await dialog.getByRole("button", { name: "Upload", exact: true }).click();
  await expect(page.getByText("harbour-ink is ready", { exact: true })).toBeVisible();
});

test("Add to Radiance starts from the entry Studio works out for the file, which Copy Entry copies @shared", async ({
  page,
}) => {
  await page.route("**/api/settings/deployment", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), agent: true } });
  });
  await page.route("**/api/library/fleet", (route) =>
    route.fulfill({ json: { version: "1", models: [] } }),
  );
  await page.route("**/api/library/files", (route) =>
    route.fulfill({
      json: {
        files: [
          {
            directory: "models",
            name: "harbour-wan.rad",
            path: "/models/harbour-wan.rad",
            size: 40e9,
            modified: Date.now(),
            orphaned: true,
          },
        ],
        downloads: [],
        disks: [{ directories: ["models"], free: 1 << 30, total: 2 ** 31 }],
      },
    }),
  );
  await page.route("**/api/library/fleet/suggest?**", (route) =>
    route.fulfill({
      json: {
        entry: { name: "harbour-wan", model: "/models/harbour-wan.rad", tp: 2 },
        text: "harbour-wan:\n    model: /models/harbour-wan.rad\n    tp: 2\n",
        why: [
          "Its file is 40.0 GB, so it needs about 48.0 GB loaded; each card holds about 32.0 GB, so it takes 2 cards.",
        ],
      },
    }),
  );
  await open(page, "/administration/files");
  await page.getByRole("button", { name: "More for harbour-wan.rad", exact: true }).click();
  await pick(page, "Add to Radiance…");
  const dialog = page.getByRole("dialog", { name: "Add to Radiance", exact: true });
  await expect(dialog.getByText(/so it takes 2 cards\.$/)).toBeVisible();
  await expect(dialog.getByRole("spinbutton", { name: "Cards" })).toHaveValue("2");
  await expect(dialog.getByRole("button", { name: "Copy Entry", exact: true })).toBeVisible();
});

test("Delete removes the LoRAs it asked about, though one has left the list by then @shared", async ({
  page,
  request,
}) => {
  const words = unique("Parting tide");
  const names = [`${words} one`, `${words} two`];
  // IDs without the words searched for, so a new name takes one off the list.
  const loras = names.map(
    () => `/api/library/items/loras/${unique("kept").toLowerCase().replace(/\W+/g, "-")}`,
  );
  const data = { triggers: [], base: "SDXL", family: "sdxl" };
  for (const [i, path] of loras.entries())
    expect((await request.put(path, { data: { name: names[i], data } })).ok()).toBe(true);
  await open(page, "/administration/loras");
  await search(page, "LoRAs", words);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  for (const name of names) await library(page).getByText(name, { exact: true }).click();
  const bar = page.getByRole("toolbar", { name: "Selection", exact: true });
  await bar.getByRole("button", { name: "Delete", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Delete LoRAs", exact: true });
  await expect(dialog).toContainText("2 LoRAs");
  // Renamed elsewhere, it no longer matches the search.
  await request.put(loras[1]!, { data: { name: unique("Renamed"), version: 1, data } });
  await expect(bar.getByRole("status")).toHaveText("1 Selected");
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  for (const path of loras)
    await expect.poll(async () => (await request.get(path)).status()).toBe(404);
});
