import { expect, test } from "@playwright/test";

import {
  create,
  fixtures,
  image,
  openLoraChoices,
  openNav,
  openTheme,
  promptMenu,
  stamp,
} from "./fixtures";

test("Nested pickers consume outside presses one layer at a time", async ({ page, isMobile }) => {
  // Keep native popovers on touch projects too, rather than their full-screen phone sheets.
  await page.setViewportSize({ width: 1200, height: 900 });
  await fixtures(page);
  await page.route("**/api/loras/info", (route) =>
    route.fulfill({
      json: {
        loras: {
          "detail.safetensors": { title: "Detail Slider", families: ["test"], type: "slider" },
          "soft-style.safetensors": { title: "Soft Style", families: ["other"], type: "style" },
        },
      },
    }),
  );
  await create(page);
  const composerUrl = page.url();
  await openLoraChoices(page);
  const parent = page.getByRole("dialog", { name: "LoRAs", exact: true });
  const family = parent.getByRole("button", { name: "Filter LoRAs", exact: true });
  const families = page.getByRole("dialog", { name: "Filter LoRAs", exact: true });
  const sort = parent.getByRole("button", { name: "Sort LoRAs", exact: true });
  const videos = page.getByRole("link", { name: "Videos", exact: true });
  const press = (target: typeof videos) => (isMobile ? target.tap() : target.click());
  await press(family);
  await expect(families).toBeVisible();
  // Inside the parent is still outside the child, and cannot activate the parent's control.
  await press(sort);
  await expect(families).toBeHidden();
  await expect(parent).toBeVisible();
  await expect(sort).toHaveAttribute("aria-expanded", "false");
  await press(sort);
  await expect(sort).toHaveAttribute("aria-expanded", "true");
  await press(videos);
  await expect(sort).toHaveAttribute("aria-expanded", "false");
  await expect(parent).toBeVisible();
  await expect(page).toHaveURL(composerUrl);
  await press(family);
  await page.keyboard.press("Escape");
  await expect(families).toBeHidden();
  await expect(parent).toBeVisible();
  await press(family);
  await press(videos);
  await expect(families).toBeHidden();
  await expect(parent).toBeVisible();
  await expect(page).toHaveURL(composerUrl);
  await press(videos);
  await expect(parent).toBeHidden();
  await expect(page).toHaveURL(composerUrl);
  // The expanded composer is the remaining layer; its outside press collapses it first.
  await press(videos);
  await expect(page.getByRole("button", { name: "Choose LoRAs", exact: true })).toBeHidden();
  await expect(page).toHaveURL(new URL("/images", composerUrl).href);
  await press(videos);
  await expect(page).toHaveURL(/\/videos$/);
});

test("A click outside an open popup only closes it", async ({ page }) => {
  await fixtures(page);
  await page.goto("/videos");
  await openTheme(page);
  const theme = page.getByText("Colour Scheme", { exact: true });
  await expect(theme).toBeVisible();
  const home = page.getByRole("link", { name: "Studio.", exact: true });
  await home.click();
  await expect(theme).toHaveCount(0);
  await expect(page).toHaveURL(/\/videos$/);
  await home.click();
  await expect(page).toHaveURL(/\/images$/);
});

test("A phone text menu stays a menu and a tap outside returns to the composer unsent", async ({
  page,
}, testInfo) => {
  test.skip(!testInfo.project.use.isMobile, "Phone pointer handling");
  const state = await fixtures(page);
  await create(page);
  await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("A copper fox");
  const menu = await promptMenu(page, "Prompt");
  const done = page
    .getByRole("group", { name: "Generation Actions", exact: true })
    .getByRole("button", { name: "Done", exact: true });
  await expect(menu).toBeVisible();
  expect((await menu.boundingBox())!.width).toBeLessThan(page.viewportSize()!.width);
  // The first tap outside only closes the menu, leaving the typing bar.
  await done.tap();
  await expect(page.getByRole("menu")).toBeHidden();
  await expect(done).toBeVisible();
  await done.tap();
  expect(state.jobs).toHaveLength(0);
  await page.getByRole("button", { name: "Generate Image", exact: true }).tap();
  await expect.poll(() => state.jobs.length).toBe(1);
});

