import { expect, open, test, unique, upload } from "./fixtures";

// Dream's comparisons come from a route: the fake Radiance makes none, and a verdict would change the account.
test.use({ serviceWorkers: "block" });

test("Dream's comparisons are judged as a deck, one comparison after another", async ({
  page,
  request,
}) => {
  const media = await Promise.all(
    [
      [200, 90, 60],
      [60, 90, 200],
    ].map(async (colour) => {
      const id = await upload(request, `${unique("Side")}.png`, colour);
      return (await request.get(`/api/media/${id}`)).json();
    }),
  );
  const comparison = (id: number, question: string, labels: string[]) => ({
    choices: null,
    createdAt: id,
    format: "pair",
    id,
    inputs: { sides: labels.map((label) => ({ label })) },
    jobs: media.map((m, i) => ({ id: 1 + i, model: "fixture-image", media: [m], status: "done" })),
    kind: "image",
    members: 2,
    prompt: "A compared card",
    provider: "radiance",
    question,
    reason: "",
    source: "comparison",
    status: "ready",
  });
  const cards = [
    comparison(9100, "Warm or Cool?", ["Warm", "Cool"]),
    comparison(9101, "Bright or Dark?", ["Bright", "Dark"]),
  ];
  await page.route("**/api/plugins/dream/comparisons?*", (route) =>
    route.fulfill({ json: { cards } }),
  );
  const sent: { method: string; id: string; body: unknown }[] = [];
  await page.route("**/api/plugins/dream/cards/*/verdict", (route) => {
    const req = route.request();
    sent.push({
      method: req.method(),
      id: req.url().split("/").at(-2)!,
      body: req.postData() ? req.postDataJSON() : undefined,
    });
    return route.fulfill({ json: {} });
  });
  const pick = (name: string) => page.getByRole("button", { name: `Pick ${name}`, exact: true });

  await open(page, "/dream/comparisons");
  await pick("Cool").click();
  await expect(pick("Warm")).toHaveCount(0);
  await page.getByRole("button", { name: "Dislike", exact: true }).click();
  await expect(page.getByText("No comparisons waiting.")).toBeVisible();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(pick("Bright")).toBeVisible();
  await page.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(page.getByText("No comparisons waiting.")).toBeVisible();
  await expect
    .poll(() => sent)
    .toEqual([
      { method: "PUT", id: "9100", body: { action: "winner", winnerId: media[1].id } },
      { method: "PUT", id: "9101", body: { action: "dislike" } },
      { method: "DELETE", id: "9101", body: undefined },
      { method: "PUT", id: "9101", body: { action: "keep" } },
    ]);
});
