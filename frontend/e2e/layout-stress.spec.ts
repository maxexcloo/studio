import type { Locator, Page } from "@playwright/test";

import { expect, isPhone, open, test, unique, upload } from "./fixtures";
import { openModel, openSource, browser } from "./helpers-browse";
import { chatWithReply, log, openChat } from "./helpers-chat";

test.use({ serviceWorkers: "block" });

const UNBROKEN_TITLE =
  "UltraLongUnbrokenTitle_2026_12_27_StudioLayoutStressCheck_WithZeroSpacesAndManyCharacters_v99";
const UNBROKEN_FILE =
  "studio_generated_20261227_ultra_long_unbroken_filename_with_seed_9876543210_final_master.webp";
const UNBROKEN_URL =
  "https://example.invalid/very/long/unbroken/path/segment/for/layout/stress/verification/item_000123456789";

/** Asserts no document-level horizontal overflow and no horizontal overflow inside `box`. */
async function expectContained(page: Page, box: Locator) {
  const docOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(docOverflow).toBeLessThanOrEqual(1);

  const metrics = await box.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return {
      overflow: el.scrollWidth - el.clientWidth,
      left: r.left,
      right: r.right,
      vw: window.innerWidth,
    };
  });
  expect(metrics.overflow).toBeLessThanOrEqual(2);
  expect(metrics.left).toBeGreaterThanOrEqual(-1);
  expect(metrics.right).toBeLessThanOrEqual(metrics.vw + 1);
}

/** Asserts that no text in `box` is cut off without an ellipsis to say so. */
async function expectLegible(box: Locator) {
  const cut = await box.evaluate((root) =>
    [root, ...root.querySelectorAll<HTMLElement>("*")]
      .filter((el) => {
        if (![...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim()))
          return false;
        // What only a screen reader reads is a pixel wide.
        if (el.clientWidth <= 1 || !el.checkVisibility({ visibilityProperty: true })) return false;
        const style = getComputedStyle(el);
        return (
          /hidden|clip/.test(style.overflowX) &&
          el.scrollWidth > el.clientWidth + 1 &&
          style.textOverflow !== "ellipsis" &&
          style.webkitLineClamp === "none"
        );
      })
      .map((el) => el.textContent!.trim().slice(0, 60)),
  );
  expect(cut).toEqual([]);
}

/** Asserts every visible button inside `container` stays within `bounds` with no horizontal clipping. */
async function expectButtonsInside(container: Locator, bounds: Locator) {
  const bound = (await bounds.boundingBox())!;
  expect(bound).toBeTruthy();
  const buttons = container.locator("button:visible");
  const count = await buttons.count();
  for (let i = 0; i < count; i++) {
    const b = await buttons.nth(i).boundingBox();
    if (!b || b.width === 0 || b.height === 0) continue;
    expect(b.x).toBeGreaterThanOrEqual(bound.x - 2);
    expect(b.x + b.width).toBeLessThanOrEqual(bound.x + bound.width + 2);
  }
}

test("Viewer header, bars and Details hold unbroken titles, URLs, filenames and many LoRAs without overflowing", async ({
  page,
  seeded,
}) => {
  const id = seeded.media[0]!;
  const patch = (item: Record<string, unknown>) => ({
    ...item,
    title: UNBROKEN_TITLE,
    fileName: UNBROKEN_FILE,
    notes: `Reference link ${UNBROKEN_URL} with extra context for verification.`,
    prompt: `A dramatic coastal lighthouse in golden storm light ${UNBROKEN_URL}`,
    modelName: "Very Long Photorealistic Cinema Model Display Name v4.5 Turbo",
    loraNames: {
      "lora-1": "Ultra Detailed Lighting & Volumetric Haze Enhancer v3",
      "lora-2": "Analog Film Grain & Warm Highlight Roll-Off XL",
      "lora-3": "Sharp Architectural Perspective & Lens Correction Pro",
      "lora-4": "Natural Skin Micro-Texture & Candid Motion Balance",
    },
    settings: {
      ...(item.settings as Record<string, unknown> | undefined),
      negative: `lowres, blurry, ${UNBROKEN_URL}`,
      loras: [
        { name: "lora-1", strength: 0.75 },
        { name: "lora-2", strength: 0.6 },
        { name: "lora-3", strength: 0.5 },
        { name: "lora-4", strength: 0.45 },
      ],
    },
  });

  await page.route(`**/api/media/${id}`, async (route) => {
    const res = await route.fetch();
    const json = (await res.json()) as Record<string, unknown>;
    await route.fulfill({ response: res, json: patch(json) });
  });
  await page.route("**/api/media?*", async (route) => {
    const res = await route.fetch();
    const json = (await res.json()) as { items?: Record<string, unknown>[] };
    if (Array.isArray(json.items)) {
      json.items = json.items.map((it) => (it.id === id ? patch(it) : it));
    }
    await route.fulfill({ response: res, json });
  });

  await open(page, `/images/${id}`);
  const header = page.locator("[data-viewer] header[data-chrome]").first();
  await expect(header).toBeVisible();
  await expectContained(page, header);
  await expectButtonsInside(header, header);

  const bar = page.locator('[data-viewer] [role="toolbar"]').first();
  await expect(bar).toBeVisible();
  await expectButtonsInside(bar, page.locator("[data-viewer] [data-chrome]").last());

  // Desktop opens with Details beside the media; phones open it from the Details button.
  const detailsRegion = isPhone(page)
    ? page.getByRole("dialog", { name: "Details", exact: true })
    : page.getByRole("complementary", { name: "Details", exact: true });
  if (isPhone(page)) await header.getByRole("button", { name: "Details", exact: true }).click();
  await expect(detailsRegion).toBeVisible();
  await expect(detailsRegion.getByText(UNBROKEN_FILE)).toBeVisible();
  await expectContained(page, detailsRegion);
  await expectButtonsInside(detailsRegion, detailsRegion);
});