test("Chat frames the deployment's chat site edge to edge and offers it in its own tab", async ({
  page,
  isMobile,
  browserName,
}) => {
  if (isMobile && browserName === "chromium") {
    const device = await page.context().newCDPSession(page);
    await device.send("Emulation.setSafeAreaInsetsOverride", { insets: { bottom: 34 } });
  }
  // The site scrolls its own list to the top on Studio's `studio:scroll-top`.
  const site = `<h1>Chat</h1><script>
    addEventListener("message", ({ data }) => {
      if (data?.type === "studio:scroll-top") document.querySelector("h1").textContent = "Top";
    });
  </script>`;
  await page.route("https://chat.example.test/**", (route) =>
    route.fulfill({ contentType: "text/html", body: site }),
  );
  await fixtures(page);
  await page.goto("/images");
  const chat = page
    .getByRole("navigation", { name: "Creative Modes" })
    .getByRole("link", { name: "Chat", exact: true });
  await chat.click();
  await expect(page).toHaveURL(/\/chat$/);
  const browser = page.getByRole("dialog", { name: "Chat", exact: true });
  await expect(browser).toBeVisible();
  // The frame follows Studio's colour scheme, here the system's.
  const frame = page.getByTitle("Chat", { exact: true });
  await expect(frame).toHaveAttribute("src", "https://chat.example.test/?theme=system");
  await expect(page.frameLocator('iframe[title="Chat"]').getByRole("heading")).toHaveText("Chat");
  // The header opens the same page at the top level where sign-in is available.
  const open = browser.getByRole("link", { name: "Open Chat", exact: true });
  await expect(open).toHaveAttribute("href", "https://chat.example.test/");
  await expect(open).toHaveAttribute("target", "_blank");
  // The frame fills the page below the header, edge to edge.
  const box = (await frame.boundingBox())!;
  const bar = browser.locator(".mantine-Modal-header");
  const header = (await bar.boundingBox())!;
  const viewport = page.viewportSize()!;
  expect(box.x).toBe(0);
  expect(box.width).toBe(viewport.width);
  expect(box.y).toBeCloseTo(header.y + header.height, 0);
  expect(box.y + box.height).toBeCloseTo(viewport.height, 0);
  // The empty space in the header takes the framed chat to its top.
  const position = { x: viewport.width / 2, y: 2 };
  if (isMobile) await bar.tap({ position });
  else await bar.click({ position });
  await expect(page.frameLocator('iframe[title="Chat"]').getByRole("heading")).toHaveText("Top");
  await browser.getByRole("button", { name: "Close", exact: true }).click();
  await expect(page).toHaveURL(/\/images$/);
});

test("Chat applies the configured model only to new chats it frames @shared", async ({ page }) => {
  await fixtures(page);
  await page.route("**/api/accounts/status", (route) =>
    route.fulfill({
      json: { mode: "single-user", chatUrl: "https://chat.example.test/?spec=studio" },
    }),
  );
  await page.route("https://chat.example.test/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "<h1>Chat</h1>" }),
  );
  const frame = page.getByTitle("Chat", { exact: true });

  await page.goto("/chat");
  await expect(frame).toHaveAttribute(
    "src",
    "https://chat.example.test/c/new?spec=studio&theme=system",
  );
  const browser = page.getByRole("dialog", { name: "Chat", exact: true });
  await expect(browser.getByRole("link", { name: "Open Chat", exact: true })).toHaveAttribute(
    "href",
    "https://chat.example.test/",
  );

  await page.goto("/chat/c/new?prompt=Make+a+sketch");
  await expect(frame).toHaveAttribute(
    "src",
    "https://chat.example.test/c/new?prompt=Make+a+sketch&spec=studio&theme=system",
  );
  await page.goto("/chat/c/new?endpoint=Local&model=other");
  await expect(frame).toHaveAttribute(
    "src",
    "https://chat.example.test/c/new?endpoint=Local&model=other&theme=system",
  );
  await page.goto("/chat/c/conversation");
  await expect(frame).toHaveAttribute(
    "src",
    "https://chat.example.test/c/conversation?theme=system",
  );
});

