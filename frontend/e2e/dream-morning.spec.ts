import { expect, open, test, unique, upload } from "./fixtures";
import { routeCards, routeMorning } from "./helpers-dream";

// Dream's cards come from a route: the fake Radiance makes none.
test.use({ serviceWorkers: "block" });

test("Morning Picks opens without marking anything, rates and steers from its tiles and deals a pick", async ({
  page,
  request,
}) => {
  const ids = await Promise.all(
    [40, 120, 200].map((n) => upload(request, `${unique("Pick")}.png`, [n, 90, 60])),
  );
  await routeCards(page, request, ids[0]!, "image", "Deck card");
  const judged = await routeMorning(page, request, ids, "image", "Pick");
  const sent: { path: string; body: unknown }[] = [];
  await page.route(/\/dream\/cards\/\d+\/(more|verdict)$/, (route) => {
    const r = route.request();
    const [, id, action] = /cards\/(\d+)\/(\w+)$/.exec(r.url())!;
    if (r.method() === "DELETE") judged.delete(Number(id));
    else judged.add(Number(id));
    sent.push({ path: `${r.method()} ${id} ${action}`, body: r.postDataJSON() });
    return route.fulfill({ json: {} });
  });
  await open(page, "/dream");
  await expect(page.getByRole("button", { name: "Details" }).first()).toContainText("Deck card");
  const marks: string[] = [];
  page.on("request", (r) => {
    if (r.method() !== "GET" && r.url().includes("/api/media/")) marks.push(r.url());
  });
  await page.getByRole("button", { name: "Open", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "Morning Picks" });
  const tiles = sheet.getByRole("button", { name: /^Show Pick \d in Dream$/ });
  await expect(tiles).toHaveCount(3);
  await expect(sheet.getByRole("link", { name: "What Dream Learnt" })).toBeVisible();
  const unliked = sheet.getByRole("table").getByRole("row").last();
  await expect(unliked.getByRole("cell", { name: "6", exact: true })).toBeVisible();
  await expect(unliked.getByRole("cell", { name: "42 min", exact: true })).toBeVisible();
  expect(marks).toEqual([]);

  const steer = async (name: string) => {
    await sheet.getByRole("button", { name: "More", exact: true }).first().click();
    await page.getByRole("menuitem", { name }).click();
  };
  await steer("Steer Dream Toward This");
  await expect(tiles).toHaveCount(2);
  await steer("Steer Dream Away From This");
  await expect(tiles).toHaveCount(1);
  await expect.poll(() => sent.length).toBe(2);
  expect(sent[0]).toEqual({ path: "POST 9001 more", body: { mediaId: ids[0] } });
  expect(sent[1]).toEqual({
    path: "PUT 9002 verdict",
    body: { action: "dislike", reason: "similar" },
  });
  await sheet.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(tiles).toHaveCount(2);
  await expect.poll(() => sent.at(-1)?.path).toBe("DELETE 9002 verdict");
  for (const [name, action] of [
    ["Like", "like"],
    ["Dislike", "dislike"],
  ] as const) {
    await sheet.getByRole("button", { name, exact: true }).first().click();
    await expect(tiles).toHaveCount(1);
    await expect.poll(() => sent.at(-1)).toEqual({ path: "PUT 9002 verdict", body: { action } });
    await sheet.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(tiles).toHaveCount(2);
  }

  await sheet.getByRole("button", { name: "Show Pick 3 in Dream" }).click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Details" }).first()).toContainText("Pick 3");
});

test("Morning Picks stays away once dismissed, and its menu row opens it again @shared", async ({
  page,
  request,
}) => {
  const id = await upload(request, `${unique("Pick")}.png`, [70, 130, 90]);
  await routeCards(page, request, id, "image", "Deck card");
  await routeMorning(page, request, id, "image", "Pick");
  await open(page, "/dream");
  await page.getByRole("button", { name: "Dismiss", exact: true }).click();
  await expect(page.getByRole("button", { name: "Open", exact: true })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("button", { name: "Details" }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Open", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Morning Picks" }).click();
  await expect(page.getByRole("dialog", { name: "Morning Picks" })).toBeVisible();
});
