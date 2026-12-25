// The screen tour: opens every screen, menu, dialog and sheet on the seeded account and saves a
// named screenshot of each, for a person or the daily review to look over. It asserts only that a
// screen opened; `mise run tour` runs it, apart from the functional specs.
import type { APIRequestContext, Locator, Page } from "@playwright/test";

import { expect, isPhone, open, type Seeded, settled, test } from "./fixtures";
import {
  action,
  chooseView,
  openFilters,
  pluginsOff,
  queuedJob,
  searchGallery,
  shown,
  tile,
  viewButton,
  viewerAction,
  withLoras,
} from "./helpers";
import { browser, civitaiPictures, civitaiViewer, openSource, showTab } from "./helpers-browse";
import { routeCards } from "./helpers-dream";
import { freshTrail, pictures, send } from "./helpers-iterate";
import { TOUR_DIR, type TourSeed, tourSeed } from "./tour";

type Context = { page: Page; request: APIRequestContext; seeded: Seeded; tour: TourSeed };
/** A screen: its file name, then how to reach it. `only` leaves it to one layout, which a tablet is neither of. */
type Screen = [
  name: string,
  show: (context: Context) => Promise<unknown>,
  only?: "desktop" | "phone",
];

const button = (scope: Page | Locator, name: string | RegExp) =>
  scope.getByRole("button", { name, exact: true }).first();
const dialog = (page: Page, name: string | RegExp) =>
  page.getByRole("dialog", { name, exact: true });
const menu = (page: Page) => expect(page.getByRole("menu").first()).toBeVisible();
/** Shows a browsed item's Details: desktop's panel, remembered per account, or a phone's sheet. */
const browsedDetails = async (page: Page) => {
  const toggle = button(page, "Details");
  if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
  await expect(
    page
      .getByRole("complementary", { name: "Details", exact: true })
      .or(page.getByRole("dialog", { name: "Details", exact: true }))
      .getByText("Prompt", { exact: true }),
  ).toBeVisible();
};
/** Opens a path and waits for a landmark of the screen. */
const at = async (
  page: Page,
  path: string,
  landmark: (page: Page) => ReturnType<Page["locator"]>,
) => {
  await open(page, path);
  await expect(landmark(page).first()).toBeVisible();
};
const gallery = (page: Page, path = "/images") =>
  at(page, path, (p) => p.locator(`a[data-id]${shown}`));
const viewer = async (page: Page, path: string) => {
  await open(page, path);
  await expect(action(page, "Details")).toBeVisible();
};
/** Opens the composer, then the popup of one of its chips. */
const composer = async (page: Page, chip?: string | RegExp) => {
  await open(page, "/create");
  await expect(page.getByRole("textbox", { name: "Prompt", exact: true }).first()).toBeVisible();
  if (!chip) return;
  // A chip opens a popup, a menu or, on a phone, a sheet over the composer's own.
  const layers = page.locator("[role=dialog], [role=menu], [role=listbox]");
  const before = await layers.count();
  await button(page, chip).click();
  await expect.poll(() => layers.count()).toBeGreaterThan(before);
};
const section = (base: string) => (id: string) => async (c: Context) => {
  await open(c.page, `/${base}/${id}`);
  // A section this deployment hides falls back to another, which its own screenshot covers.
  await expect(c.page).toHaveURL(new RegExp(`/${base}/${id}$`));
  await expect(c.page.getByRole("dialog").first()).toBeVisible();
};
const settings = section("settings");
const administration = section("administration");
const dreamSettings = section("dream-settings");
/** Holds a request open, so the screen stays in its loading state. */
const held = (page: Page, url: string | RegExp) => page.route(url, () => {});
/** Answers a listing with nothing in it, keeping the rest of its real response. */
const emptied = (page: Page, url: string | RegExp, key = "items") =>
  page.route(url, async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), [key]: [] } });
  });
const noCards = (page: Page) =>
  page.route("**/api/plugins/dream/cards?*", (route) => route.fulfill({ json: { cards: [] } }));
const account = async (page: Page) => {
  await gallery(page);
  await button(page, "Account").click();
  await menu(page);
};
const activity = async (page: Page) => {
  await gallery(page);
  await button(page, "Activity").click();
  await expect(dialog(page, /^Activity/)).toBeVisible();
};