test("Returning to Chat keeps the open conversation and draft @shared", async ({ page }) => {
  await fixtures(page);
  const conversation = "/c/00000000-0000-0000-0000-000000000001";
  await page.context().route("https://chat.example.test/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<h1 hidden>Open Conversation</h1><textarea hidden aria-label="Message"></textarea>
        <button>Open Conversation</button>
        <script>
          let studio;
          function show() {
            const opened = location.pathname === ${JSON.stringify(conversation)};
            document.querySelector("button").hidden = opened;
            document.querySelector("h1").hidden = !opened;
            document.querySelector("textarea").hidden = !opened;
            if (studio) parent.postMessage({ type: "studio:chat:page", path: location.pathname }, studio);
          }
          addEventListener("message", ({ source, origin, data }) => {
            if (source !== parent || data?.type !== "studio:chat:identify") return;
            studio = origin;
            show();
          });
          navigation.addEventListener("currententrychange", show);
          document.querySelector("button").onclick = () =>
            history.pushState(null, "", ${JSON.stringify(conversation)});
          show();
        </script>`,
    }),
  );
  await page.goto("/videos");
  await openTheme(page);
  await page.getByText("Dark", { exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-mantine-color-scheme", "dark");
  await page.keyboard.press("Escape");
  const modes = page.getByRole("navigation", { name: "Creative Modes" });
  const chat = modes.getByRole("link", { name: "Chat", exact: true });
  await chat.click();
  await expect(page.getByTitle("Chat", { exact: true })).toHaveAttribute(
    "src",
    "https://chat.example.test/?theme=dark",
  );
  const frame = page.frameLocator('iframe[title="Chat"]');
  await frame.getByRole("button", { name: "Open Conversation" }).click();
  const draft = frame.getByRole("textbox", { name: "Message" });
  await draft.fill("An unsent draft");

  const browser = page.getByRole("dialog", { name: "Chat", exact: true });
  const open = browser.getByRole("link", { name: "Open Chat" });
  await expect(open).toHaveAttribute("href", "https://chat.example.test" + conversation);
  const [tab] = await Promise.all([page.waitForEvent("popup"), open.click()]);
  await tab.waitForURL("https://chat.example.test" + conversation);
  await tab.close();
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(draft).toHaveValue("An unsent draft");

  await page
    .getByRole("dialog", { name: "Chat", exact: true })
    .getByRole("button", { name: "Close", exact: true })
    .click();
  await expect(page).toHaveURL(/\/videos$/);
  await expect(page.getByTitle("Chat", { exact: true })).toBeHidden();
  await openTheme(page);
  await page.getByText("Light", { exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-mantine-color-scheme", "light");
  await page.keyboard.press("Escape");
  await chat.click();
  await expect(frame.getByRole("heading", { name: "Open Conversation" })).toBeVisible();
  await expect(draft).toHaveValue("An unsent draft");

  await browser.getByRole("button", { name: "Reload Chat" }).click();
  await expect(draft).toHaveValue("");
});

test("Civitai restores the listing on Back and scrolls to the top from its inset @shared", async ({
  page,
}) => {
  await fixtures(page);
  await page.route("**/api/civitai/models**", (route) =>
    route.fulfill({
      json: {
        items: Array.from({ length: 40 }, (_, id) => ({
          id: id + 1,
          name: `Civitai Model ${id + 1}`,
          type: "Checkpoint",
          baseModel: "SDXL 1.0",
          downloads: 1,
        })),
        nextCursor: null,
      },
    }),
  );
  await page.route("**/api/civitai/models/40**", (route) =>
    route.fulfill({
      json: {
        model: {
          id: 40,
          name: "Civitai Model 40",
          type: "Checkpoint",
          downloads: 1,
          likes: 0,
          tags: [],
          versions: [],
        },
      },
    }),
  );
  await page.goto("/images?civitai=%2Fmodels");
  const browser = page.getByRole("dialog", { name: "Civitai" });
  await expect(browser.getByRole("button", { name: "Civitai Model 1", exact: true })).toBeVisible();
  await page.addStyleTag({
    content: ".mantine-Modal-content[data-full-screen] { padding-top: 24px !important; }",
  });
  const results = browser.locator("[data-scroll-owner]").first();
  await results.evaluate((element) => element.scrollTo(0, element.scrollHeight));
  await expect.poll(() => results.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);

  const lastModel = browser.getByRole("button", { name: "Civitai Model 40", exact: true });
  await lastModel.click();
  const details = browser.getByRole("heading", { name: "Civitai Model 40", exact: true });
  await expect(details).toBeVisible();
  await browser.getByRole("button", { name: "Back", exact: true }).click();
  await expect(lastModel).toBeInViewport();
  await browser.getByRole("button", { name: "Forward", exact: true }).click();
  await expect(details).toBeVisible();
  await browser.getByRole("button", { name: "Back", exact: true }).click();
  await expect(lastModel).toBeInViewport();

  const box = (await browser.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + 6);
  await expect.poll(() => results.evaluate((element) => element.scrollTop)).toBe(0);
});

test("Popups anchored to the composer stay put while the gallery scrolls", async ({ page }) => {
  await fixtures(page);
  await page.route("**/api/gallery?**", (route) =>
    route.fulfill({
      json: {
        items: Array.from({ length: 60 }, (_, index) => ({
          id: `scroll-${index}`,
          type: "image",
          status: "done",
          prompt: `Scroll Result ${index}`,
          url: image,
          thumbnailUrl: image,
          width: 1024,
          height: 1024,
          createdAt: stamp,
        })),
        nextCursor: "",
        hasMore: false,
      },
    }),
  );
  await page.route("**/api/prompts**", (route) =>
    route.fulfill({
      json: { prompts: [{ text: "Earlier landscape", at: stamp, uses: 1 }], enabled: true },
    }),
  );
  await create(page);
  await page.getByRole("button", { name: "Recent", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "Recent", exact: true });
  await expect(panel.getByText("Earlier landscape")).toBeVisible();
  // Once its scale-in has finished; measured in one task, before any scroll handler could move it back.
  const moved = await panel.evaluate(async (element) => {
    await Promise.all(
      element.getAnimations({ subtree: true }).map((animation) => animation.finished),
    );
    const before = element.getBoundingClientRect().top;
    window.scrollBy(0, 400);
    return element.getBoundingClientRect().top - before;
  });
  // A popup that followed the page would move by the whole scroll.
  expect(Math.abs(moved)).toBeLessThan(1);
});

test("A phone held sideways keeps the phone layout and an iPad in landscape doesn't", async ({
  page,
}, testInfo) => {
  test.skip(!testInfo.project.use.isMobile, "Only touch screens hold a phone sideways.");
  await fixtures(page);
  await page.setViewportSize({ width: 844, height: 390 });
  await page.goto("/images");
  const more = page.getByRole("button", { name: "Actions", exact: true });
  await expect(more).toBeVisible();
  await expect(page.locator(":root")).toHaveAttribute("data-phone", "sideways");
  await page.setViewportSize({ width: 1180, height: 820 });
  await expect(page.locator(":root")).not.toHaveAttribute("data-phone");
  await expect(more).toBeVisible();
});

test("Work that finishes while Studio is hidden counts in the title and app badge until it returns", async ({
  page,
}) => {
  const state = await fixtures(page);
  await page.addInitScript(() => {
    const badges: (number | "clear")[] = [];
    Object.assign(window, { badges });
    Object.assign(navigator, {
      setAppBadge: async (count: number) => void badges.push(count),
      clearAppBadge: async () => void badges.push("clear"),
    });
    let hidden = false;
    Object.defineProperty(document, "hidden", { get: () => hidden, configurable: true });
    Object.assign(window, {
      setHidden: (value: boolean) => {
        hidden = value;
        document.dispatchEvent(new Event("visibilitychange"));
      },
    });
  });
  const job = (id: string, extra = {}) => ({
    id,
    sessionId: "chat-a",
    status: "running",
    operation: "image",
    input: { kind: "image", prompt: id },
    items: [],
    outputs: [],
    createdAt: stamp,
    updatedAt: stamp,
    ...extra,
  });
  state.jobs.push(job("mine"), job("dreamed", { dream: true }));
  await page.goto("/images");
  await expect(page.getByRole("button", { name: "Open Status" })).toHaveAttribute(
    "aria-description",
    /Generating/,
  );
  await expect(page).toHaveTitle("Studio");
  await page.evaluate(() => (window as any).setHidden(true));
  for (const entry of state.jobs) entry.status = "completed";
  await expect(page).toHaveTitle("(1) Studio");
  expect(await page.evaluate(() => (window as any).badges)).toEqual([1]);
  await page.evaluate(() => (window as any).setHidden(false));
  await expect(page).toHaveTitle("Studio");
  expect(await page.evaluate(() => (window as any).badges)).toEqual([1, "clear"]);
});

test("The mode switcher settles on each mode without a render loop", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await fixtures(page);
  await page.goto("/images");
  const modes = page.getByRole("navigation", { name: "Creative Modes" });
  for (const mode of ["Videos", "Images"]) {
    await modes.getByRole("link", { name: mode, exact: true }).click();
    await expect(modes.getByRole("link", { name: mode, exact: true })).toHaveAttribute(
      "aria-current",
      "page",
    );
  }
  await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test("The creative modes leave Status and Actions usable at each layout", async ({ page }) => {
  await fixtures(page);
  await page.goto("/images");
  const modes = page.getByRole("navigation", { name: "Creative Modes" });
  const more = page.getByRole("button", { name: "Actions", exact: true });
  for (const width of [375, 844, 1440]) {
    await page.setViewportSize({ width, height: width === 844 ? 390 : 900 });
    await expect(modes).toBeVisible();
    // Phones keep the modes in the row beside the status; wider layouts centre them.
    await expect
      .poll(() =>
        modes.evaluate((element) => {
          if (document.documentElement.dataset.phone !== undefined) return 0;
          const bounds = element.getBoundingClientRect();
          return Math.abs(bounds.left + bounds.width / 2 - window.innerWidth / 2);
        }),
      )
      .toBeLessThan(1);
    await page.getByRole("button", { name: "Open Status", exact: true }).click({ trial: true });
    await openTheme(page);
    await expect(page.getByRole("radiogroup", { name: "Animations", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await openNav(page, "Library");
    await expect(page.getByRole("dialog", { name: /^Library/ })).toBeVisible();
    await page.getByRole("button", { name: "Close Library", exact: true }).click();
    await expect(page).toHaveURL(/\/images$/);
    await more.click();
    const install = page.getByRole("menuitem", { name: "Install Studio", exact: true });
    if (width === 375) {
      await install.click();
      const hint = page.getByRole("dialog", { name: "Install Studio", exact: true });
      await expect(hint).toContainText("Add to Home Screen");
      await hint.getByRole("button", { name: "Done", exact: true }).click();
    } else {
      await expect(more).toHaveAttribute("aria-expanded", "true");
      await page.keyboard.press("Escape");
    }
  }
});
