import type { APIRequestContext } from "@playwright/test";

import { expect, generate, test, unique } from "./fixtures";

/** A result of the prompt, which Past shows under that name. */
const made = async (request: APIRequestContext, prompt: string) =>
  (await generate(request, { prompt })).results[0]!;

test("Dream's views are Dream, Projects and Past, and Past filters and accepts a discard @shared", async ({
  page,
  request,
}) => {
  const prompts = [unique("A kept lighthouse"), unique("A discarded lighthouse")];
  const media = [await made(request, prompts[0]!), await made(request, prompts[1]!)];
  const result = (index: number, choice: string, hidden = false) => ({
    key: `next:${index}`,
    mediaId: media[index],
    kind: "image",
    prompt: prompts[index],
    choice,
    decidedAt: Date.now(),
    hidden,
  });
  const asked: (string | null)[] = [];
  await page.route("**/api/plugins/dream/past?*", (route) => {
    const choice = new URL(route.request().url()).searchParams.get("choice");
    asked.push(choice);
    const results = [result(0, "keep"), result(1, "pass", true)].filter(
      ({ choice: each }) => !choice || (choice === "kept") === (each !== "pass"),
    );
    return route.fulfill({
      json: {
        results,
        nextCursor: "",
        week: {
          made: 5,
          decided: 4,
          kept: 2,
          reasons: [
            { reason: "taste", count: 2 },
            { reason: "skip", count: 1 },
          ],
        },
      },
    });
  });
  const kept = page.waitForRequest(
    (sent) =>
      sent.method() === "POST" &&
      sent.url().endsWith(`/api/plugins/dream/discarded/${media[1]}/accept`),
  );
  await page.route("**/api/plugins/dream/discarded/*/accept", (route) =>
    route.fulfill({ status: 204 }),
  );
  await page.goto("/dream");
  await page.getByRole("button", { name: "Dream View", exact: true }).click();
  const views = page.getByRole("menuitem");
  await expect(views).toHaveText(["Dream", "Projects", "Past"]);
  await views.filter({ hasText: "Past" }).click();
  await expect(page).toHaveURL(/\/dream\/past$/);
  await expect(
    page.getByText(
      "This week: 5 made · 4 decided · 2 kept · Disliked for Not My Taste (2), No Reason (1)",
    ),
  ).toBeVisible();
  const past = page.getByLabel("Past", { exact: true });
  await expect(past.getByRole("img", { name: prompts[0] })).toBeVisible();
  await expect(past.getByRole("img", { name: prompts[1] })).toBeVisible();
  await page
    .getByRole("radiogroup", { name: "Past Verdicts", exact: true })
    .getByText("Discarded", { exact: true })
    .click();
  await expect(past.getByRole("img", { name: prompts[0] })).toBeHidden();
  await past.getByRole("button", { name: `Accept ${prompts[1]}`, exact: true }).click();
  await kept;
  expect(asked).toContain("discarded");
});