const SCREENS: Screen[] = [
  // Pages
  ["images", (c) => gallery(c.page)],
  ["images-loading", async (c) => (await held(c.page, /\/api\/media\?/), open(c.page, "/images"))],
  ["images-empty", async (c) => (await emptied(c.page, /\/api\/media\?/), open(c.page, "/images"))],
  [
    "images-search-empty",
    async (c) => {
      await gallery(c.page);
      await searchGallery(c.page, "Nothing matches this lighthouse");
      await expect(c.page.locator(`a[data-id]${shown}`)).toHaveCount(0);
    },
  ],
  [
    "images-view-menu",
    async (c) => (await gallery(c.page), viewButton(c.page).click(), menu(c.page)),
  ],
  [
    "images-sort-menu",
    async (c) => (await gallery(c.page), button(c.page, "Sort").click(), menu(c.page)),
  ],
  ["images-filters", async (c) => (await gallery(c.page), openFilters(c.page))],
  [
    "images-selection",
    async (c) => {
      await gallery(c.page);
      await button(c.page, "Select").click();
      await tile(c.page, c.seeded.media[0]!).click();
      await expect(c.page.getByRole("toolbar", { name: "Selection", exact: true })).toBeVisible();
    },
  ],
  [
    "images-tile-menu",
    async (c) => {
      await gallery(c.page);
      await tile(c.page, c.seeded.media[0]!).click({ button: "right" });
      await menu(c.page);
    },
    "desktop",
  ],
  ["images-uploads", async (c) => (await gallery(c.page), chooseView(c.page, "Uploads"))],
  ["images-comparisons", async (c) => (await gallery(c.page), chooseView(c.page, "Comparisons"))],
  ["images-review", async (c) => (await gallery(c.page), chooseView(c.page, "Review"))],
  ["images-dream", async (c) => (await gallery(c.page), chooseView(c.page, "Dream"))],
  ["videos", (c) => gallery(c.page, "/videos")],
  ["videos-empty", async (c) => (await emptied(c.page, /\/api\/media\?/), open(c.page, "/videos"))],
  ["audio", (c) => at(c.page, "/audio", (p) => p.getByText(/tour shanty/i))],
  ["audio-empty", async (c) => (await emptied(c.page, /\/api\/media\?/), open(c.page, "/audio"))],
  ["chat", (c) => at(c.page, "/chat", (p) => p.getByRole("textbox", { name: "Search Chats" }))],
  [
    "chat-open",
    (c) =>
      at(c.page, `/chat/${c.seeded.conversation}`, (p) =>
        p.getByRole("log").getByText("Try a low sun behind"),
      ),
  ],
  [
    "chat-results",
    (c) =>
      at(c.page, `/chat/${c.tour.chat}`, (p) =>
        p.getByRole("heading", { name: "Tour Lighthouses" }),
      ),
  ],
  [
    "chat-new",
    async (c) => {
      await open(c.page, "/chat");
      await button(c.page, "New Chat").click();
      await expect(c.page.getByRole("heading", { name: "New Chat", exact: true })).toBeVisible();
    },
  ],
  [
    "chat-loading",
    async (c) => {
      await held(c.page, /\/api\/plugins\/chat\/conversations/);
      await open(c.page, `/chat/${c.seeded.conversation}`);
    },
  ],
  [
    "chat-model-menu",
    async (c) => {
      await open(c.page, `/chat/${c.seeded.conversation}`);
      await button(c.page, /^Fixture Chat/).click();
    },
  ],
  ["iterate-empty", (c) => freshTrail(c.page)],
  [
    "iterate",
    async (c) => {
      await freshTrail(c.page);
      await send(c.page, "A tour kettle on a bench");
      await expect(pictures(c.page, "A tour kettle on a bench").first()).toBeVisible();
      // The fake writer replies with the prompt this change asks for.
      await send(c.page, 'fixture:reply {"prompt":"A tour kettle on a bench, steaming"}');
      await expect(pictures(c.page, "A tour kettle on a bench, steaming").first()).toBeVisible();
    },
  ],
  [
    "dream",
    async (c) => {
      // The helper numbers its cards, which reads as Dream's variations of one idea.
      const prompt = "Blue boathouse on a jetty, study";
      await routeCards(c.page, c.request, c.tour.card, "image", prompt, 3);
      await at(c.page, "/dream", (p) => p.getByRole("button", { name: "Details" }));
    },
  ],
  [
    "dream-video",
    async (c) => {
      await routeCards(
        c.page,
        c.request,
        c.tour.video,
        "video",
        "Lenticular clouds drifting over a range, take",
      );
      await at(c.page, "/dream", (p) => p.getByRole("button", { name: "Details" }));
    },
  ],
  [
    "dream-empty",
    async (c) => {
      await noCards(c.page);
      await c.page.route("**/api/plugins/dream/state", async (route) => {
        const response = await route.fetch();
        await route.fulfill({ response, json: { ...(await response.json()), paused: false } });
      });
      await open(c.page, "/dream");
      await expect(c.page.getByText("No More Results")).toBeVisible();
    },
  ],
  [
    "dream-paused",
    async (c) => {
      await noCards(c.page);
      await open(c.page, "/dream");
      await expect(c.page.getByText("No More Results")).toBeVisible();
    },
  ],
  [
    "dream-loading",
    async (c) => (await held(c.page, "**/api/plugins/dream/cards?*"), open(c.page, "/dream")),
  ],

  // The top bar
  ["account-menu", (c) => account(c.page)],
  [
    "account-menu-colour-scheme",
    async (c) => (
      await account(c.page),
      c.page.getByRole("menuitem", { name: "Colour Scheme" }).click()
    ),
  ],
  [
    "account-menu-theme",
    async (c) => (await account(c.page), c.page.getByRole("menuitem", { name: "Theme" }).click()),
  ],
  [
    "shortcuts",
    async (c) => {
      await gallery(c.page);
      await c.page.keyboard.press("?");
      await expect(dialog(c.page, "Keyboard Shortcuts")).toBeVisible();
    },
    "desktop",
  ],
  [
    "install",
    async (c) => {
      await account(c.page);
      await c.page.getByRole("menuitem", { name: "Install Studio…" }).click();
      await expect(c.page.getByRole("dialog").first()).toBeVisible();
    },
    "phone",
  ],
  [
    "source-menu",
    async (c) => (await gallery(c.page), button(c.page, "Studio").click(), menu(c.page)),
  ],
  ["activity", (c) => activity(c.page)],
  [
    "activity-running",
    async (c) => {
      await c.page.route(/\/api\/jobs\?/, async (route) => {
        const response = await route.fetch();
        const json = await response.json();
        await route.fulfill({
          response,
          json: { ...json, items: [queuedJob("A tour queue at dawn"), ...(json.items ?? [])] },
        });
      });
      await activity(c.page);
    },
  ],
  [
    "activity-menu",
    async (c) => {
      await activity(c.page);
      await dialog(c.page, /^Activity/)
        .getByRole("button", { name: "More", exact: true })
        .click();
      await menu(c.page);
    },
  ],

  // The composer
  ["composer", (c) => composer(c.page)],
  ["composer-model", (c) => composer(c.page, /^Fixture Image/)],
  ["composer-loras", async (c) => (await withLoras(c.page, c.seeded), composer(c.page, "LoRAs"))],
  ["composer-references", (c) => composer(c.page, "References")],
  ["composer-size", (c) => composer(c.page, "Size & Aspect")],
  ["composer-count", (c) => composer(c.page, /^1 Image/)],
  ["composer-settings", (c) => composer(c.page, "Settings")],
  ["composer-ai-tools", (c) => composer(c.page, "AI Tools")],
  ["composer-compare", (c) => composer(c.page, "Compare")],
  ["composer-recent", (c) => composer(c.page, "Recent"), "desktop"],
  [
    "composer-video",
    async (c) => {
      await composer(c.page);
      await c.page
        .getByRole("navigation", { name: "Output", exact: true })
        .getByRole("link", { name: "Video", exact: true })
        .click();
      await expect(button(c.page, /^Generate/)).toBeVisible();
    },
  ],

  // The viewer and Compare
  ["viewer-image", (c) => viewer(c.page, `/images/${c.tour.image}`)],
  [
    "viewer-details",
    async (c) => {
      await viewer(c.page, `/images/${c.seeded.media[0]}`);
      await action(c.page, "Details").click();
      await expect(c.page.getByText("Dimensions").first()).toBeVisible();
    },
    // Desktop shows Details beside the media already.
    "phone",
  ],
  [
    "viewer-more-menu",
    async (c) => {
      await viewer(c.page, `/images/${c.seeded.media[0]}`);
      await action(c.page, "More").click();
      await menu(c.page);
    },
  ],
  ["viewer-upload", (c) => viewer(c.page, `/images/${c.seeded.uploads[0]}`)],
  ["viewer-video", (c) => viewer(c.page, `/videos/${c.tour.video}`)],
  ["viewer-audio", (c) => viewer(c.page, `/audio/${c.tour.audio}`)],
  [
    "compare",
    (c) =>
      at(c.page, `/compare/${c.tour.comparison}`, (p) =>
        p.getByRole("heading", { name: "Tour Harbours" }),
      ),
  ],

  // Browse
  ["browse-civitai", (c) => openSource(c.page, "Civitai")],
  [
    "browse-civitai-model",
    async (c) => {
      await openSource(c.page, "Civitai");
      await browser(c.page).getByRole("link", { name: "Ink Wash", exact: true }).click();
      await expect(civitaiViewer(c.page)).toBeAttached();
      if (isPhone(c.page)) await button(c.page, "Details").click();
    },
  ],
  [
    "browse-civitai-image",
    async (c) => {
      await civitaiPictures(c.page);
      await openSource(c.page, "Civitai");
      await showTab(c.page, "Images");
      await browser(c.page)
        .getByRole("link", { name: "Image by painter", exact: true })
        .first()
        .click();
      await browsedDetails(c.page);
    },
  ],
  ["browse-reddit", (c) => openSource(c.page, "Reddit")],
  [
    "browse-reddit-post",
    async (c) => {
      await openSource(c.page, "Reddit");
      // The flock's first picture carries its settings.
      await browser(c.page).locator("article[data-post=flock2]").click();
      await browsedDetails(c.page);
    },
  ],
  [
    "browse-reddit-places",
    async (c) => {
      await openSource(c.page, "Reddit");
      await browser(c.page)
        .getByRole("button", { name: /^Places: / })
        .click();
      await menu(c.page);
    },
  ],

  // Settings
  ...[
    "account",
    "appearance",
    "connections",
    "dream",
    "models",
    "notifications",
    "prompt-rules",
    "stats",
  ].map((id): Screen => [`settings-${id}`, settings(id)]),
  ...["projects", "suggestions", "taste"].map((id): Screen => [
    `dream-settings-${id}`,
    dreamSettings(id),
  ]),
  ["settings-shortcuts", settings("shortcuts"), "desktop"],
  ...(["Start", "Details", "Pictures"] as const).map((step): Screen => [
    `character-${step.toLowerCase()}`,
    async (c) => {
      await viewer(c.page, `/images/${c.seeded.media[0]}`);
      await viewerAction(c.page, "New Character…");
      const wizard = dialog(c.page, "New Character");
      if (step !== "Start") {
        await button(wizard, "Next").click();
        await expect(
          wizard.getByRole("textbox", { name: "Appearance", exact: true }),
        ).not.toBeEmpty();
      }
      if (step !== "Pictures") return expect(wizard).toBeVisible();
      await button(wizard, "Next").click();
      await button(wizard, "Make All").click();
      await expect(wizard.getByRole("group", { name: "Pictures" }).locator("img")).toHaveCount(4);
    },
  ]),
  [
    "dream-settings-discards",
    async (c) => {
      await c.page.route("**/api/plugins/dream/past?*", (route) =>
        route.fulfill({
          json: {
            nextCursor: "",
            results: c.seeded.media.map((mediaId, i) => ({
              choice: "pass",
              decidedAt: 1,
              hidden: true,
              key: `past-${i}`,
              kind: "image",
              mediaId,
              prompt: "A tour discard",
            })),
          },
        }),
      );
      await at(c.page, "/dream-settings/discards", (p) =>
        p.getByRole("dialog").locator("a[data-id]"),
      );
    },
  ],
  [
    "dream-settings-project",
    (c) =>
      at(c.page, `/dream-settings/projects?project=${c.seeded.project}`, (p) =>
        // Found by its Edit button, whatever the sheet is titled.
        p.getByRole("dialog").getByRole("button", { name: "Edit", exact: true }),
      ),
  ],

  // Administration
  [
    "administration-loras-listed",
    async (c) => (await withLoras(c.page, c.seeded), administration("loras")(c)),
  ],
  ...[
    "loras",
    "models",
    "templates",
    "about",
    "assistant",
    "connections",
    "generation",
    "performance",
    "plugins",
    "quality",
    "upkeep",
    "usage",
    "workers",
  ].map((id): Screen => [`administration-${id}`, administration(id)]),
  [
    "administration-files",
    async (c) => {
      // Files lists what studio-agent keeps beside Radiance, which the tour runs without.
      await c.page.route("**/api/settings/deployment", async (route) => {
        const response = await route.fetch();
        await route.fulfill({ response, json: { ...(await response.json()), agent: true } });
      });
      await c.page.route("**/api/library/fleet", (route) =>
        route.fulfill({ json: { version: "1", models: [] } }),
      );
      const file = (directory: string, name: string, type: string, family: string) => ({
        directory,
        name,
        path: `/${directory}/${name}`,
        size: 1 << 30,
        modified: Date.now(),
        type,
        family,
        orphaned: false,
      });
      await c.page.route("**/api/library/files", (route) =>
        route.fulfill({
          json: {
            files: [
              file("models", "tour-image.safetensors", "image", "SDXL"),
              file("models", "tour-video.safetensors", "video", "Wan"),
              file("loras", "tour-ink.safetensors", "lora", "SDXL"),
            ],
            downloads: [],
            disks: [{ directories: ["loras", "models"], free: 1 << 30, total: 2 ** 31 }],
          },
        }),
      );
      await at(c.page, "/administration/files", (p) => p.getByText("tour-image.safetensors"));
    },
  ],
  [
    "administration-plugins-off",
    async (c) => {
      await pluginsOff(c.page, { dream: {}, reddit: {} });
      await at(c.page, "/administration/plugins", (p) => p.getByText("Set Redlib URL first."));
    },
  ],
  [
    "administration-loading",
    async (c) => (
      await held(c.page, /\/api\/library\/items/),
      open(c.page, "/administration/templates")
    ),
  ],

  // Signed out
  [
    "sign-in",
    (c) =>
      at(c.page, "/sign-in?sign-in=signed-out", (p) =>
        p.getByRole("heading", { name: "Welcome Back" }),
      ),
  ],
];

