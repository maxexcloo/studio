import { expect, generate, isPhone, losesCode, open, test, unique } from "./fixtures";
import { closeViewer, searchFor, tab, tile, viewerReady } from "./helpers";
import { chatWithReply, createChat, messageBox, openChat, say } from "./helpers-chat";

test("Returning to the chat list and reopening the chat keeps its draft", async ({
  page,
  request,
}) => {
  test.skip(!isPhone(page), "Desktop shows the list beside the chat");
  const { id, title } = await createChat(request, "Swiped Back");
  await openChat(page, { id, title });
  await say(page, "fixture:reply Ready.");
  const draft = unique("A draft kept across views");
  await messageBox(page).fill(draft);
  await page.getByRole("button", { name: "Chats", exact: true }).click();
  await expect(page).toHaveURL(/\/chat$/);
  await expect(page.getByRole("textbox", { name: "Search Chats", exact: true })).toBeVisible();
  await page
    .getByRole("navigation", { name: "Chats", exact: true })
    .getByRole("link", { name: new RegExp(`^${title}`) })
    .click();
  await expect(page).toHaveURL(new RegExp(`/chat/${id}$`));
  await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
  await expect(messageBox(page)).toHaveValue(draft);
});

test.describe("in the installed iOS app", () => {
  test.use({
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
  });
  test.beforeEach(({ page }) =>
    page.addInitScript(() => Object.defineProperty(navigator, "standalone", { value: true })),
  );

  test("tabs and the viewer add no history for the edge swipe to go back into", async ({
    page,
    request,
  }) => {
    test.skip(!isPhone(page), "Desktop keeps history for browser Back");
    const [id] = (await generate(request, { prompt: unique("A single-entry harbour") })).results;
    await open(page, "/images");
    await expect(tile(page, id!)).toBeVisible();
    // WebKit may still be settling the first load, which a read can race.
    let entries = 0;
    await expect(async () => void (entries = await page.evaluate(() => history.length))).toPass();
    await tab(page, "Videos").click();
    await expect(page).toHaveURL(/\/videos$/);
    await tab(page, "Images").click();
    await tile(page, id!).click();
    await viewerReady(page);
    await closeViewer(page);
    expect(await page.evaluate(() => history.length)).toBe(entries);
  });
});

test("Code a newer release removed reloads once, then offers the update @shared", async ({
  page,
}) => {
  await page.route(/\/assets\/settings-[^/]*\.js$/, (route) => route.abort());
  // Counted as requests, since the first load can reload before its load event.
  const loads: string[] = [];
  page.on("request", (r) => r.isNavigationRequest() && loads.push(r.url()));
  await open(page, "/settings");
  await expect(page.getByText("A new version of Studio is ready.").first()).toBeVisible();
  await expect(page.getByText(/module|properties of undefined/i)).toHaveCount(0);
  expect(loads.length).toBe(2);
});

test("Code lost with the connection keeps Studio open, and comes back with it @shared", async ({
  context,
  page,
}) => {
  const loading = await losesCode(page, "settings");
  const loads: string[] = [];
  page.on("request", (r) => r.isNavigationRequest() && loads.push(r.url()));
  // Held code may hold the load event too.
  await page.goto("/settings", { waitUntil: "commit" });
  await loading.asked;
  await context.setOffline(true);
  loading.lose();
  const lost = page.getByText("Couldn't load this part of Studio.", { exact: true });
  await expect(lost).toBeVisible();
  await page.getByRole("button", { name: "Try Again", exact: true }).click();
  await expect(lost).toBeVisible();
  expect(loads.length).toBe(1);
  await context.setOffline(false);
  await expect(page.getByRole("dialog", { name: "Settings", exact: true })).toBeVisible();
  expect(loads.length).toBe(2);
});

test("Tiles and chat rows are links to their pages, so they open in a new tab @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A linked cove");
  const [made] = (await generate(request, { prompt })).results;
  await open(page, "/images");
  await searchFor(page, prompt, 1);
  await expect(tile(page, made!)).toHaveAttribute("href", `/images/${made}`);
  const chat = await chatWithReply(request, "Linked", "Listed.");
  await open(page, "/chat");
  await page.getByRole("textbox", { name: "Search Chats", exact: true }).fill(chat.title);
  await expect(
    page
      .getByRole("navigation", { name: "Chats", exact: true })
      .getByRole("link", { name: new RegExp(`^${chat.title} `) }),
  ).toHaveAttribute("href", `/chat/${chat.id}`);
});
