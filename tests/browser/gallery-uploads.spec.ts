import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { expect, test } from "@playwright/test";

import {
  fixtures,
  image,
  openTemplateGroup,
  selectionMenuItem,
  showOnly,
  signIn,
  stamp,
  viewerChangeMenu,
} from "./fixtures";

const png = (name: string) => ({ name, mimeType: "image/png", buffer: Buffer.from(name) });

test("An installed app share failure opens Composer and reports the failed file", async ({
  page,
}) => {
  await fixtures(page);
  await page.goto("/images?compose=1&shareFailed=1");
  await expect(page.getByRole("combobox", { name: "Model", exact: true })).toBeVisible();
  await expect(
    page.getByRole("alert").filter({ hasText: "Studio couldn't add the shared file." }),
  ).toBeVisible();
});

test("Import uploads many files or a folder, lists each failure and shows the new uploads", async ({
  page,
}) => {
  const state = await fixtures(page);
  const sent: string[] = [];
  await page.route("**/api/reference-assets/upload", (route) => {
    const body = route.request().postDataBuffer()?.toString("latin1") || "";
    sent.push(body.match(/filename="([^"]+)"/)?.[1] || "");
    return body.includes("broken.png")
      ? route.fulfill({ status: 400, json: { error: "That image can't be read." } })
      : route.fallback();
  });
  await page.goto("/images");

  await page.getByRole("button", { name: "Import", exact: true }).click();
  await expect(page.getByRole("menuitem")).toHaveText([
    "Browse Civitai…",
    "From Clipboard",
    "From URL…",
    "Upload Files…",
    "Upload Folder…",
  ]);
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("menuitem", { name: "Upload Files…", exact: true }).click();
  await (await chooser).setFiles([png("one.png"), png("broken.png"), png("two.png")]);
  await expect(
    page.getByText(
      "Uploaded 2 files to Uploads. 1 file failed. broken.png: That image can't be read.",
      { exact: true },
    ),
  ).toBeVisible();
  expect(sent).toEqual(["one.png", "broken.png", "two.png"]);
  // A failure is a timed banner, dismissed sooner here.
  await page.getByRole("button", { name: "Dismiss Notification", exact: true }).click();
  // The gallery turns to Uploads to show them.
  await expect(page.getByRole("button", { name: "Gallery View", exact: true })).toHaveText(
    "Uploads",
  );
  await expect(page.locator("[data-media-id]")).toHaveCount(2);
  // The view menu counts what each view holds.
  await page.getByRole("button", { name: "Gallery View", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "Uploads", exact: true })).toContainText("2");
  await page.keyboard.press("Escape");

  // A folder uploads what it holds that Studio takes, and says what it skipped.
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "studio-upload-folder-"));
  fs.writeFileSync(path.join(folder, "three.png"), "three");
  fs.writeFileSync(path.join(folder, "notes.txt"), "notes");
  const folderChooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await page.getByRole("menuitem", { name: "Upload Folder…", exact: true }).click();
  await (await folderChooser).setFiles(folder);
  await expect(
    page.getByText("Uploaded 1 file to Uploads. 1 other file skipped.", { exact: true }),
  ).toBeVisible();
  expect(sent.at(-1)).toMatch(/three\.png$/);
  expect(state.gallery.filter((item) => item.uploaded)).toHaveLength(3);
  fs.rmSync(folder, { recursive: true, force: true });
});

