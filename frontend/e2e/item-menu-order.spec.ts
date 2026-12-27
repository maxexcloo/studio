import { chatRuns, expect, generate, open, test, unique } from "./fixtures";
import { searchFor, shown } from "./helpers";
import { log, openChat } from "./helpers-chat";
import { freshTrail, pictures, send } from "./helpers-iterate";

test("An item's menu lists the same rows in one order in the gallery, Chat, Iterate and a comparison", async ({
  page,
  request,
}) => {
  // Each row's label alone, without its description or hint.
  const labels = () =>
    page
      .getByRole("menu")
      .locator("[role=menuitem]")
      .evaluateAll((rows) =>
        rows.map((r) => {
          const id = r.getAttribute("aria-labelledby");
          return ((id && document.getElementById(id)?.textContent) || r.textContent || "").trim();
        }),
      );
  const SHARED = [
    "Open in New Tab",
    "Animate",
    "Edit",
    "Recreate",
    "Like",
    "Dislike",
    "Add to Collection",
    "Review Run",
    "Similar",
    "Download",
    "Report…",
    "Title & Notes…",
    "Delete",
  ];
  const shared = (rows: string[]) => rows.filter((r) => SHARED.includes(r));

  await freshTrail(page);
  const first = unique("A tin boat");
  await send(page, first);
  await expect(pictures(page, first)).toHaveCount(1);
  await pictures(page, first).first().click({ button: "right" });
  const iterate = await labels();
  await page.keyboard.press("Escape");
  // Iterate's own ways to make from a picture follow the create menus.
  expect(iterate.indexOf("Continue From Here")).toBeGreaterThan(iterate.indexOf("Recreate"));
  expect(iterate.indexOf("Continue From Here")).toBeLessThan(iterate.indexOf("Like"));

  const title = unique("Boat Tweaks");
  const id = await chatRuns(request, title, [unique("A tin boat at dusk")]);
  await openChat(page, { id, title });
  await log(page).locator(`a[data-id]${shown}`).first().click({ button: "right" });
  const chat = await labels();
  await page.keyboard.press("Escape");

  await open(page, "/images");
  await searchFor(page, first, 1);
  await page.locator(`[data-id]${shown}`).first().click({ button: "right" });
  const gallery = await labels();
  expect(gallery[0]).toBe("Select");
  await page.keyboard.press("Escape");

  const { id: comparison } = await (
    await request.post("/api/plugins/compare/comparisons", {
      data: { title, mediaIds: (await generate(request, { prompt: title, count: 2 })).results },
    })
  ).json();
  await open(page, `/compare/${comparison}`);
  await page
    .getByRole("dialog", { name: "Comparison", exact: true })
    .getByRole("button", { name: "More", exact: true })
    .last()
    .click();
  await expect(page.getByRole("menuitem", { name: "Recreate", exact: true })).toBeVisible();
  const side = await labels();

  expect(shared(iterate)).toEqual(shared(gallery));
  expect(shared(chat)).toEqual(shared(gallery));
  // Its bar has the ratings.
  expect(shared(side)).toEqual(shared(gallery).filter((r) => r !== "Like" && r !== "Dislike"));
});
