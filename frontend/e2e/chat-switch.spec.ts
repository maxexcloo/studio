// What one chat was still doing stays with it once another shows.
import type { APIRequestContext, Page } from "@playwright/test";

import { chatRuns, expect, open, test, unique } from "./fixtures";
import { pick, shown, viewerReady } from "./helpers";
import { chatWithReply, createChat, headerMore, log, openChat, toTop } from "./helpers-chat";

const row = (page: Page, title: string) =>
  page
    .getByRole("navigation", { name: "Chats", exact: true })
    .getByRole("link", { name: new RegExp(`^${title} `) });

/** Starts a chat of three turns, each a page of its own, whose first reply is `start` and the rest long. */
async function pagedChat(page: Page, request: APIRequestContext, prefix: string, start: string) {
  const chat = await createChat(request, prefix);
  const path = `/api/plugins/chat/conversations/${chat.id}`;
  const filler = "\n\nFiller line.".repeat(30);
  for (const [turn, first] of [start, "Second.", "Third."].entries()) {
    await request.post(`${path}/messages`, {
      data: { content: `fixture:reply ${first}${turn ? filler : ""}` },
    });
    await expect
      .poll(async () => {
        const { conversation, messages } = await (await request.get(path)).json();
        return conversation.status === "running" ? 0 : messages.length;
      })
      .toBe(2 * (turn + 1));
  }
  const asked = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<"read" | "refused">();
  await page.route(new RegExp(`${path}\\?before=`), async (route) => {
    const before = Number(new URL(route.request().url()).searchParams.get("before"));
    const thread = await (await request.get(path)).json();
    if (before) {
      asked.resolve();
      if ((await answer.promise) === "refused")
        return route.fulfill({ status: 400, json: { error: `${prefix} Refused` } });
    }
    const older = (thread.messages as { id: number }[]).filter((m) => !before || m.id < before);
    const messages = older.slice(-2);
    await route.fulfill({
      json: { ...thread, messages, nextBefore: older.length > 2 ? messages[0]!.id : undefined },
    });
  });
  return { ...chat, answer: answer.resolve, asked: asked.promise };
}

test("What is made from a chat's result doesn't join the next chat's viewer @shared", async ({
  page,
  request,
}) => {
  const [title, other] = [unique("Kite Again"), unique("Kite Alone")];
  const id = await chatRuns(request, title, [unique("A grey kite")]);
  await chatRuns(request, other, [unique("A white kite")]);
  await openChat(page, { id, title });
  const tiles = log(page).locator(`a[data-id]${shown}`);
  await tiles.first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Recreate", exact: true }).click();
  await expect(tiles).toHaveCount(2);
  const place = page.getByRole("status", { name: "Current Result", exact: true });
  await tiles.first().click();
  await expect(place).toHaveText("1 / 2");
  await viewerReady(page);
  await page.goBack();
  await row(page, other).click();
  await expect(page.getByRole("heading", { name: other, exact: true })).toBeVisible();
  await expect(tiles).toHaveCount(1);
  await tiles.click();
  await viewerReady(page);
  await expect(place).toHaveCount(0);
  // Its own chat still lists it.
  await page.goBack();
  await row(page, title).click();
  await expect(tiles).toHaveCount(2);
  await tiles.first().click();
  await expect(place).toHaveText("1 / 2");
});

test("What is made from a picture in its own chat doesn't join a chat it was sent in @shared", async ({
  page,
  request,
}) => {
  const [title, other] = [unique("Kite Made"), unique("Kite Sent")];
  const id = await chatRuns(request, title, [unique("A grey kite")]);
  await openChat(page, { id, title });
  const tiles = log(page).locator(`a[data-id]${shown}`);
  const picture = Number(await tiles.first().getAttribute("data-id"));
  const sentIn = await chatRuns(request, other, [unique("A white kite")]);
  await request.post(`/api/plugins/chat/conversations/${sentIn}/messages`, {
    data: { content: "fixture:reply Seen.", images: [picture] },
  });
  await tiles.first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Recreate", exact: true }).click();
  await expect(tiles).toHaveCount(2);
  await row(page, other).click();
  await expect(log(page).getByText("Seen.", { exact: true })).toBeVisible();
  await tiles.first().click();
  await viewerReady(page);
  // Its own picture and the one sent.
  await expect(page.getByRole("status", { name: "Current Result", exact: true })).toHaveText(
    /\/ 2$/,
  );
});

test("A chat reads its earlier messages while the last one's are still being read @shared", async ({
  page,
  request,
}) => {
  const slow = await pagedChat(page, request, "Slow Pages", "Slow start.");
  const quick = await pagedChat(page, request, "Quick Pages", "Quick start.");
  quick.answer("read");
  await openChat(page, slow);
  await expect(log(page).getByText("Third.", { exact: true })).toBeAttached();
  await toTop(page);
  await slow.asked;
  await row(page, quick.title).click();
  await expect
    .poll(async () => {
      await toTop(page);
      return log(page).getByText("Quick start.", { exact: true }).count();
    })
    .toBe(1);
  slow.answer("read");
});

test("A search result still opens at its message when the last one's couldn't be read @shared", async ({
  page,
  request,
}) => {
  const word = unique("Medlar").replace(/\W/g, "");
  const lost = await pagedChat(page, request, "Lost Pages", `Bake the ${word} slowly.`);
  const found = await pagedChat(page, request, "Found Pages", `Poach the ${word} gently.`);
  await open(page, "/chat");
  await page.getByRole("textbox", { name: "Search Chats", exact: true }).fill(word);
  // The unfiltered list holds both too, and opens them at their end.
  for (const { title } of [lost, found]) await expect(row(page, title)).toContainText(word);
  await row(page, lost.title).click();
  await lost.asked;
  await row(page, found.title).click();
  await found.asked;
  lost.answer("refused");
  await page.waitForResponse((r) => r.url().includes(lost.id) && r.status() === 400);
  found.answer("read");
  await expect(log(page).getByText(`Poach the ${word} gently.`, { exact: true })).toBeInViewport();
  await expect(page.getByText("Lost Pages Refused", { exact: true })).toHaveCount(0);
});

test("A chat's Pin and Export say why when Studio refuses @shared", async ({ page, request }) => {
  const chat = await chatWithReply(request, "Refused", "A short reply.");
  const refuse = (path: string | RegExp, method: string, error: string) =>
    page.route(path, (route) =>
      route.request().method() === method
        ? route.fulfill({ status: 400, json: { error } })
        : route.fallback(),
    );
  await refuse(`**/api/plugins/chat/conversations/${chat.id}`, "PUT", "Not pinned");
  await refuse(new RegExp(`/api/media\\?.*origin-ref=${chat.id}`), "GET", "Not exported");
  await openChat(page, chat);
  for (const [action, why] of [
    ["Pin", "Not pinned"],
    ["Export as Markdown", "Not exported"],
  ] as const) {
    await headerMore(page, chat.title).click();
    await pick(page, action);
    await expect(page.getByText(why, { exact: true }).first()).toBeVisible();
  }
});
