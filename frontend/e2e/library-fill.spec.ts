import { expect, holdFirst, open, test } from "./fixtures";
import { openFilters, pick, pickFilter } from "./helpers";

test("Fill Details shows its progress and saves only the LoRAs kept @shared", async ({ page }) => {
  await page.route("**/api/settings/deployment", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), agent: true } });
  });
  const lora = (id: string, name: string) => ({
    id,
    kind: "loras",
    name,
    description: "",
    installed: true,
    uncensored: false,
    version: 1,
    data: {},
  });
  const ink = lora("harbour-ink", "Harbour Ink"),
    wash = lora("harbour-wash", "Harbour Wash");
  await page.route(/\/api\/library\/items\/loras(\?|$)/, (route) =>
    route.fulfill({ json: { items: [ink, wash] } }),
  );
  let release = () => {};
  const held = new Promise<void>((done) => (release = done));
  await page.route("**/api/library/fill/loras/*", async (route) => {
    const entry = route.request().url().endsWith("ink") ? ink : wash;
    if (entry === wash) await held;
    await route.fulfill({
      json: {
        entry: { ...entry, data: { triggers: [entry.name.toLowerCase()], role: "style" } },
        found: ["triggers"],
        suggested: ["role"],
      },
    });
  });
  const saved: string[] = [];
  await page.route("**/api/library/items/loras/*", (route) => {
    saved.push(new URL(route.request().url()).pathname.split("/").pop()!);
    return route.fulfill({ json: route.request().postDataJSON() });
  });
  await open(page, "/administration/loras");
  await page.getByRole("button", { name: "Select", exact: true }).click();
  const bar = page.getByRole("toolbar", { name: "Selection", exact: true });
  await bar.getByRole("button", { name: "All", exact: true }).click();
  await bar.getByRole("button", { name: "Fill Details", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Fill Details", exact: true });
  await expect(dialog.getByRole("status")).toHaveText("1 of 2 LoRAs read");
  // Closing it keeps reading, with the way back above the list.
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog).toBeHidden();
  release();
  await expect(page.getByText("2 LoRAs read", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Check Details", exact: true }).click();
  await expect(dialog.getByText("harbour ink", { exact: true })).toBeVisible();
  await dialog.getByText("Harbour Wash", { exact: true }).click();
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => saved).toEqual(["harbour-ink"]);
  await expect(dialog).toBeHidden();
});

test("LoRAs filters installed, available and outdated @shared", async ({ page }) => {
  await page.route(/\/api\/library\/items\/loras/, (route) =>
    route.fulfill({
      json: {
        items: (
          [
            ["installed-lora", "Installed LoRA", true, false],
            ["available-lora", "Available LoRA", false, false],
            ["outdated-lora", "Outdated LoRA", true, true],
          ] as const
        ).map(([id, name, installed, outdated]) => ({
          id,
          kind: "loras",
          name,
          description: "",
          installed,
          outdated,
          uncensored: false,
          version: 1,
          data: { kind: "image" },
        })),
      },
    }),
  );
  await open(page, "/administration/loras");
  const panel = await openFilters(page);
  await pickFilter(panel, "Status", "Available");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Remove Available", exact: true })).toBeVisible();
  await expect(page.getByText("Available LoRA", { exact: true })).toBeVisible();
  await expect(page.getByText("Installed LoRA", { exact: true })).toHaveCount(0);
});

test("Check Each opens every LoRA not reviewed in turn, saving it as reviewed or skipping it @shared", async ({
  page,
}) => {
  const lora = (id: string, name: string, reviewed?: object) => ({
    id,
    kind: "loras",
    name,
    description: "Soft fog over water",
    installed: true,
    uncensored: id === "harbour-ink",
    version: 2,
    reviewed,
    data: { filled: { name: { by: "suggested", value: name } } },
  });
  let items = [
    lora("harbour-ink", "Harbour Ink"),
    lora("harbour-old", "Harbour Old", { at: 1, by: "Alex" }),
    lora("harbour-wash", "Harbour Wash"),
  ];
  await page.route(/\/api\/library\/items\/loras(\?|$)/, (route) =>
    route.fulfill({ json: { items } }),
  );
  const saved: { id: string; name: string; review?: boolean; uncensored: boolean }[] = [];
  await page.route("**/api/library/items/loras/*", (route) => {
    const entry = route.request().postDataJSON();
    saved.push(entry);
    items = items.map((l) => (l.id === entry.id ? { ...entry, reviewed: { at: 2 } } : l));
    return route.fulfill({ json: entry });
  });
  await open(page, "/administration/loras");
  await expect(page.getByText("2 LoRAs not reviewed", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Check Each", exact: true }).click();
  const first = page.getByRole("dialog", { name: "Check LoRA 1 of 2", exact: true });
  await first.getByLabel("Name", { exact: true }).fill("Harbour Ink Wash");
  await first.getByRole("button", { name: "Save & Mark Reviewed", exact: true }).click();
  const second = page.getByRole("dialog", { name: "Check LoRA 2 of 2", exact: true });
  await expect(second.getByLabel("Name", { exact: true })).toHaveValue("Harbour Wash");
  await second.getByRole("button", { name: "Skip", exact: true }).click();
  await expect(second).toBeHidden();
  await expect(page.getByText("1 LoRA not reviewed", { exact: true })).toBeVisible();
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({
    id: "harbour-ink",
    name: "Harbour Ink Wash",
    review: true,
    uncensored: true,
  });
});

test("Fill Details that lands late leaves the record opened meanwhile as it is @shared", async ({
  page,
}) => {
  await page.route("**/api/settings/deployment", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), agent: true } });
  });
  const lora = (id: string, name: string) => ({
    id,
    kind: "loras",
    name,
    description: "",
    installed: true,
    uncensored: false,
    version: 0,
    data: {},
  });
  const ink = lora("harbour-ink", "Harbour Ink");
  await page.route(/\/api\/library\/items\/loras/, (route) =>
    route.fulfill({ json: { items: [ink, lora("harbour-wash", "Harbour Wash")] } }),
  );
  await open(page, "/administration/loras");
  const more = (name: string) =>
    page.getByRole("button", { name: `More for ${name}`, exact: true }).click();
  const filling = await holdFirst(
    page,
    (url) => url.pathname === "/api/library/fill/loras/harbour-ink",
    { entry: { ...ink, data: { triggers: ["harbour ink"] } }, found: ["triggers"], suggested: [] },
  );
  await more("Harbour Ink");
  await pick(page, "Fill Details…");
  await filling.asked;
  await more("Harbour Wash");
  await pick(page, "Edit");
  const name = page
    .getByRole("dialog", { name: "Edit LoRA", exact: true })
    .getByRole("textbox", { name: "Name", exact: true });
  await name.fill("Harbour Wash, Late");
  await filling.answer();
  await expect(name).toHaveValue("Harbour Wash, Late");
});