test("Recreate › Run Suggested Prompts on several uploads uses saved prompts and captions for versions and counts the rest", async ({
  page,
}) => {
  const state = await fixtures(page);
  const upload = (id: string, suggestedPrompt?: string) => ({
    id,
    title: `Upload ${id}`,
    uploaded: true,
    type: "image",
    status: "done",
    prompt: "",
    url: image,
    thumbnailUrl: image,
    width: 1024,
    height: 1024,
    createdAt: stamp,
    ...(suggestedPrompt ? { suggestedPrompt } : {}),
  });
  state.gallery.push(
    upload("a", "A red barn at noon"),
    { ...upload("b", " "), caption: { text: "A lighthouse at dusk" } },
    upload("c"),
  );
  const recreated: string[] = [];
  await page.route("**/api/gallery/recreate", (route) => {
    const { galleryItemId: id, savedPromptOnly } = route.request().postDataJSON();
    expect(savedPromptOnly).toBe(true);
    recreated.push(id);
    return route.fulfill({
      json: {
        ok: true,
        sessionId: `session-${id}`,
        jobId: `job-${id}`,
        prompt: id === "a" ? "A red barn at noon" : "A lighthouse at dusk",
      },
    });
  });
  const queued: { path: string; body: Record<string, unknown> }[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (/^\/api\/sessions\/[^/]+\/generations$/.test(url.pathname))
      queued.push({ path: url.pathname, body: request.postDataJSON() });
  });
  await page.goto("/images");
  await showOnly(page, "Uploads");
  await page.getByRole("button", { name: "Select Items", exact: true }).click();
  for (const id of ["a", "b", "c"])
    await page.getByRole("button", { name: `Select image: Upload ${id}`, exact: true }).click();
  await (await selectionMenuItem(page, "Recreate", "Run Suggested Prompts")).click();
  await expect(
    page.getByText("Queued 2 recreations. 1 upload has no saved prompt or caption yet.", {
      exact: true,
    }),
  ).toBeVisible();
  expect(recreated).toEqual(["a", "b"]);
  expect(
    queued.map(({ path, body }) => [path, body.prompt, body.parentJobId, body.parentItemId]),
  ).toEqual([
    ["/api/sessions/session-a/generations", "A red barn at noon", "job-a", "a"],
    ["/api/sessions/session-b/generations", "A lighthouse at dusk", "job-b", "b"],
  ]);
});

test("A Recreate template on an upload queues a new version of the upload", async ({ page }) => {
  const state = await fixtures(page);
  state.gallery.push({
    id: "imported-barn",
    title: "Imported Barn",
    uploaded: true,
    type: "image",
    status: "done",
    prompt: "",
    url: image,
    thumbnailUrl: image,
    width: 1024,
    height: 1024,
    createdAt: stamp,
  });
  await page.route("**/api/assistant", (route) =>
    route.fulfill({
      json: {
        available: true,
        presets: [],
        themes: [],
        changes: [
          {
            id: "night",
            label: "After Dark",
            actions: ["recreate"],
          },
        ],
      },
    }),
  );
  await page.route("**/api/suggestions", (route) => {
    const body = route.request().postDataJSON();
    if (body.surface !== "change") return route.fallback();
    expect(body).toMatchObject({
      itemId: "imported-barn",
      actions: ["recreate"],
      templateId: "night",
    });
    expect(body).not.toHaveProperty("request");
    return route.fulfill({
      json: {
        suggestions: [
          {
            action: "recreate",
            label: "After Dark",
            request: "Show the same scene at night.",
            prompt: "A barn at night",
          },
        ],
      },
    });
  });
  await page.route("**/api/gallery/recreate", (route) =>
    route.fulfill({ json: { sessionId: "import-session", jobId: "import-source" } }),
  );

  await page.goto("/images");
  await showOnly(page, "Uploads");
  await page.getByRole("button", { name: "Open image: Imported Barn", exact: true }).click();
  await viewerChangeMenu(page, "Recreate");
  await openTemplateGroup(page, "General");
  await page.getByRole("menuitem", { name: "After Dark", exact: true }).click();
  await expect.poll(() => state.jobs.length).toBe(1);
  expect(state.jobs[0]).toMatchObject({
    sessionId: "import-session",
    input: { prompt: "A barn at night" },
    parentJobId: "import-source",
    parentItemId: "imported-barn",
  });
});