test("Activity drawer holds unbroken prompts, long LoRAs and many references without overflowing", async ({
  page,
  seeded,
}) => {
  const id = seeded.media[0]!;
  const job = (jobId: number) => ({
    action: "",
    createdAt: Date.now() - 60_000,
    groupId: 700,
    id: jobId,
    kind: "image",
    model: "fixture-image",
    origin: "composer",
    originDetail: "VeryLongUnbrokenRunName_WithModelAndStatusCheck",
    progress: 0,
    prompt: `Prompt with ${UNBROKEN_URL} and unbroken_token_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`,
    title: UNBROKEN_TITLE,
    requestSummary: {
      count: 2,
      loras: [
        "ultra_long_unbroken_lora_identifier_version_alpha_001:0.8",
        "ultra_long_unbroken_lora_identifier_version_beta_002:0.6",
      ],
      negativePrompt: `artifacts, ${UNBROKEN_URL}`,
      references: Array.from({ length: 8 }, () => id),
      steps: 28,
    },
    provider: "radiance",
    results: null,
    retryable: true,
    status: "queued",
    updatedAt: Date.now(),
  });

  await page.route(/\/api\/events(\?|$)/, () => {});
  await page.route("**/api/jobs?*", (route) =>
    route.fulfill({ json: { items: [job(701), job(702)] } }),
  );
  await page.route("**/api/queue", (route) =>
    route.fulfill({
      json: {
        done: {},
        failed: 0,
        held: false,
        heldGroups: [],
        paused: false,
        queued: 2,
        running: 0,
      },
    }),
  );

  await open(page, "/images");
  await page.getByRole("button", { name: "Activity", exact: true }).click();
  const queue = page.getByRole("dialog", { name: /^Activity/ });
  await expect(queue).toBeVisible();
  await queue.getByRole("button", { name: /^Image 1/ }).click();
  await expect(queue.getByRole("img", { name: `Reference ${id}`, exact: true })).toHaveCount(8);
  await expectContained(page, queue);
  await expectButtonsInside(queue, queue);
});

