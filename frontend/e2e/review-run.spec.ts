import type { APIRequestContext, Page } from "@playwright/test";

import { chatRuns, expect, generate, isPhone, open, test, unique } from "./fixtures";
import { chooseView, pick, searchFor, tile, viewButton } from "./helpers";
import { log, openChat } from "./helpers-chat";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const left = (page: Page, n: number) =>
  expect(viewButton(page)).toHaveText(new RegExp(`\\D${n} Left$`));
const caughtUp = (page: Page) => page.getByText("All Caught Up", { exact: true });
const states = async (request: APIRequestContext, ids: number[]) =>
  (
    await Promise.all(
      ids.map(async (id) => {
        const m = (await (await request.get(`/api/media/${id}`)).json()) as {
          verdict: string;
          review: string;
          viewedAt?: number;
        };
        return m.verdict === "neutral" ? `${m.review}${m.viewedAt ? ", viewed" : ""}` : m.verdict;
      }),
    )
  ).sort();

/** Opens a tile's menu as a person does: a right click, or a phone's ⋯. */
async function reviewRun(page: Page, id: number) {
  if (isPhone(page)) await tile(page, id).getByRole("button", { name: "More" }).click();
  else await tile(page, id).click({ button: "right" });
  await pick(page, "Review Run");
}

test("Review Run deals only that run, marks the rest viewed with Undo, and Back returns to the search", async ({
  page,
  request,
}) => {
  const prompt = unique("A sorted shoreline");
  const ids = (await generate(request, { prompt, count: 3 })).results;
  const [other] = (await generate(request, { prompt })).results;
  await open(page, "/images");
  await (await searchFor(page, prompt, 4)).press("Enter");
  await reviewRun(page, ids[0]!);
  await left(page, 3);
  await expect(page.getByRole("button", { name: /^Remove Run: / })).toBeVisible();
  // Its own filters show in Filters alone.
  await expect(page.getByRole("button", { name: /^Remove / })).toHaveCount(1);

  if (isPhone(page)) await button(page, "Like").click();
  else await page.keyboard.press("f");
  await left(page, 2);
  await expect.poll(() => states(request, ids)).toEqual(["pending", "pending", "star"]);
  await button(page, "Mark Rest Viewed").click();
  await expect(caughtUp(page)).toBeVisible();
  await expect
    .poll(() => states(request, ids))
    .toEqual(["reviewed, viewed", "reviewed, viewed", "star"]);
  expect(await states(request, [other!])).toEqual(["pending"]);

  await button(page, "Undo").first().click();
  await expect(caughtUp(page)).toBeHidden();
  await expect.poll(() => states(request, ids)).toEqual(["pending", "pending", "star"]);
  await left(page, 2);
  // The verdict before it can still be taken back.
  await button(page, "Undo").first().click();
  await expect.poll(() => states(request, ids)).toEqual(["pending", "pending", "pending"]);

  await page.goBack();
  await expect(page).toHaveURL(/\/images$/);
  await expect(page.getByRole("button", { name: /^Remove Run: / })).toHaveCount(0);
  for (const id of [...ids, other!]) await expect(tile(page, id)).toBeVisible();
  // Review itself is whole again.
  await chooseView(page, "Review");
  await expect(button(page, "Mark Viewed")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Remove / })).toHaveCount(0);
});

test("Review Run over a chat's results returns to them, then to the chat @shared", async ({
  page,
  request,
}) => {
  const title = unique("Harbour Turns");
  const [first, second] = [unique("Grey Harbour"), unique("Pink Harbour")];
  const id = await chatRuns(request, title, [first, second]);
  await openChat(page, { id, title });
  await button(page, "More").first().click();
  await pick(page, "Show in Gallery");
  const tiles = page.locator(`a[data-id]:not([role="log"] *):not(.page-view[data-hidden] *)`);
  await expect(tiles).toHaveCount(2);
  await tiles.first().click({ button: "right" });
  await pick(page, "Review Run");
  await left(page, 1);
  // The bar's Back does as the browser's.
  await button(page, "Back").click();
  await expect(tiles).toHaveCount(2);
  await expect(button(page, `Remove Chat: ${title}`)).toBeVisible();
  await button(page, "Back").click();
  await expect(page).toHaveURL(new RegExp(`/chat/${id}$`));
});

test("Review Chat deals the chat's results, a reply's Review Run its own, and Back returns to the chat @shared", async ({
  page,
  request,
}) => {
  const title = unique("Kite Review");
  const id = await chatRuns(request, title, [unique("Grey Kite"), unique("Pink Kite")]);
  await openChat(page, { id, title });
  await button(page, "More").first().click();
  await pick(page, "Review Chat");
  await expect(page).toHaveURL(/\/images$/);
  await left(page, 2);
  await expect(button(page, `Remove Chat: ${title}`)).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/chat/${id}$`));

  const reply = log(page).locator("[data-message]").last();
  await reply.hover();
  await reply.getByRole("button", { name: "More", exact: true }).click();
  await pick(page, "Review Run");
  await left(page, 1);
  // Removing the chip widens to the whole Review.
  await page.getByRole("button", { name: /^Remove Run: / }).click();
  await expect(button(page, "Mark Viewed")).toBeVisible();
});

test("A reply's More lists each run the chat model named @shared", async ({ page, request }) => {
  const title = unique("Named Runs");
  const pier = unique("Pier");
  const [first, second] = [`${pier} 1`, `${pier} 2`];
  const chats = "/api/plugins/chat/conversations";
  const made = await request.post(chats, { data: { title: "New Chat", model: "fixture-chat" } });
  const { id } = (await made.json()) as { id: string };
  // Renamed, the chat keeps its title rather than taking one from its first reply.
  await request.put(`${chats}/${id}`, { data: { title, model: "fixture-chat" } });
  const call = JSON.stringify({
    prompt: "Pier fixture:nth at dawn",
    title: `${pier} fixture:nth`,
    repeat: true,
    models: ["fixture-image"],
    count: 1,
  });
  await request.post(`${chats}/${id}/messages`, {
    data: { content: `fixture:tools 2 generate ${call}` },
  });
  await expect
    .poll(async () => {
      const sets = await request.get(`/api/sets?origin=chat&origin-ref=${id}`);
      return ((await sets.json()) as { items: unknown[] | null }).items?.length;
    })
    .toBe(2);

  await openChat(page, { id, title });
  const reply = log(page).locator("[data-message]").last();
  await reply.hover();
  await reply.getByRole("button", { name: "More", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "Review Run" })).toBeVisible();
  await pick(page, "Show in Gallery");
  await expect(page.getByRole("menuitem", { name: first })).toBeVisible();
  await page.getByRole("menuitem", { name: second }).click();
  await expect(page).toHaveURL(/\/images$/);
  await expect(page.getByRole("button", { name: `Run: ${second}`, exact: true })).toBeVisible();
});

test("Review These deals what a search lists, and Back returns to it @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A searched estuary");
  const ids = (await generate(request, { prompt, count: 2 })).results;
  await generate(request, { prompt: unique("Another estuary") });
  await open(page, "/images");
  await (await searchFor(page, prompt, 2)).press("Enter");
  await viewButton(page).click();
  await pick(page, "Review These");
  await left(page, 2);
  await page.goBack();
  for (const id of ids) await expect(tile(page, id)).toBeVisible();
  await expect(page.locator("a[data-id]:not([inert] *, .page-view[data-hidden] *)")).toHaveCount(2);
});
