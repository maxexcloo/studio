// Dream's character cards: a whole person judged at once, saved by Like or from the wizard.
import type { APIRequestContext, Page } from "@playwright/test";

import { expect, open, test, unique, upload } from "./fixtures";
import { pick } from "./helpers";

// The card comes from a route: the test server's daily limit leaves no room for six pictures.
test.use({ serviceWorkers: "block" });

const ROLES = ["face", "body", "turnaround", "angle", "expressions", "scene"];

/** Dream with a character card alone in its deck, and the verdicts sent for it. */
async function characterDeck(page: Page, request: APIRequestContext) {
  const name = unique("Mara"),
    appearance = "a tall sailor, 41 years old, with a grey braid";
  const ids: number[] = [];
  for (const i of ROLES.keys())
    ids.push(await upload(request, `${name} ${i}.png`, [40 * i, 90, 160]));
  const jobs = await Promise.all(
    ROLES.map(async (label, i) => ({
      id: i + 1,
      label,
      model: "fixture-image",
      status: "done",
      progress: 100,
      media: [await (await request.get(`/api/media/${ids[i]}`)).json()],
    })),
  );
  const card = {
    character: { id: 0, name, appearance, ...Object.fromEntries(ROLES.map((r, i) => [r, ids[i]])) },
    choices: null,
    createdAt: 1,
    format: "set",
    id: 9701,
    inputs: { title: name },
    jobs,
    kind: "image",
    members: 6,
    prompt: appearance,
    provider: "radiance",
    reason: "Someone new for you",
    source: "character",
    sourceGroup: "characters",
    status: "ready",
  };
  const verdicts: Record<string, unknown>[] = [];
  await page.route("**/api/plugins/dream/cards?*", (route) =>
    route.fulfill({ json: { cards: verdicts.length ? [] : [card], total: 1 } }),
  );
  await page.route("**/api/plugins/dream/cards/9701/verdict", (route) => {
    verdicts.push(route.request().postDataJSON());
    return route.fulfill({ status: 204 });
  });
  await open(page, "/dream");
  const face = page.getByRole("button", { name: "Details" }).first();
  await expect(face).toContainText(name);
  await expect(face).toContainText(appearance);
  await expect(
    page.getByRole("group", { name: "Pictures", exact: true }).getByRole("button"),
  ).toHaveCount(6);
  return { face, name, appearance, verdicts };
}

test("Liking a character card keeps the whole person @shared", async ({ page, request }) => {
  const { name, verdicts } = await characterDeck(page, request);
  await page.getByRole("button", { name: "Like", exact: true }).click();
  await expect(page.getByText(name, { exact: true })).toBeHidden();
  await expect.poll(() => verdicts).toEqual([{ action: "like" }]);
});

test("Edit First opens a character card in the wizard, and Create keeps it @shared", async ({
  page,
  request,
}) => {
  const { appearance, face, name, verdicts } = await characterDeck(page, request);
  await face.click();
  // The sheet's own, as the deck's shows too until the sheet has covered it.
  await page
    .getByRole("dialog", { name: "Details", exact: true })
    .getByRole("button", { name: "More", exact: true })
    .click();
  await pick(page, "Edit First…");
  const wizard = page.getByRole("dialog", { name: "New Character", exact: true });
  await expect(wizard.getByRole("textbox", { name: "Name", exact: true })).toHaveValue(name);
  await wizard
    .getByRole("textbox", { name: "Appearance", exact: true })
    .fill(`${appearance} and a scar`);
  await wizard.getByRole("button", { name: "Next", exact: true }).click();
  await expect(
    wizard.getByRole("group", { name: "Pictures", exact: true }).locator("img"),
  ).toHaveCount(6);
  await wizard.getByRole("button", { name: "Create", exact: true }).click();
  await expect(wizard).toBeHidden();
  const saved = await (await request.get("/api/characters")).json();
  const kept = saved.find((c: { name: string }) => c.name === name);
  expect(kept.appearance).toBe(`${appearance} and a scar`);
  await expect.poll(() => verdicts).toEqual([{ action: "keep", characterId: kept.id }]);
});