test("Dream video comparison side-picker stays clear of video controls and Dream Details wraps cleanly", async ({
  page,
  request,
  seeded,
}) => {
  const base = (await (await request.get(`/api/media/${seeded.media[0]!}`)).json()) as Record<
    string,
    unknown
  >;
  const aiNote =
    "Natural continuous motion across the whole frame with clear lighting progression and consistent proportions throughout.";
  const longReason = `Comparison generated for ${UNBROKEN_URL} testing narrow screen wrapping.`;
  const sideA = {
    ...base,
    id: seeded.media[0]!,
    kind: "video",
    duration: 5,
    title: UNBROKEN_TITLE,
    modelName: "Very Long Local Video Diffusion Model Display Name 14B",
  };
  const sideB = {
    ...base,
    id: seeded.media[0]! + 99999,
    kind: "video",
    duration: 5,
    title: `${UNBROKEN_TITLE}_B`,
    modelName: "Another Extremely Long Cloud Video Model Display Name Pro",
  };
  const card = {
    id: 9001,
    axis: "model",
    createdAt: Date.now(),
    format: "pair",
    kind: "video",
    members: 2,
    prompt: "A surfer carving across bright ocean spray in real time.",
    provider: "radiance",
    question: "Which video model delivers smoother real-time water motion and sharper detail?",
    reason: longReason,
    source: "comparison",
    status: "ready",
    inputs: {
      sides: [
        { label: "Very Long Local Video Diffusion Model Display Name 14B" },
        { label: "Another Extremely Long Cloud Video Model Display Name Pro" },
      ],
    },
    choices: [
      { mediaId: sideA.id, aiScore: 8, aiNote },
      { mediaId: sideB.id, aiScore: 7, aiNote: "Slightly softer wave texture." },
    ],
    jobs: [
      {
        id: 1,
        label: "Very Long Local Video Diffusion Model Display Name 14B",
        model: "fixture-video",
        media: [sideA],
      },
      {
        id: 2,
        label: "Another Extremely Long Cloud Video Model Display Name Pro",
        model: "fixture-video",
        media: [sideB],
      },
    ],
  };

  await page.route("**/api/plugins/dream/cards?*", (route) =>
    route.fulfill({ json: { cards: [card], total: 1 } }),
  );
  await page.route("**/api/plugins/dream/count", (route) =>
    route.fulfill({
      json: {
        image: { ready: 0, running: 0 },
        video: { ready: 1, running: 0 },
      },
    }),
  );

  await open(page, "/dream");
  const kindBtn = page.getByRole("button", { name: /^(Images|Videos)/ });
  if (((await kindBtn.textContent()) ?? "").startsWith("Images")) {
    await kindBtn.click();
    await page.getByRole("menuitemradio", { name: /^Videos/ }).click();
  }

  const sidePicker = page.getByRole("button", { name: /Model.*1 of 2/ });
  await expect(sidePicker).toBeVisible();
  const playBtn = page.getByRole("button", { name: /^(Play|Pause)$/ }).first();
  if (await playBtn.isVisible()) {
    const pickerBox = (await sidePicker.boundingBox())!;
    const controlsBox = (await playBtn.locator("xpath=..").boundingBox())!;
    expect(pickerBox.x + pickerBox.width).toBeLessThanOrEqual(controlsBox.x + 1);
  }

  await page.getByRole("button", { name: "Details", exact: true }).first().click();
  const sheet = page.getByRole("dialog", { name: "Details", exact: true });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByText(aiNote)).toBeVisible();
  await expectContained(page, sheet);
  await expectButtonsInside(sheet, sheet);
});

test("A comparison holds unbroken titles, prompts and side labels without overflowing", async ({
  page,
  request,
}) => {
  const mediaIds = [
    await upload(request, "Stress Dawn.png", [200, 120, 60]),
    await upload(request, "Stress Dusk.png", [60, 80, 140]),
  ];
  const made = await request.post("/api/plugins/compare/comparisons", {
    data: { title: unique("Stress Pair"), mediaIds },
  });
  const { id } = (await made.json()) as { id: number };
  await page.route(`**/api/plugins/compare/comparisons/${id}`, async (route) => {
    const res = await route.fetch();
    const json = await res.json();
    json.title = UNBROKEN_TITLE;
    json.prompt = `A lighthouse in storm light ${UNBROKEN_URL}`;
    json.variants[0].label = `${UNBROKEN_TITLE}_A`;
    json.variants[1].label = "Very Long Photorealistic Cinema Model Display Name v4.5 Turbo";
    await route.fulfill({ response: res, json });
  });
  await open(page, `/compare/${id}`);
  const comparison = page.getByRole("dialog", { name: "Comparison", exact: true });
  await expect(
    comparison.getByRole("heading", { name: UNBROKEN_TITLE, exact: true, level: 1 }),
  ).toBeVisible();
  await expectContained(page, comparison);
  await expectLegible(comparison);
});

test("A chat holds an unbroken title, message and link without overflowing", async ({
  page,
  request,
}) => {
  const chat = await chatWithReply(
    request,
    UNBROKEN_TITLE,
    `${UNBROKEN_FILE} is at ${UNBROKEN_URL} with \`${UNBROKEN_FILE}\``,
  );
  await openChat(page, chat);
  await expect(log(page).getByText(UNBROKEN_FILE).first()).toBeVisible();
  // The pane, as a message's actions reach past the log into its padding.
  await expectContained(
    page,
    page
      .locator(".pane")
      .filter({ has: log(page) })
      .last(),
  );
  await expectLegible(log(page));
});