for (const scheme of ["light", "dark"] as const)
  test.describe(scheme, () => {
    test.use({ colorScheme: scheme });
    for (const [name, show, only] of SCREENS)
      test(name, async ({ hasTouch, page, request, seeded }, info) => {
        const layout = isPhone(page) ? "phone" : hasTouch ? "tablet" : "desktop";
        test.skip(only !== undefined && only !== layout);
        const tour = tourSeed();
        const mutates = name === "iterate" || name === "character-pictures";
        // Hide the seeded failed job outside Activity/Workers so public screenshots don't show a red error badge.
        if (!name.startsWith("activity") && name !== "administration-workers") {
          await page.route(/\/api\/jobs(\?|$)/, async (route) => {
            if (route.request().method() !== "GET") return route.continue();
            const response = await route.fetch();
            const json = (await response.json()) as { items?: { status?: string }[] };
            if (!Array.isArray(json.items)) return route.fulfill({ response });
            await route.fulfill({
              response,
              json: { ...json, items: json.items.filter((job) => job.status !== "failed") },
            });
          });
        }
        // Keep parallel mutating screens (`iterate`, `character-pictures`) from leaking into gallery/composer shots.
        if (!mutates) {
          await page.route(/\/api\/media(\?|$)/, async (route) => {
            if (route.request().method() !== "GET") return route.continue();
            const response = await route.fetch();
            const json = (await response.json()) as {
              items?: { id: number }[];
              total?: number;
            };
            if (!Array.isArray(json.items)) return route.fulfill({ response });
            const items = json.items.filter((item) => item.id <= tour.lastMedia);
            const dropped = json.items.length - items.length;
            const total =
              typeof json.total === "number" ? Math.max(0, json.total - dropped) : json.total;
            await route.fulfill({ response, json: { ...json, items, total } });
          });
        }
        try {
          await show({ page, request, seeded, tour });
          await settled(page);
          await page.screenshot({
            animations: "disabled",
            caret: "hide",
            // Settings and Administration run past a phone's screen, which scrolls the page.
            fullPage: /^(settings|dream-settings|administration)-/.test(name),
            path: `${TOUR_DIR}/${info.project.name.replace("tour-", "")}-${scheme}/${name}.png`,
          });
        } finally {
          // A listing a screen's own route is still answering can outlast the test.
          await page.unrouteAll({ behavior: "ignoreErrors" });
          if (mutates) {
            const listed = (await (await request.get("/api/media?limit=100")).json()) as {
              items?: { id: number }[];
            };
            const extra = (listed.items ?? [])
              .map((item) => item.id)
              .filter((id) => id > tour.lastMedia);
            for (const id of extra) await request.delete(`/api/media/${id}`).catch(() => {});
          }
        }
      });
  });