test("An ordinary account imports a Reddit post From URL with retry and partial failure feedback", async ({
  page,
}) => {
  const state = await fixtures(page);
  await signIn(page, { id: "member", role: "user" });
  const requests: unknown[] = [];
  await page.route("**/api/gallery/import/link", (route) => {
    requests.push(route.request().postDataJSON());
    if (requests.length === 1)
      return route.fulfill({
        status: 400,
        json: { error: "Reddit is unavailable. Try again." },
      });
    state.gallery.push({
      id: "reddit-bird",
      title: "Birds",
      uploaded: true,
      type: "image",
      status: "done",
      prompt: "",
      url: image,
      thumbnailUrl: image,
      width: 1024,
      height: 1024,
      createdAt: stamp,
    });
    return route.fulfill({
      status: 201,
      json: { imported: 1, failed: [{ image: 2, error: "The image is unavailable." }] },
    });
  });
  await page.goto("/images");
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await page.getByRole("menuitem", { name: "From URL…", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Import From URL", exact: true });
  const link = dialog.getByRole("textbox", { name: "Link", exact: true });
  const url = "https://www.reddit.com/r/birds/comments/abc/birds/";
  await link.fill(url);
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(requests).toEqual([]);
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await page.getByRole("menuitem", { name: "From URL…", exact: true }).click();
  await expect(link).toHaveValue(url);
  await dialog.getByRole("button", { name: "Import", exact: true }).click();
  await expect(
    dialog.getByText("Reddit is unavailable. Try again.", { exact: true }),
  ).toBeVisible();
  await expect(link).toHaveValue(url);
  await dialog.getByRole("button", { name: "Import", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("button", { name: "Gallery View", exact: true })).toHaveText(
    "Uploads",
  );
  await expect(page.locator('[data-media-id="reddit-bird"]')).toBeVisible();
  await expect(
    page.getByText("1 image added to Uploads. Image 2: The image is unavailable.", { exact: true }),
  ).toBeVisible();
  expect(requests).toEqual([{ url }, { url }]);
});

test("Redlib Back restores the previous page without browser history in the installed app", async ({
  baseURL,
  page,
}) => {
  await fixtures(page);
  await page.addInitScript(() => Object.defineProperty(navigator, "standalone", { value: true }));
  const origin = "https://redlib.example.test";
  const studio = new URL(baseURL!).origin;
  await page.route("**/api/accounts/status", (route) =>
    route.fulfill({ json: { mode: "single-user", redlibEmbedUrl: origin, redlibUrl: origin } }),
  );
  await page.context().route(`${origin}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    return route.fulfill({
      contentType: "text/html",
      body:
        path === "/r/alpine/hot"
          ? "<h1>Alpine</h1>"
          : `<h1>Front Page</h1><a href="/r/alpine/hot">Alpine</a><script>
            if (window.name === "studio-redlib-single-entry") {
              const link = document.querySelector("a");
              link.onclick = click => {
                click.preventDefault();
                parent.postMessage({
                  type: "studio:redlib:navigate",
                  path: link.pathname,
                  from: location.pathname,
                  scroll: 0
                }, ${JSON.stringify(studio)});
              };
            }
          </script>`,
    });
  });
  await page.goto("/images?redlib=%2F");
  const frame = page.frameLocator('iframe[title="Redlib"]');
  const back = page.getByRole("dialog", { name: "Browse Reddit" }).getByRole("button", {
    name: "Back",
    exact: true,
  });
  const depth = await page.evaluate(() => history.length);
  const alpine = frame.getByRole("link", { name: "Alpine" });
  expect(await alpine.evaluate(() => window.name)).toBe("studio-redlib-single-entry");
  await alpine.click();
  await expect(frame.getByRole("heading", { name: "Alpine" })).toBeVisible();
  await expect(back).toBeVisible();
  expect(await page.evaluate(() => history.length)).toBe(depth);
  await back.click();
  await expect(frame.getByRole("heading", { name: "Front Page" })).toBeVisible();
  await expect(back).toHaveCount(0);
  expect(await page.evaluate(() => history.length)).toBe(depth);
});

test("Redlib imports the post selected in its private frame after an explicit action", async ({
  baseURL,
  isMobile,
  page,
}) => {
  const { preferences } = await fixtures(page);
  const feedPath = "/r/alpine";
  preferences.preferences.redlibFeeds = [
    { id: "alpine", name: "Alpine", path: feedPath },
    { id: "weekend", name: "Weekend", path: feedPath },
  ];
  const origin = "https://redlib.example.test";
  const native = "https://reddit.example.test";
  const newFeedPath = "/r/alpine+landscape";
  const postPath = "/comments/alpine123?sort=new";
  const wrappedPost = "/images?" + new URLSearchParams({ redlib: postPath });
  const studioOrigin = new URL(baseURL!).origin;
  const imported: string[] = [];
  const inspections: boolean[] = [];
  await page.route("**/api/accounts/status", (route) =>
    route.fulfill({
      json: {
        mode: "single-user",
        redlibEmbedUrl: origin,
        redlibUrl: native,
      },
    }),
  );
  const frames: string[] = [];
  await page.context().route(`${origin}/**`, (route) => {
    const url = new URL(route.request().url());
    frames.push(url.pathname + url.search);
    const post = url.pathname === "/comments/alpine123";
    return route.fulfill({
      contentType: "text/html",
      headers: { "Content-Security-Policy": `frame-ancestors ${studioOrigin}` },
      body: `<a href="${postPath}">Alpine Post</a> <a href="/u/Alpine-Fan">u/Alpine-Fan</a>
        <a href="${postPath}" target="_blank" rel="noopener">Open Post in New Tab</a><script>
        if (self === top) location.replace(${JSON.stringify(studioOrigin + wrappedPost)});
        addEventListener("message", event => {
          if (event.source !== parent || event.origin !== ${JSON.stringify(studioOrigin)}
            || event.data?.type !== "studio:redlib:identify") return;
          parent.postMessage({ type: "studio:redlib:post", postId: ${post ? '"alpine123"' : "null"}, path: location.pathname + location.search }, event.origin);
        });
      </script>`,
    });
  });
  await page.route("**/api/gallery/import/reddit/status", (route) => {
    const { subreddit } = route.request().postDataJSON();
    return route.fulfill({ json: { status: subreddit === "landscape" ? "banned" : "available" } });
  });
  await page.route("**/api/gallery/import/reddit/inspect", (route) => {
    const { url, checkMetadata } = route.request().postDataJSON();
    expect(url).toBe("https://www.reddit.com/comments/alpine123");
    inspections.push(checkMetadata);
    return route.fulfill({
      json: {
        author: "Alpine-Fan",
        images: 3,
        videos: 0,
        metadata: checkMetadata ? "present" : "unavailable",
        checked: checkMetadata ? 3 : 0,
      },
    });
  });
  await page.route("**/api/gallery/import/link", (route) => {
    imported.push(route.request().postDataJSON().url);
    return route.fulfill({ json: { imported: 3, setId: "reddit:alpine123", failed: [] } });
  });

  await page.goto("/images");
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await page.getByRole("menuitem", { name: "Browse Reddit…", exact: true }).click();
  const browser = page.getByRole("dialog", { name: "Browse Reddit" });
  const importPost = browser.getByRole("button", { name: "Import", exact: true });
  const actions = browser.getByRole("button", { name: "Actions", exact: true });
  const lists = browser.getByRole("button", { name: "Lists", exact: true });
  /** Opens a list in Lists, or with `entry` opens that entry. */
  const openList = async (list: string, entry?: string) => {
    await lists.click();
    await page.getByRole("button", { name: list, exact: true }).click();
    if (entry) await page.getByRole("button", { name: entry, exact: true }).click();
  };
  // One bar at the top: the frame fills the rest, with no footer and no way out to a new tab.
  await expect
    .poll(() =>
      browser
        .locator('iframe[title="Redlib"]')
        .evaluate((frame) => frame.getBoundingClientRect().bottom / window.innerHeight),
    )
    .toBeGreaterThan(0.95);
  await expect(browser.getByRole("link", { name: "Open Redlib in New Tab" })).toHaveCount(0);
  await page.evaluate(() =>
    window.postMessage({ type: "studio:redlib:post", postId: "elsewhere" }, window.location.origin),
  );
  // Import shows only on a post.
  await expect(importPost).toBeHidden();
  for (const name of ["Alpine", "Weekend"]) {
    // Single subreddits list together; opening one opens it in its default view.
    await openList("Subreddits", name);
    await expect(browser.locator('iframe[title="Redlib"]')).toHaveAttribute(
      "src",
      origin + feedPath + "/hot",
    );
    // A subreddit's page offers its bookmark, here already one of the feeds.
    await expect(browser.getByRole("button", { name: "Bookmark r/alpine" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  }
  // Choosing a sort over time opens it in the remembered period, which feeds then open in.
  await browser.getByRole("button", { name: "View", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "Top" }).click();
  await expect(browser.locator('iframe[title="Redlib"]')).toHaveAttribute(
    "src",
    origin + feedPath + "/top?t=week",
  );
  await browser.getByRole("button", { name: "Refresh" }).click();
  await expect
    .poll(() => frames.filter((path) => path === feedPath + "/top?t=week").length)
    .toBe(2);
  // Studio's search replaces Redlib's own.
  if (isMobile) await browser.getByRole("button", { name: "Search Reddit" }).click();
  await browser.getByRole("textbox", { name: "Search Reddit" }).fill("alpine lakes");
  await browser.getByRole("textbox", { name: "Search Reddit" }).press("Enter");
  await expect(browser.locator('iframe[title="Redlib"]')).toHaveAttribute(
    "src",
    origin + "/search?q=alpine+lakes&sort=relevance&t=all",
  );
  await lists.click();
  await page.getByRole("button", { name: "New Feed", exact: true }).click();
  const addFeed = page.getByRole("dialog", { name: "New Redlib Feed" });
  await addFeed.getByRole("textbox", { name: "Name" }).fill("Local Photos");
  await addFeed.getByRole("textbox", { name: "Subreddits" }).fill(`Landscape ${native}/r/alpine`);
  await addFeed.getByRole("button", { name: "Create" }).click();
  await expect(addFeed).toBeHidden();
  await expect(browser.getByText("Local Photos", { exact: true })).toBeVisible();
  await expect(browser.locator('iframe[title="Redlib"]')).toHaveAttribute(
    "src",
    origin + newFeedPath + "/top?t=week",
  );
  // A feed of several subreddits is a list of them, edited from its heading.
  await openList("Local Photos");
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const editFeed = page.getByRole("dialog", { name: "Edit Redlib Feed" });
  await editFeed.getByRole("textbox", { name: "Add Subreddits" }).fill("r/Glaciers");
  await editFeed.getByRole("button", { name: "Add", exact: true }).click();
  await editFeed.getByRole("button", { name: "Check Availability" }).click();
  await expect(editFeed.getByText("Checked 3 of 3 · 1 banned")).toBeVisible();
  const banned = editFeed.getByRole("row", { name: "r/landscape" });
  await expect(banned.getByText("Banned", { exact: true })).toBeVisible();
  await banned.getByRole("checkbox", { name: "Select r/landscape" }).check();
  await editFeed.getByRole("button", { name: "Move To", exact: true }).click();
  await page.getByRole("menuitem", { name: "Weekend", exact: true }).click();
  await editFeed.getByRole("button", { name: "Save", exact: true }).click();
  await expect(editFeed).toBeHidden();
  expect(preferences.preferences.redlibFeeds).toEqual([
    { id: "alpine", name: "Alpine", path: feedPath },
    { id: "weekend", name: "Weekend", path: "/r/alpine+landscape" },
    expect.objectContaining({ name: "Local Photos", path: "/r/alpine+glaciers" }),
  ]);
  await expect(browser.locator('iframe[title="Redlib"]')).toHaveAttribute(
    "src",
    origin + "/r/alpine+glaciers/top?t=week",
  );
  await openList("Local Photos");
  await page.getByRole("button", { name: "Remove r/glaciers" }).click();
  await expect
    .poll(() => preferences.preferences.redlibFeeds)
    .toContainEqual(expect.objectContaining({ name: "Local Photos", path: "/r/alpine" }));
  // Left with one subreddit, Local Photos lists with the others; Back to Lists leaves a list.
  await page.getByRole("button", { name: "Weekend", exact: true }).click();
  await page.getByRole("button", { name: "Back to Lists" }).click();
  await page.getByRole("button", { name: "Open Weekend" }).click();
  await expect(browser.locator('iframe[title="Redlib"]')).toHaveAttribute(
    "src",
    origin + "/r/alpine+landscape/top?t=week",
  );
  const subreddits = browser.getByRole("button", { name: "Subreddits", exact: true });
  await subreddits.click();
  await page.getByRole("menuitem", { name: "r/alpine", exact: true }).click();
  await expect(browser.locator('iframe[title="Redlib"]')).toHaveAttribute(
    "src",
    origin + "/r/alpine/top?t=week",
  );
  await subreddits.click();
  await page.getByRole("menuitem", { name: "Weekend", exact: true }).click();
  await expect(browser.locator('iframe[title="Redlib"]')).toHaveAttribute(
    "src",
    origin + "/r/alpine+landscape/top?t=week",
  );
  const frame = page.frameLocator('iframe[title="Redlib"]');
  const bookmarkUser = browser.getByRole("button", { name: "Bookmark u/Alpine-Fan" });
  const userFeed = { name: "u/Alpine-Fan", path: "/user/Alpine-Fan/submitted" };
  await frame.getByRole("link", { name: "u/Alpine-Fan" }).click();
  await expect(bookmarkUser).toHaveAttribute("aria-pressed", "false");
  await bookmarkUser.click();
  await expect(bookmarkUser).toHaveAttribute("aria-pressed", "true");
  await expect(browser.getByText(userFeed.name, { exact: true })).toBeVisible();
  await expect
    .poll(() => preferences.preferences.redlibFeeds)
    .toContainEqual(expect.objectContaining(userFeed));
  await openList("Users", userFeed.name);
  await expect(browser.locator('iframe[title="Redlib"]')).toHaveAttribute(
    "src",
    origin + userFeed.path + "?sort=new",
  );
  // Actions are only a post's.
  await expect(actions).toBeHidden();
  await bookmarkUser.click();
  await expect(bookmarkUser).toHaveAttribute("aria-pressed", "false");
  expect(preferences.preferences.redlibFeeds).toHaveLength(3);
  const opened = page.context().waitForEvent("page");
  await frame.getByRole("link", { name: "Open Post in New Tab" }).click();
  const tab = await opened;
  await expect(tab).toHaveURL(studioOrigin + wrappedPost);
  await tab.close();
  await page.goto(wrappedPost);
  await expect(browser.locator('iframe[title="Redlib"]')).toHaveAttribute("src", origin + postPath);
  await expect(importPost).toBeEnabled();
  if (!isMobile) await expect(browser.getByText("3 Images", { exact: true })).toBeVisible();
  await expect(bookmarkUser).toHaveAttribute("aria-pressed", "false");
  expect(inspections).toEqual([false]);
  await actions.click();
  await page.getByRole("menuitem", { name: "Check AI Metadata" }).click();
  await actions.click();
  await expect(page.getByRole("menuitem", { name: "AI Metadata Found" })).toBeDisabled();
  await page.keyboard.press("Escape");
  expect(inspections).toEqual([false, true]);
  expect(imported).toEqual([]);
  await importPost.click();
  const resultSet = browser.getByRole("link", { name: "Open Set", exact: true });
  await expect(resultSet).toBeVisible();
  expect(imported).toEqual(["https://www.reddit.com/comments/alpine123"]);
  await resultSet.click();
  await expect(browser).toBeHidden();
  await expect.poll(() => page.evaluate(() => history.state?.usr?.set)).toBe("reddit:alpine123");
});

test("Browse Reddit recreates a single image as a composer draft @shared", async ({
  baseURL,
  page,
}) => {
  await fixtures(page);
  const origin = "https://redlib.example.test";
  const postId = "alpine123";
  const postPath = `/comments/${postId}`;
  const prompt = "Blue alpine ridges at sunrise";
  await page.route("**/api/accounts/status", (route) =>
    route.fulfill({ json: { mode: "single-user", redlibUrl: origin, redlibEmbedUrl: origin } }),
  );
  await page.route("**/api/assistant", (route) =>
    route.fulfill({
      json: { available: true, vision: true, presets: [], themes: [], changes: [] },
    }),
  );
  await page.context().route(`${origin}${postPath}`, (route) =>
    route.fulfill({
      contentType: "text/html",
      headers: { "Content-Security-Policy": `frame-ancestors ${new URL(baseURL!).origin}` },
      body: `<script>
        addEventListener("message", event => {
          if (event.source !== parent || event.data?.type !== "studio:redlib:identify") return;
          parent.postMessage({ type: "studio:redlib:post", postId: ${JSON.stringify(postId)}, path: location.pathname }, event.origin);
        });
      </script>`,
    }),
  );
  await page.route("**/api/gallery/import/reddit/inspect", (route) =>
    route.fulfill({ json: { images: 1, videos: 0, recreatable: true, metadata: "unavailable" } }),
  );
  await page.route("**/api/gallery/import/reddit/recreate", (route) => {
    expect(route.request().postDataJSON()).toEqual({ url: `https://www.reddit.com${postPath}` });
    return route.fulfill({ json: { prompt } });
  });

  await page.goto("/images?" + new URLSearchParams({ redlib: postPath }));
  const browser = page.getByRole("dialog", { name: "Browse Reddit" });
  await browser.getByRole("button", { name: "Actions" }).click();
  await page.getByRole("menuitem", { name: "Recreate", exact: true }).click();
  await expect(browser).toBeHidden();
  await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(prompt);
});