test("A Civitai model's Details hold a long name, tags and trigger words without overflowing", async ({
  page,
}) => {
  await page.route("**/api/plugins/civitai/models/7", async (route) => {
    const res = await route.fetch();
    const json = await res.json();
    json.name = UNBROKEN_TITLE;
    json.creator = { ...json.creator, username: "a_painter_with_an_extremely_long_unbroken_name" };
    json.tags = [UNBROKEN_FILE, "a tag of several quite ordinary words", "ink"];
    for (const version of json.modelVersions) version.trainedWords = [UNBROKEN_FILE, "inkwash"];
    await route.fulfill({ response: res, json });
  });
  const details = await openModel(page);
  await expect(details.getByText(UNBROKEN_TITLE, { exact: true }).first()).toBeVisible();
  await expectContained(page, details);
  await expectLegible(details);
});

test("Reddit's posts hold unbroken titles, authors and flair without overflowing", async ({
  page,
}) => {
  await page.route("**/api/plugins/reddit/listing?*", async (route) => {
    const res = await route.fetch();
    const json = await res.json();
    for (const post of json.items ?? [])
      Object.assign(post, {
        author: "a_heron_watcher_with_an_extremely_long_unbroken_name",
        flair: "Original Content From a Very Long Weekend Away",
        title: `${UNBROKEN_TITLE} ${UNBROKEN_URL}`,
      });
    await route.fulfill({ response: res, json });
  });
  await openSource(page, "Reddit");
  const post = browser(page).locator("[data-post=heron1]");
  await expect(post).toContainText(UNBROKEN_TITLE);
  await expectContained(page, post);
  await expectLegible(post);
});

test("Suggestions hold unbroken words, long names and many thumbnails without overflowing", async ({
  page,
  request,
  seeded,
}) => {
  const word = UNBROKEN_TITLE;
  const make = async (name: string) => {
    const brief = { description: `A lighthouse ${word}`, avoid: "" };
    const made = await request.post("/api/plugins/dream/projects", {
      data: { name, brief, enabled: true },
    });
    expect(made.ok()).toBe(true);
    return (await made.json()) as { id: number };
  };
  const project = await make(unique("Coast_UnbrokenProjectNameWithManyCharacters"));
  const folded = await make(unique("Fold_UnbrokenProjectNameWithManyCharacters"));
  const shared = {
    createdAt: 1,
    evidence: Array.from({ length: 12 }, (_, i) => seeded.media[i % seeded.media.length]!),
    examples: [word],
    scope: word,
    status: "pending",
    title: word,
    why: word,
  };
  const draft = {
    brief: { description: `A cliff ${UNBROKEN_URL}`, avoid: word, loras: [UNBROKEN_FILE] },
    constraints: {},
    enabled: true,
    name: word,
  };
  const proposals = [
    { ...shared, draft, id: 9801, kind: "project" },
    { ...shared, draft, id: 9802, kind: "merge", mergeId: folded.id, projectId: project.id },
  ];
  await page.route("**/api/plugins/dream/inbox?*", (route) =>
    route.fulfill({ json: { proposals } }),
  );
  const suggestion = {
    change: {
      dislikes: { add: [{ id: UNBROKEN_FILE, kind: "loras", never: true }] },
      forget: [{ phrase: word }],
      likes: {
        add: [{ id: word, kind: "words" }],
        remove: [{ id: UNBROKEN_URL, kind: "words" }],
      },
    },
    createdAt: 1,
    id: 9803,
    kind: "generalise",
    preview: 12,
    status: "pending",
    title: word,
    why: word,
  };
  await page.route("**/api/plugins/taste/profile", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: {
        ...(await response.json()),
        asks: [{ id: 9804, kind: "avoid", phrase: word, count: 4, suggested: true }],
        suggestions: [suggestion],
      },
    });
  });

  await open(page, "/dream-settings/suggestions");
  const cards = page.getByRole("article");
  await expect(cards).toHaveCount(4);
  for (const card of await cards.all()) {
    await expectContained(page, card);
    await expectButtonsInside(card, card);
  }
  // The thumbnails keep their size and scroll within the card.
  const thumb = cards.first().getByRole("link", { name: "Open Result" }).first();
  const box = (await thumb.boundingBox())!;
  expect(Math.abs(box.width - box.height)).toBeLessThanOrEqual(1);
});
