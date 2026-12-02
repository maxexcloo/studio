import { type Page, expect, test } from "@playwright/test";

import {
  chooseView,
  create,
  expandComposer,
  fixtures,
  image,
  openNav,
  openPresets,
  profiles,
  section,
  stamp,
  toolbarSearch,
} from "./fixtures";

/** A catalogue toolbar's Updates ▾ action. */
async function updates(page: Page, action: "Check" | "Update All") {
  await page.getByRole("button", { name: "Updates", exact: true }).click();
  await page.getByRole("menuitem", { name: action, exact: true }).click();
}

test("The Library opens on Presets and groups Cards, Model Setup and Prompting", async ({
  page,
}) => {
  await fixtures(page);
  await page.goto("/library");
  const groups = {
    Cards: ["Inbox", "Characters", "Outfits", "Scenes"],
    "Model Setup": ["Files", "Imports", "LoRAs", "Models"],
    Prompting: ["Guides", "Instructions", "Presets", "Templates"],
  };
  const order = Object.values(groups).flat();
  if ((page.viewportSize()?.width || 1440) < 768) {
    const select = page.getByRole("combobox", { name: "Library Section", exact: true });
    await expect(select).toHaveText("Presets");
    await expect(select).toHaveJSProperty("tagName", "BUTTON");
    await select.press("ArrowDown");
    await expect(page.getByRole("option")).toHaveText(order);
    await select.press("Escape");
    await expect(select).toBeFocused();
    await expect(page.getByRole("listbox")).toBeHidden();
  } else {
    const nav = page.getByRole("navigation", { name: "Library Sections", exact: true });
    await expect(nav.getByRole("link", { name: "Presets", exact: true })).toHaveAttribute(
      "aria-current",
      "page",
    );
    for (const [group, links] of Object.entries(groups))
      await expect(
        nav.getByRole("group", { name: group, exact: true }).getByRole("link"),
      ).toHaveText(links);
    await expect(nav.getByRole("link")).toHaveText(order);
  }
  for (const label of groups.Cards) {
    await section(page, "Library", label);
    await expect(
      page.getByRole("region", { name: `Library: ${label}`, exact: true }),
    ).toBeVisible();
  }
});

test("Inbox applies quick decisions immediately and restores only failed selections", async ({
  page,
}) => {
  await fixtures(page);
  const suggestions = ["Harbour", "Workshop"].map((name) => ({
    id: name.toLowerCase(),
    kind: "scenes",
    name,
    description: `A quiet ${name.toLowerCase()}.`,
    provenance: "explicit",
    source: { id: `source-${name}`, thumbnailUrl: image },
  }));
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/card-inbox", (route) => route.fulfill({ json: { suggestions } }));
  await page.route("**/api/card-inbox/*/*", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/accept")) await held;
    if (path.endsWith("/workshop/accept"))
      return route.fulfill({ status: 400, json: { error: "The workshop could not be accepted." } });
    const index = suggestions.findIndex(({ id }) => path.includes(`/${id}/`));
    if (index >= 0) suggestions.splice(index, 1);
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto("/library");
  await section(page, "Library", "Inbox");
  const inbox = page.getByRole("region", { name: "Library: Inbox", exact: true });
  const harbour = page.getByRole("checkbox", { name: "Select Harbour", exact: true });
  const workshop = page.getByRole("checkbox", { name: "Select Workshop", exact: true });
  await expect(harbour).toBeVisible();
  await inbox.getByText("A quiet harbour.", { exact: true }).click();
  await expect(harbour).toBeChecked();
  await expect(workshop).not.toBeChecked();
  await page.getByRole("checkbox", { name: "Select All", exact: true }).check();
  await page.getByRole("button", { name: "Accept Selected", exact: true }).click();
  try {
    await expect(harbour).toHaveCount(0);
    await expect(workshop).toHaveCount(0);
    await expect(inbox).toBeVisible();
  } finally {
    release();
  }
  await expect(workshop).toBeChecked();
  await expect(page.getByText("The workshop could not be accepted.")).toBeVisible();
  await expect(harbour).toHaveCount(0);
  const confirmed = page.waitForResponse(
    (response) => response.url().endsWith("/api/card-inbox") && response.ok(),
  );
  await inbox.getByRole("button", { name: "Decline", exact: true }).click();
  await expect(workshop).toHaveCount(0);
  await confirmed;
  await expect(inbox.getByText("No suggestions.", { exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/library#inbox$/);

  const close = page.getByRole("button", { name: "Close Library", exact: true });
  await close.click();
  await expect(close).toBeHidden();
  await openNav(page, "Library");
  await expect(page.getByRole("region", { name: "Library: Presets", exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/library$/);
  await page.goto("/library#inbox");
  await expect(inbox.getByText("No suggestions.", { exact: true })).toBeVisible();
  await close.click();
  await expect(close).toBeHidden();

  suggestions.push({
    id: "garden",
    kind: "scenes",
    name: "Garden",
    description: "A courtyard garden.",
    provenance: "explicit",
    source: { id: "source-Garden", thumbnailUrl: image },
  });
  await openNav(page, "Library");
  await section(page, "Library", "Inbox");
  await expect(inbox.getByRole("checkbox", { name: "Select Garden", exact: true })).toBeVisible();
});

test("The Library Inbox stays reachable after a failed read and offers retry @shared", async ({
  page,
}) => {
  await fixtures(page);
  let available = false;
  await page.route("**/api/card-inbox", (route) =>
    available
      ? route.fulfill({ json: { suggestions: [] } })
      : route.fulfill({ status: 500, json: { error: "Inbox is temporarily unavailable." } }),
  );
  await page.goto("/library");
  await section(page, "Library", "Inbox");
  const inbox = page.getByRole("region", { name: "Library: Inbox", exact: true });
  await expect(inbox.getByText("Inbox is temporarily unavailable.", { exact: true })).toBeVisible();
  available = true;
  await inbox.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(inbox.getByText("No suggestions.", { exact: true })).toBeVisible();
});

test("The queue lists model downloads to stop, resume, retry or discard one at a time", async ({
  page,
}) => {
  const studio = await fixtures(page);
  let freshModelReads = 0;
  const downloadedProfile = {
    ...profiles[0],
    id: "image:downloaded",
    label: "Downloaded Model",
    recipe: undefined,
  };
  await page.route(/\/api\/models(?:\?.*)?$/, (route) => {
    const fresh = !new URL(route.request().url()).searchParams.has("cached");
    if (fresh) freshModelReads++;
    // Like the server, a fresh read refreshes the cached catalogue that later cached reads return.
    return route.fulfill({
      json: {
        profiles: freshModelReads ? [...profiles, downloadedProfile] : profiles,
      },
    });
  });
  studio.jobs.push({
    id: "generation-kept",
    status: "running",
    input: { prompt: "Keep generating" },
  });
  const active = {
    id: "active",
    file: "active.safetensors",
    folder: "loras",
    status: "downloading",
    receivedBytes: 1048576,
    totalBytes: 4194304,
  };
  const queued = { id: "queued", file: "queued.safetensors", folder: "loras", status: "queued" };
  const paused = {
    id: "paused",
    file: "paused.safetensors",
    folder: "loras",
    status: "paused",
    receivedBytes: 2097152,
    totalBytes: 4194304,
  };
  const failed = {
    id: "failed",
    file: "failed.safetensors",
    folder: "loras",
    status: "failed",
    error: "Connection interrupted",
    retryable: true,
  };
  const state = {
    active: active as typeof active | null,
    queued: [queued],
    paused: [paused],
    recent: [
      failed,
      {
        id: "completed",
        file: "completed.safetensors",
        folder: "loras",
        status: "done",
        finishedAt: "2026-10-23T10:00:00.000Z",
      },
      { ...failed, id: "completed", file: "completed.safetensors" },
    ] as any[],
  };
  const requests: { path: string; id: string; discard?: boolean }[] = [];
  let failCancel = true;
  let parked = true;
  const parkedError =
    "ComfyUI isn't running, so it can't receive downloads. Start it in Settings › Workers.";
  await page.route("**/api/models/downloads**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() === "POST") {
      const { id, discard } = route.request().postDataJSON();
      requests.push({ path, id, ...(discard ? { discard } : {}) });
      if (discard) {
        // Like the server while ComfyUI is parked: discarding writes to its model library.
        if (parked) {
          parked = false;
          return route.fulfill({ status: 409, json: { ok: false, error: parkedError } });
        }
        state.paused = state.paused.filter((item) => item.id !== id);
        state.recent = state.recent.map((item) =>
          item.id === id && item.status === "paused"
            ? { ...item, status: "cancelled", receivedBytes: 0 }
            : item,
        );
      } else if (path.endsWith("/cancel")) {
        if (failCancel) {
          failCancel = false;
          return route.fulfill({
            status: 503,
            json: { error: "Worker is reconnecting. Try again." },
          });
        }
        expect(id).toBe(active.id);
        state.active = null;
        state.paused.push({ ...active, status: "paused" });
        state.recent.unshift({ ...active, status: "paused" });
      } else {
        const source = [...state.paused, ...state.recent].find((item) => item.id === id);
        expect(source).toBeTruthy();
        state.paused = state.paused.filter((item) => item.id !== id);
        state.queued.push({ ...source, status: "queued" });
      }
    }
    return route.fulfill({ json: state });
  });
  await page.goto("/images");
  // A finished download refreshes the models without the queue being open.
  await expect.poll(() => freshModelReads).toBeGreaterThan(0);
  await page.getByRole("button", { name: "Open Status", exact: true }).click();
  const queue = page.getByRole("dialog", { name: "Queue", exact: true });
  const download = (file: string) =>
    queue.getByRole("group", { name: `Download ${file}`, exact: true });
  await expect(queue.getByText("Keep generating", { exact: true })).toBeVisible();
  await expect(download(active.file)).toContainText("Downloading · 25%");
  await expect(download("completed.safetensors")).toHaveCount(0);
  expect(requests).toEqual([]);
  const press = (file: string, action: string) =>
    download(file).getByRole("button", { name: action, exact: true }).click();
  await press(active.file, "Stop");
  await expect(page.getByText("Worker is reconnecting. Try again.", { exact: true })).toBeVisible();
  await expect(download(active.file)).toContainText("Downloading");
  await press(active.file, "Stop");
  await expect(download(active.file)).toContainText("Stopped");
  await expect(download(queued.file)).toContainText("Queued");
  await press(paused.file, "Resume");
  await expect(download(paused.file)).toContainText("Queued");
  await press(failed.file, "Retry");
  await expect(download(failed.file)).toContainText("Queued");
  // Discarding a partial file confirms, and says so while ComfyUI is parked.
  await press(active.file, "Discard");
  const confirm = page.getByRole("dialog", { name: "Discard Download", exact: true });
  await confirm.getByRole("button", { name: "Discard", exact: true }).click();
  await expect(page.getByText(parkedError, { exact: true })).toBeVisible();
  await expect(download(active.file)).toBeVisible();
  await confirm.getByRole("button", { name: "Discard", exact: true }).click();
  await expect(confirm).toBeHidden();
  await expect(download(active.file)).toHaveCount(0);
  expect(requests).toEqual([
    { path: "/api/models/downloads/cancel", id: active.id },
    { path: "/api/models/downloads/cancel", id: active.id },
    { path: "/api/models/downloads", id: paused.id },
    { path: "/api/models/downloads", id: failed.id },
    { path: "/api/models/downloads/cancel", id: active.id, discard: true },
    { path: "/api/models/downloads/cancel", id: active.id, discard: true },
  ]);
  expect(studio.jobs[0].status).toBe("running");
  await page.keyboard.press("Escape");
  await expect(queue).toBeHidden();
  // The lasting failure notifications would sit over the phone composer's chips.
  const notifications = page.locator(".mantine-Notification-root");
  for (let count = await notifications.count(); count > 0; count--) {
    await notifications.first().getByRole("button").click();
    await expect(notifications).toHaveCount(count - 1);
  }
  await expandComposer(page);
  const profile = page.getByRole("combobox", { name: "Model", exact: true });
  await profile.click();
  await page.getByRole("option", { name: /^Downloaded Model\b/ }).click();
  await expect(profile).toHaveText("Downloaded Model");
  expect(studio.jobs).toHaveLength(1);
});

test("Catalogue checks updates and queues only the explicitly chosen available or free version", async ({
  page,
}) => {
  await fixtures(page);
  let checked = false,
    replacementVerified = false;
  const applied: { key: string; alternative?: boolean }[] = [];
  const items = [
    {
      key: "checkpoints/base.safetensors",
      title: "Base Model",
      file: "base.safetensors",
      folder: "checkpoints",
      kind: "checkpoint",
      installed: true,
      families: ["test"],
    },
    {
      key: "checkpoints/paid.safetensors",
      title: "Paid Version Model",
      file: "paid.safetensors",
      folder: "checkpoints",
      kind: "checkpoint",
      installed: true,
      families: ["test"],
    },
  ];
  await page.route("**/api/library/items", (route) =>
    route.fulfill({
      json: {
        items: items.map((item, index) => ({
          ...item,
          update:
            checked && !(replacementVerified && index === 0)
              ? {
                  state: "available",
                  latest: index
                    ? {
                        name: "Paid 3",
                        downloadable: false,
                        unavailable: { reason: "paid", note: "Paid release" },
                      }
                    : { name: "Version 2", downloadable: true },
                  ...(index
                    ? {
                        freeAlternative: { name: "Free 2", downloadable: true },
                        note: "Paid 3 is paid; Free 2 is free.",
                      }
                    : {}),
                }
              : { state: "current" },
          ...(applied.some((choice) => choice.key === item.key)
            ? {
                applied: {
                  state: replacementVerified && index === 0 ? "kept" : "downloading",
                  note:
                    replacementVerified && index === 0
                      ? "Replacement verified; existing file retained because a profile still uses it."
                      : "Existing file retained while its replacement downloads.",
                },
              }
            : {}),
        })),
      },
    }),
  );
  await page.route("**/api/library/updates/**", async (route) => {
    if (route.request().url().endsWith("/check")) checked = true;
    else applied.push(route.request().postDataJSON());
    return route.fulfill({ json: { ok: true, available: 2 } });
  });
  await page.goto("/images");
  await openNav(page, "Library");
  await section(page, "Library", "Files");
  const table = page.getByRole("table", { name: "Library Files", exact: true });
  await expect(table.getByText("base.safetensors", { exact: true })).toBeVisible();
  await updates(page, "Check");
  await expect(table.getByRole("row").filter({ hasText: "base.safetensors" })).toContainText(
    "Update Available",
  );
  expect(applied).toEqual([]);
  await table.getByRole("button", { name: "Actions for Base Model", exact: true }).click();
  await page.getByRole("menuitem", { name: "Update to Version 2", exact: true }).click();
  await expect(table.getByRole("row").filter({ hasText: "base.safetensors" })).toContainText(
    "Updating",
  );
  await table.getByRole("button", { name: "Actions for Paid Version Model", exact: true }).click();
  await page.getByRole("menuitem", { name: "Update to Free 2", exact: true }).click();
  await expect(table.getByRole("row").filter({ hasText: "paid.safetensors" })).toContainText(
    "Updating",
  );
  expect(applied).toEqual([{ key: items[0].key }, { key: items[1].key, alternative: true }]);
  replacementVerified = true;
  await updates(page, "Check");
  const original = table.getByRole("row").filter({ hasText: "base.safetensors" });
  await expect(original).toContainText(
    "Replacement verified; existing file retained because a profile still uses it.",
  );
  await expect(original.getByText("Installed", { exact: true })).toBeVisible();
  await original.getByRole("button", { name: "Actions for Base Model", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: /^Update to / })).toHaveCount(0);
  await page.keyboard.press("Escape");
  expect(applied).toHaveLength(2);
});

test("Update All applies every free update in one request", async ({ page }) => {
  await fixtures(page);
  let all = false;
  const item = (name: string, update: object) => ({
    key: `loras/${name}.safetensors`,
    title: name,
    file: `${name}.safetensors`,
    folder: "loras",
    kind: "lora",
    installed: true,
    families: ["test"],
    update: { state: "available", ...update },
    ...(all ? { applied: { state: "downloading", note: "Downloading." } } : {}),
  });
  await page.route("**/api/library/items", (route) =>
    route.fulfill({
      json: {
        items: [
          item("Style", { latest: { name: "Style 2", downloadable: true } }),
          {
            ...item("Detail", {
              latest: { name: "Detail 3", downloadable: false, unavailable: { reason: "paid" } },
              freeAlternative: { name: "Detail 2", downloadable: true },
            }),
            families: ["sdxl"],
          },
        ],
      },
    }),
  );
  const requests: unknown[] = [];
  await page.route("**/api/library/updates/apply", (route) => {
    requests.push(route.request().postDataJSON());
    all = true;
    return route.fulfill({ json: { ok: true, available: 2, started: 2, failed: [] } });
  });
  await page.goto("/images");
  await openNav(page, "Library");
  await section(page, "Library", "LoRAs");
  const loras = page.getByRole("region", { name: "Library: LoRAs", exact: true });
  await loras.getByRole("button", { name: "Filter LoRAs", exact: true }).click();
  const filters = page.getByRole("dialog", { name: "Filter LoRAs", exact: true });
  // Families are inline choices, All until one is chosen.
  const family = filters.getByRole("radiogroup", { name: "Family", exact: true });
  await expect(family.getByRole("radio", { name: "All", exact: true })).toBeChecked();
  await family.getByText("SDXL", { exact: true }).click();
  await expect(family.getByRole("radio", { name: "SDXL", exact: true })).toBeChecked();
  const table = loras.getByRole("table", { name: "Library LoRAs", exact: true });
  await expect(table.getByRole("row")).toHaveCount(2);
  await expect(table).toContainText("Detail");
  await filters.getByRole("button", { name: "Clear", exact: true }).click();
  await expect(table.getByRole("row")).toHaveCount(3);
  await loras.getByRole("button", { name: "Filter LoRAs", exact: true }).click();
  await updates(page, "Update All");
  // With nothing left to apply, Update All waits for the next check.
  await loras.getByRole("button", { name: "Updates", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "Update All", exact: true })).toBeDisabled();
  await page.keyboard.press("Escape");
  expect(requests).toEqual([{ all: true }]);
});

test("A paused LoRA installation can be resumed from the catalogue and moves to Installed", async ({
  page,
}) => {
  await fixtures(page);
  const key = "loras/film.safetensors";
  let state = "paused";
  await page.route("**/api/library/items", (route) =>
    route.fulfill({
      json: {
        items: [
          {
            key,
            title: "Film Grain",
            file: "film.safetensors",
            folder: "loras",
            kind: "lora",
            installed: state === "installed",
            installable: state !== "installed",
            ...(state === "installed" ? {} : { install: { state } }),
          },
        ],
      },
    }),
  );
  await page.route("**/api/library/catalogue/install", (route) => {
    expect(route.request().postDataJSON()).toEqual({ key });
    state = "downloading";
    return route.fulfill({ json: { ok: true, id: "install-film", status: state } });
  });
  await page.goto("/images");
  await openNav(page, "Library");
  await section(page, "Library", "LoRAs");
  await chooseView(page, "LoRAs", "Available");
  const table = page.getByRole("table", { name: "Library LoRAs", exact: true });
  const row = table.getByRole("row", { name: /Film Grain/ });
  await expect(row).toContainText("Install Paused");
  await row.getByRole("button", { name: "Actions for Film Grain", exact: true }).click();
  await page.getByRole("menuitem", { name: "Resume Install", exact: true }).click();
  await expect(row).toContainText("Installing");
  state = "installed";
  await expect(row).toHaveCount(0);
  await chooseView(page, "LoRAs", "Installed");
  await expect(row).toBeVisible();
  await chooseView(page, "LoRAs", "Outdated");
  await expect(page.getByText("Everything is up to date.", { exact: true })).toBeVisible();
});

test("A checkpoint profile draft can be retried after failure and refreshed into the model choices", async ({
  page,
}) => {
  await fixtures(page);
  let drafted = false,
    attempts = 0,
    modelReads = 0;
  const record = () => ({
    id: "checkpoint",
    title: "Imported Checkpoint",
    state: "ready",
    audit: "ready",
    input: { kind: "hf-file" },
    grade: { value: "Ready", reasons: [] },
    resources: [
      { name: "checkpoint.safetensors", status: "installed", role: "checkpoint", optional: false },
    ],
    results: drafted ? { profileId: "custom:checkpoint" } : {},
  });
  await page.route(/\/api\/models(?:\?.*)?$/, (route) => {
    modelReads++;
    return route.fulfill({
      json: {
        profiles: drafted
          ? [...profiles, { ...profiles[0], id: "custom:checkpoint", label: "Imported Checkpoint" }]
          : profiles,
      },
    });
  });
  await page.route("**/api/library/imports**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/draft-profile")) {
      attempts++;
      if (attempts === 1)
        return route.fulfill({
          status: 503,
          json: { error: "Draft assistant unavailable; existing import retained." },
        });
      drafted = true;
    }
    return route.fulfill({
      json: path === "/api/library/imports" ? { imports: [record()] } : { import: record() },
    });
  });
  await page.goto("/images");
  await openNav(page, "Library");
  await section(page, "Library", "Imports");
  await page.getByRole("button", { name: "Actions for Imported Checkpoint", exact: true }).click();
  await page.getByRole("menuitem", { name: "Review", exact: true }).click();
  const button = page.getByRole("button", { name: "Draft Model", exact: true });
  await button.click();
  await expect(
    page.getByText("Draft assistant unavailable; existing import retained.", { exact: true }),
  ).toBeVisible();
  await expect(button).toBeEnabled();
  const previousReads = modelReads;
  await button.click();
  await expect(
    page.getByText("Model drafted. Review it in Library › Models.", { exact: true }).first(),
  ).toBeVisible();
  await expect(button).toBeHidden();
  await expect.poll(() => modelReads).toBeGreaterThan(previousReads);
  expect(attempts).toBe(2);
});

test("Imports switch views by what they need: Download All Missing, substitutes to accept or reject, Clear Stale and Delete", async ({
  page,
}) => {
  await fixtures(page);
  const requests: { path: string; body: unknown }[] = [];
  let records = [
    {
      id: "imp-missing",
      name: "Missing Model",
      state: "needs-files",
      audit: "needs-files",
      resources: [
        {
          name: "missing.safetensors",
          want: { file: "missing.safetensors", folder: "loras" },
          status: "missing",
          downloadable: true,
        },
      ],
    },
    {
      id: "imp-close",
      name: "Close Recipe",
      state: "ready",
      audit: "substitute",
      resources: [
        {
          name: "DreamShaper",
          want: { file: "dreamshaper_8.safetensors", folder: "checkpoints" },
          status: "substitute",
          substitute: { file: "dreamshaper_9.safetensors", reason: "Version 9 instead of 8" },
        },
      ],
    },
    {
      id: "imp-failed",
      name: "Blocked Model",
      state: "failed",
      audit: "failed",
      stale: true,
      error: "HTTP 451",
      resources: [],
    },
    {
      id: "imp-ready",
      name: "Kept Model",
      state: "ready",
      audit: "ready",
      modelType: "LORA",
      baseModel: "Flux.1 D",
      resources: [
        {
          name: "kept.safetensors",
          want: { file: "kept.safetensors", folder: "loras" },
          status: "installed",
        },
      ],
    },
  ];
  await page.route("**/api/library/imports**", (route) => {
    const { pathname } = new URL(route.request().url());
    const method = route.request().method();
    if (method === "POST") requests.push({ path: pathname, body: route.request().postDataJSON() });
    if (pathname.endsWith("/clear-stale")) {
      const before = records.length;
      records = records.filter((record) => !record.stale);
      return route.fulfill({ json: { ok: true, cleared: before - records.length } });
    }
    if (pathname.endsWith("/download-missing"))
      return route.fulfill({ json: { ok: true, queued: 1, imports: 1, failures: [] } });
    if (pathname.endsWith("/substitute")) {
      records = records.map((record) =>
        record.id === "imp-close" ? { ...record, audit: "ready" } : record,
      );
      return route.fulfill({ json: { ok: true, import: records[1] } });
    }
    if (method === "DELETE") {
      records = records.filter((record) => !pathname.endsWith(`/${record.id}`));
      return route.fulfill({ json: { ok: true } });
    }
    return route.fulfill({ json: { imports: records } });
  });
  await page.goto("/images");
  await openNav(page, "Library");
  await section(page, "Library", "Imports");
  // Installed opens first; Needs Action groups imports by what each needs.
  await chooseView(page, "Imports", "Needs Action");
  await expect(page.getByText("Kept Model", { exact: true })).toBeHidden();
  const needs = page.getByRole("region", { name: "Missing Files · 1", exact: true });
  await expect(needs).toContainText("missing.safetensors: Not downloaded yet");
  await needs.getByRole("button", { name: "Download All Missing", exact: true }).click();
  // A substitute shows beside the file it stands in for.
  const substitutes = page.getByRole("table", { name: "Substitutes", exact: true });
  await expect(substitutes).toContainText("dreamshaper_8.safetensors");
  await expect(substitutes).toContainText("dreamshaper_9.safetensors");
  await substitutes
    .getByRole("button", {
      name: "Actions for Close Recipe: dreamshaper_8.safetensors",
      exact: true,
    })
    .click();
  await page.getByRole("menuitem", { name: "Accept", exact: true }).click();
  await expect(substitutes).toBeHidden();
  expect(requests).toEqual([
    { path: "/api/library/imports/download-missing", body: {} },
    {
      path: "/api/library/imports/imp-close/substitute",
      body: {
        index: 0,
        accept: true,
        expected: {
          file: "checkpoints/dreamshaper_8.safetensors",
          substitute: "dreamshaper_9.safetensors",
        },
      },
    },
  ]);
  await page.getByRole("button", { name: "Clear Stale", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Clear Stale Imports" })
    .getByRole("button", { name: "Clear Stale", exact: true })
    .click();
  await expect(page.getByText("Blocked Model", { exact: true })).toBeHidden();
  await expect(page.getByRole("button", { name: "Clear Stale", exact: true })).toBeHidden();
});

test("Library edits LoRA visibility, then confirms deletion", async ({ page }) => {
  await fixtures(page);
  const key = "loras/soft-style.safetensors";
  const item = {
    key,
    title: "Soft Texture",
    file: "soft-style.safetensors",
    folder: "loras",
    kind: "lora",
    installed: true,
  };
  let hidden: boolean | undefined;
  const removals: string[] = [];
  await page.route("**/api/library/items", (route) =>
    route.fulfill({ json: { items: removals.length ? [] : [{ ...item, hidden }] } }),
  );
  await page.route("**/api/library/catalogue", (route) => {
    const { key: edited, patch } = route.request().postDataJSON();
    expect(edited).toBe(key);
    hidden = patch.hidden === true || undefined;
    return route.fulfill({ json: { ok: true, key } });
  });
  await page.route("**/api/library/catalogue/remove", (route) => {
    removals.push(route.request().postDataJSON().key);
    return route.fulfill({ json: { ok: true, key, fileRemoved: true } });
  });
  await page.goto("/library#loras");
  const actions = page.getByRole("button", { name: "Actions for Soft Texture", exact: true });
  await actions.click();
  await expect(page.getByRole("menuitem")).toHaveText(["Edit", "Copy File Name", "Test", "Delete"]);
  await expect(page.getByRole("menuitem", { name: "Test", exact: true })).toBeEnabled();
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Edit Soft Texture", exact: true });
  const visibility = editor.getByRole("checkbox", { name: "Hidden", exact: true });
  await visibility.check();
  await editor.getByRole("button", { name: "Save", exact: true }).click();
  await expect(editor).toBeHidden();
  const row = page.getByRole("row", { name: /Soft Texture/ });
  await expect(row.getByText("Hidden", { exact: true })).toBeVisible();
  await actions.click();
  await expect(page.getByRole("menuitem", { name: "Test", exact: true })).toBeDisabled();
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  await expect(visibility).toBeChecked();
  await visibility.uncheck();
  await editor.getByRole("button", { name: "Save", exact: true }).click();
  await expect(editor).toBeHidden();
  await expect(row.getByText("Hidden", { exact: true })).toBeHidden();
  await actions.click();
  await expect(page.getByRole("menuitem", { name: "Test", exact: true })).toBeEnabled();
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Delete LoRA", exact: true });
  await expect(dialog).toBeVisible();
  expect(removals).toEqual([]);
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(actions).toBeHidden();
  expect(removals).toEqual([key]);
});

test("Bulk accepting visible substitutes keeps the failed choice selected for retry", async ({
  page,
}) => {
  await fixtures(page);
  const file = (name: string) => ({
    name,
    want: { file: `${name}.safetensors`, folder: "loras" },
    status: "substitute",
    substitute: { file: `${name}-new.safetensors`, reason: "New version" },
    accepted: false,
  });
  const records = [
    {
      id: "imp-close",
      name: "Close Recipe",
      state: "ready",
      audit: "substitute",
      resources: [file("first"), file("second")],
    },
    {
      id: "imp-other",
      name: "Other Recipe",
      state: "ready",
      audit: "substitute",
      resources: [file("third")],
    },
  ];
  const requests: { index: number; accept: boolean; expected?: unknown }[] = [];
  let releaseFirst!: () => void;
  const finishingFirst = new Promise<void>((resolve) => (releaseFirst = resolve));
  let rejectSecond = true;
  await page.route("**/api/library/imports**", async (route) => {
    const { pathname } = new URL(route.request().url());
    if (!pathname.endsWith("/substitute")) return route.fulfill({ json: { imports: records } });
    const record = records.find((item) => pathname.endsWith(`/${item.id}/substitute`))!;
    const body = route.request().postDataJSON();
    requests.push(body);
    const resource = record.resources.find(
      (item) => body.expected?.file === `loras/${item.want.file}`,
    )!;
    if (resource.name === "first") await finishingFirst;
    if (resource.name === "second" && rejectSecond) {
      rejectSecond = false;
      return route.fulfill({
        status: 503,
        json: { error: "The catalogue is temporarily unavailable." },
      });
    }
    resource.accepted = true;
    // A refresh can move a file; the failed selection still belongs to the file it named.
    if (resource.name === "first") record.resources.reverse();
    if (record.resources.every((resource) => resource.accepted)) record.audit = "ready";
    return route.fulfill({ json: { import: record } });
  });
  await page.goto("/library#imports");
  await chooseView(page, "Imports", "Needs Action");
  const search = await toolbarSearch(page, "Imports");
  await search.fill("Close Recipe");
  const table = page.getByRole("table", { name: "Substitutes", exact: true });
  const first = table.getByRole("checkbox", {
    name: "Select Close Recipe: first.safetensors",
    exact: true,
  });
  const second = table.getByRole("checkbox", {
    name: "Select Close Recipe: second.safetensors",
    exact: true,
  });
  const third = table.getByRole("checkbox", {
    name: "Select Other Recipe: third.safetensors",
    exact: true,
  });
  const accept = page.getByRole("button", { name: "Accept Selected", exact: true });
  await table.getByRole("checkbox", { name: "Select All Substitutes", exact: true }).check();
  await expect(first).toBeChecked();
  await expect(second).toBeChecked();
  await expect(third).toBeHidden();
  await accept.click();
  try {
    await expect.poll(() => requests.map(({ index }) => index)).toEqual([0]);
    await expect(accept).toBeDisabled();
  } finally {
    releaseFirst();
  }
  await expect(
    page.getByText("Couldn't accept substitutes: The catalogue is temporarily unavailable.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(first).toBeHidden();
  await expect(second).toBeChecked();
  await accept.click();
  await expect(second).toBeHidden();
  await expect(accept).toBeDisabled();
  expect(requests.map(({ index, accept }) => [index, accept])).toEqual([
    [0, true],
    [1, true],
    [0, true],
  ]);
  expect(requests[0].expected).toEqual({
    file: "loras/first.safetensors",
    substitute: "first-new.safetensors",
  });
  await search.fill("");
  await expect(third).toBeVisible();
  await expect(third).not.toBeChecked();
});

test("Catalogue views, sorting, search and filters order and narrow the list", async ({ page }) => {
  await fixtures(page);
  const model = (key: string, title: string, families: string[], installed = true) => ({
    key: `diffusion_models/${key}.safetensors`,
    title,
    file: `${key}.safetensors`,
    folder: "diffusion_models",
    kind: "diffusion_model",
    installed,
    families,
  });
  await page.route("**/api/library/items", (route) =>
    route.fulfill({
      json: {
        items: [
          model("xl", "XL Base", ["sdxl"]),
          model("Flux", "Flux Base", ["flux2_dev"]),
          model("later", "Later Model", ["sdxl"], false),
        ],
      },
    }),
  );
  await page.goto("/library#files");
  const table = page.getByRole("table", { name: "Library Files", exact: true });
  await expect(table.getByRole("row")).toHaveCount(3);
  const names = table.getByRole("button", { name: /^Edit / });
  await expect(names).toHaveText(["Flux Base", "XL Base"]);
  // Files sort by type, then family and name, until a header chooses otherwise; phones fold Type.
  if (!test.info().project.use.isMobile)
    await expect(table.getByRole("columnheader", { name: "Type", exact: true })).toHaveAttribute(
      "aria-sort",
      "ascending",
    );
  const name = table.getByRole("columnheader", { name: "Name", exact: true });
  await name.getByRole("button").click();
  await expect(name).toHaveAttribute("aria-sort", "ascending");
  await name.getByRole("button").click();
  await expect(name).toHaveAttribute("aria-sort", "descending");
  await expect(names).toHaveText(["XL Base", "Flux Base"]);
  await page.getByRole("button", { name: "Filter Files", exact: true }).click();
  await page
    .getByRole("radiogroup", { name: "Family", exact: true })
    .getByText("SDXL", { exact: true })
    .click();
  await expect(table.getByRole("row")).toHaveCount(2);
  await expect(table).toContainText("xl.safetensors");
  await page
    .getByRole("dialog", { name: "Filter Files", exact: true })
    .getByRole("button", { name: "Clear", exact: true })
    .click();
  await expect(table.getByRole("row")).toHaveCount(3);
  await page.getByRole("button", { name: "Filter Files", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Filter Files", exact: true })).toBeHidden();
  await (await toolbarSearch(page, "Files")).fill("flux");
  await expect(table.getByRole("row")).toHaveCount(2);
  // Escape leaves search, keeping the query and the Library open.
  await page.keyboard.press("Escape");
  await expect(table).toContainText("Flux.safetensors");
  await expect(table).not.toContainText("xl.safetensors");
  await (await toolbarSearch(page, "Files")).fill("nothing");
  await expect(page.getByText("No matches.", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Clear Search", exact: true }).click();
  await page.keyboard.press("Escape");
  await chooseView(page, "Files", "Available");
  await expect(table.getByRole("row")).toHaveCount(2);
  await expect(table).toContainText("later.safetensors");
});

test("LoRA rows distinguish same-title files and show unknown installation status", async ({
  page,
}) => {
  await fixtures(page);
  let inventoryError: string | undefined;
  const item = (id: string, family: string) => ({
    key: `loras/${id}.safetensors`,
    title: "Film Grain",
    file: `${id}.safetensors`,
    folder: "loras",
    kind: "lora",
    families: [family],
    installed: !inventoryError,
  });
  await page.route("**/api/library/items", (route) =>
    route.fulfill({
      json: {
        items: [item("film-sdxl", "sdxl"), item("film-flux", "flux2_dev")],
        inventoryError,
      },
    }),
  );
  await page.goto("/library#loras");
  const table = page.getByRole("table", { name: "Library LoRAs", exact: true });
  for (const id of ["film-sdxl", "film-flux"]) {
    const label = `Film Grain (loras/${id}.safetensors)`;
    const row = table.getByRole("row", { name: label, exact: true });
    await expect(row.getByRole("button", { name: `Edit ${label}`, exact: true })).toBeVisible();
    await expect(
      row.getByRole("button", { name: `Actions for ${label}`, exact: true }),
    ).toBeVisible();
  }

  inventoryError = "Installed files are unknown.";
  await page.reload();
  await expect(page.getByText("Installation status unknown.", { exact: true })).toBeVisible();
  await chooseView(page, "LoRAs", "Available");
  await expect(table.getByText("Unknown", { exact: true })).toHaveCount(2);
});

test("Library shows import grades and what each imported image is missing", async ({ page }) => {
  await fixtures(page);
  await page.route("**/api/library/imports/import-1", (route) =>
    route.fulfill({
      json: {
        import: {
          id: "import-1",
          name: "Watercolour Inspiration",
          state: "ready",
          audit: "ready",
          preset: {
            prompt: "Amber bird study",
            settings: { profileId: profiles[0].id, steps: 24 },
          },
        },
      },
    }),
  );
  await page.route("**/api/presets", (route) =>
    route.fulfill({
      json: {
        presets: [
          {
            id: "plain",
            name: "Amber Study",
            prompt: "Amber bird study",
            negative: "blur",
            settings: { steps: 24 },
            resources: [{ profileId: "image:test" }],
          },
          {
            id: "missing",
            name: "Missing Style Study",
            prompt: "A missing style study",
            negative: "",
            settings: { model: "foreign-model" },
            resources: [{ folder: "loras", status: "missing", weight: 0.8 }],
          },
        ],
      },
    }),
  );
  await create(page);
  await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("An unsaved owl");
  await page.goto("/library#imports");
  await chooseView(page, "Imports", "Needs Action");
  await expect(page.getByText("Watercolour Inspiration", { exact: true })).toBeVisible();
  await expect(
    page.getByText("watercolour.safetensors: Not downloaded yet", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Actions for Watercolour Inspiration", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Review", exact: true }).click();
  const review = page.getByRole("dialog", { name: "Watercolour Inspiration", exact: true });
  const confirm = page.getByRole("dialog", { name: "Load Inspiration", exact: true });
  await review.getByRole("button", { name: "Use Prompt", exact: true }).click();
  await expect(confirm).toBeVisible();
  await confirm.press("Escape");
  await expect(confirm).toBeHidden();
  await expect(review).toBeVisible();
  await review.getByRole("button", { name: "Use Settings", exact: true }).click();
  await confirm.getByRole("button", { name: "Replace", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(
    "Amber bird study",
  );
});

test("Library › Presets lists what each preset holds, renames with unique names, edits in the composer and deletes after asking", async ({
  page,
}) => {
  const state = await fixtures(page);
  state.presets.push(
    {
      id: "heron",
      title: "Heron",
      input: { prompt: "A grey heron" },
      parts: ["prompt"],
      savedAt: stamp,
    },
    {
      id: "detail",
      title: "Fine Detail",
      input: { loras: [{ name: "detail.safetensors", strength: 0.8, enabled: true }] },
      parts: ["loras"],
      family: "test",
      savedAt: stamp,
    },
  );
  await page.route(
    "**/api/user-presets/heron",
    async (route) => {
      await route.fulfill({ status: 409, json: { error: "A preset already has this name." } });
    },
    { times: 1 },
  );
  await page.goto("/library#presets");
  const table = page.getByRole("table", { name: "Presets", exact: true });
  await expect(table.getByRole("row", { name: /Heron/ })).toContainText("Prompt");
  // Saved dates read in Australian English whatever the browser's locale; phones leave them out.
  if (!test.info().project.use.isMobile)
    await expect(table.getByRole("row", { name: /Heron/ })).toContainText(/\d+ Oct 2026/);
  await expect(table.getByRole("row", { name: /Fine Detail/ })).toContainText("LoRAs");
  await page.getByRole("button", { name: "Actions for Heron", exact: true }).click();
  await page.getByRole("menuitem", { name: "Rename…", exact: true }).click();
  const rename = page.getByRole("dialog", { name: "Rename Preset", exact: true });
  const name = rename.getByRole("textbox", { name: "Name", exact: true });
  await name.fill("fine detail");
  await expect(rename.getByText("A preset has this name", { exact: true })).toBeVisible();
  await expect(rename.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  await name.fill("Grey Heron");
  await rename.getByRole("button", { name: "Save", exact: true }).click();
  await expect(rename.getByText("A preset already has this name.")).toBeVisible();
  await expect(name).toHaveValue("Grey Heron");
  await rename.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => state.presets[0].title).toBe("Grey Heron");
  await page.getByRole("button", { name: "Actions for Fine Detail", exact: true }).click();
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Delete Preset", exact: true })
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await expect.poll(() => state.presets.map((preset) => preset.id)).toEqual(["heron"]);
  await page.getByRole("button", { name: "Edit Grey Heron in Composer", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(
    "A grey heron",
  );
});

test("Selecting Presets takes a click, Space or Enter anywhere on a row", async ({ page }) => {
  const state = await fixtures(page);
  state.presets.push({
    id: "heron",
    title: "Heron",
    input: { prompt: "A grey heron" },
    parts: ["prompt"],
    savedAt: stamp,
  });
  await page.goto("/library#presets");
  const table = page.getByRole("table", { name: "Presets", exact: true });
  const row = table.getByRole("row", { name: "Heron", exact: true });
  const check = row.getByRole("checkbox", { name: "Select Heron", exact: true });
  await expect(row).toBeVisible();
  await page
    .getByRole("region", { name: "Library: Presets", exact: true })
    .getByRole("button", { name: "Select Items", exact: true })
    .click();
  await row.getByText("Heron", { exact: true }).click();
  await expect(check).toBeChecked();
  await row.press(" ");
  await expect(check).not.toBeChecked();
  await row.press("Enter");
  await expect(check).toBeChecked();
  await check.click();
  await expect(check).not.toBeChecked();
});

test("Library preset loading confirms replacement and restores saved references without old run context", async ({
  page,
}) => {
  const state = await fixtures(page);
  const asset = {
    id: "saved-reference",
    name: "Saved Reference",
    slot: "image",
    url: image,
    thumbnailUrl: image,
    width: 1024,
    height: 1024,
  };
  state.presets.push({
    id: "reference-study",
    title: "Reference Study",
    input: {
      kind: "image",
      profileId: profiles[0].id,
      prompt: "A copper heron",
      referenceAssets: [{ assetId: asset.id, slot: "image" }],
      referenceDetails: [asset],
    },
  });
  await create(page);
  await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("An unsaved owl");
  await expect
    .poll(() =>
      page.evaluate(() =>
        Object.keys(localStorage).some(
          (key) =>
            key.startsWith("studio-composer-draft:") &&
            JSON.parse(localStorage.getItem(key)!).image.input.prompt === "An unsaved owl",
        ),
      ),
    )
    .toBe(true);
  await page.evaluate(() => {
    const key = Object.keys(localStorage).find((key) => key.startsWith("studio-composer-draft:"))!;
    const drafts = JSON.parse(localStorage.getItem(key)!);
    drafts.image.operation = "refine";
    drafts.image.parentItemId = "old-result";
    drafts.image.parentJobId = "old-job";
    drafts.image.references = [{ id: "old-reference", slot: "image" }];
    drafts.image.compare = { variants: [{ input: drafts.image.input, references: [] }], active: 0 };
    drafts.video.input.prompt = "Keep my video draft";
    localStorage.setItem(key, JSON.stringify(drafts));
  });
  await page.goto("/library#presets");
  const open = page.getByRole("button", { name: "Edit Reference Study in Composer", exact: true });
  await open.click();
  const confirm = page.getByRole("dialog", { name: "Load Preset", exact: true });
  await confirm.getByRole("button", { name: "Cancel", exact: true }).click();
  await open.click();
  await confirm.getByRole("button", { name: "Replace", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(
    "A copper heron",
  );
  await expect(page.getByRole("img", { name: "Reference 1", exact: true })).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const entry = Object.keys(localStorage).find((key) =>
          key.startsWith("studio-composer-draft:"),
        );
        const draft = entry ? JSON.parse(localStorage.getItem(entry)!).image : {};
        return {
          references: draft.references?.map((reference: { id: string }) => reference.id),
          operation: draft.operation,
          parentItemId: draft.parentItemId,
          compare: draft.compare,
          videoPrompt: entry ? JSON.parse(localStorage.getItem(entry)!).video.input.prompt : "",
        };
      }),
    )
    .toEqual({
      references: [asset.id],
      operation: "image",
      parentItemId: undefined,
      compare: undefined,
      videoPrompt: "Keep my video draft",
    });
});

for (const surface of ["Library", "Composer"])
  for (const dirty of ["settings", "references"])
    test(`${surface} protects promptless ${dirty} only when the loaded preset overwrites them`, async ({
      page,
    }) => {
      const state = await fixtures(page);
      state.presets.push(
        {
          id: "full-replacement",
          title: "Full Replacement",
          input: {
            kind: "image",
            profileId: profiles[0].id,
            prompt: "A saved bird",
            steps: 20,
            seed: "7",
            referenceAssets: [],
            referenceDetails: [],
          },
        },
        {
          id: "prompt-only",
          title: "Prompt Only",
          parts: ["prompt"],
          input: { prompt: "A saved bird" },
        },
      );
      const references =
        dirty === "references"
          ? [
              {
                id: "manual",
                slot: "image",
                name: "Manual",
                url: image,
                thumbnailUrl: image,
                width: 1024,
                height: 1024,
              },
            ]
          : [];
      const seed = dirty === "settings" ? "42" : "";
      await page.addInitScript(
        ({ references, seed, profileId }) => {
          localStorage.setItem(
            "studio-composer-draft:local",
            JSON.stringify({
              image: {
                input: {
                  kind: "image",
                  profileId,
                  prompt: "",
                  negative: "",
                  steps: seed ? 37 : 20,
                  seed,
                  loras: [],
                  referenceAssets: references.map((asset) => ({
                    assetId: asset.id,
                    slot: asset.slot,
                  })),
                },
                references,
                operation: "image",
                sessionId: "",
              },
            }),
          );
        },
        { references, seed, profileId: profiles[0].id },
      );
      if (surface === "Library") {
        await page.goto("/library#presets");
        await page
          .getByRole("button", { name: "Edit Full Replacement in Composer", exact: true })
          .click();
        const confirmation = page.getByRole("dialog", { name: "Load Preset", exact: true });
        await expect(confirmation).toBeVisible();
        await confirmation.getByRole("button", { name: "Cancel", exact: true }).click();
      } else {
        await create(page);
        await openPresets(page);
        await page.getByRole("combobox", { name: "Preset Name", exact: true }).click();
        await page.getByRole("option", { name: "Full Replacement", exact: true }).click();
        await expect(
          page.getByText("Replace the current prompt and settings with this preset?", {
            exact: true,
          }),
        ).toBeVisible();
        await page.getByRole("button", { name: "Cancel", exact: true }).click();
      }
      expect(
        await page.evaluate(() => {
          const draft = JSON.parse(localStorage.getItem("studio-composer-draft:local")!).image;
          return {
            prompt: draft.input.prompt,
            steps: draft.input.steps,
            seed: draft.input.seed,
            references: draft.references.map((asset: { id: string }) => asset.id),
          };
        }),
      ).toEqual({
        prompt: "",
        steps: seed ? 37 : 20,
        seed,
        references: references.map((asset) => asset.id),
      });
      if (surface === "Library") {
        await page
          .getByRole("button", { name: "Edit Prompt Only in Composer", exact: true })
          .click();
      } else {
        await page.getByRole("combobox", { name: "Preset Name", exact: true }).click();
        await page.getByRole("option", { name: "Prompt Only", exact: true }).click();
      }
      await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(
        "A saved bird",
      );
      await expect
        .poll(() =>
          page.evaluate(() => {
            const draft = JSON.parse(localStorage.getItem("studio-composer-draft:local")!).image;
            return {
              seed: draft.input.seed,
              references: draft.references.map((asset: { id: string }) => asset.id),
            };
          }),
        )
        .toEqual({ seed, references: references.map((asset) => asset.id) });
    });

test("Composer preset confirmation checks the output draft that will be overwritten", async ({
  page,
}) => {
  const state = await fixtures(page);
  state.presets.push({
    id: "video-preset",
    title: "Video Preset",
    input: { kind: "video", profileId: profiles[1].id, prompt: "A saved video", seed: "7" },
  });
  await page.addInitScript(
    ({ imageProfile, videoProfile }) => {
      const draft = (kind: string, profileId: string, seed: string) => ({
        input: { kind, profileId, prompt: "", seed },
        references: [],
        sessionId: "",
        operation: kind === "image" ? "image" : "animate",
      });
      localStorage.setItem(
        "studio-composer-draft:local",
        JSON.stringify({
          image: draft("image", imageProfile, ""),
          video: draft("video", videoProfile, "42"),
        }),
      );
    },
    { imageProfile: profiles[0].id, videoProfile: profiles[1].id },
  );
  await create(page);
  expect(
    await page.evaluate(
      () => JSON.parse(localStorage.getItem("studio-composer-draft:local")!).video.input.seed,
    ),
  ).toBe("42");
  await openPresets(page);
  await page.getByRole("combobox", { name: "Preset Name", exact: true }).click();
  await page.getByRole("option", { name: "Video Preset", exact: true }).click();
  await expect(
    page.getByText("Replace the current prompt and settings with this preset?", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(
    await page.evaluate(
      () => JSON.parse(localStorage.getItem("studio-composer-draft:local")!).video.input.seed,
    ),
  ).toBe("42");
});
