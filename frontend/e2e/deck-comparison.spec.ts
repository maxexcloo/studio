import { expect, open, test, unique, upload } from "./fixtures";

// Dream's cards come from a route: the fake Radiance makes none, and a verdict would change the account.
test.use({ serviceWorkers: "block" });

test("A comparison is judged result by result and sent once all are judged @shared", async ({
  page,
  request,
}) => {
  const media = await Promise.all(
    [
      [200, 90, 60],
      [60, 200, 90],
      [60, 90, 200],
    ].map(async (colour) => {
      const id = await upload(request, `${unique("Side")}.png`, colour);
      return {
        ...(await (await request.get(`/api/media/${id}`)).json()),
        title: "A compared card",
      };
    }),
  );
  const labels = ["PAWGK2.2 0.4", "PAWGK2.2 0.6", "PAWGK2.2 0.8"];
  await page.route("**/api/plugins/dream/cards?*", (route) =>
    route.fulfill({
      json: {
        cards: [
          {
            axis: "strength",
            choices: null,
            createdAt: 1,
            format: "pair",
            id: 9001,
            inputs: { sides: labels.map((label) => ({ label })) },
            jobs: media.map((m, i) => ({ id: 1 + i, model: "fixture-image", media: [m] })),
            kind: "image",
            members: 3,
            prompt: "A compared card",
            provider: "radiance",
            question: "Which strength?",
            reason: "",
            source: "comparison",
            status: "ready",
          },
        ],
      },
    }),
  );
  const sent: { method: string; body: unknown }[] = [];
  await page.route("**/api/plugins/dream/cards/9001/verdict", (route) => {
    const req = route.request();
    sent.push({ method: req.method(), body: req.postData() ? req.postDataJSON() : undefined });
    return route.fulfill({ status: 204 });
  });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const top = page.getByRole("button", { name: "Details" }).first();

  // Each side's strength and LoRA lead the card.
  const side = (i: number) => {
    const [lora, strength] = labels[i]!.split(" ");
    return new RegExp(`^${strength} · ${lora}.*Strength · ${i + 1} of 3 · A compared card$`);
  };
  // The old Comparisons address shows the deck.
  await open(page, "/dream/comparisons");
  await expect(top).toContainText(side(0));
  await expect(page.getByRole("button", { name: "Comparison", exact: true }).first()).toBeVisible();
  // The arrows show the side after and the side before.
  await page.keyboard.press("ArrowRight");
  await expect(top).toContainText(side(1));
  await page.keyboard.press("ArrowLeft");
  await expect(top).toContainText(side(0));
  await button("Pass").click();
  await expect(top).toContainText(side(1));
  await button("Undo").click();
  await expect(top).toContainText(side(0));
  await button("Like").click();
  await button("Accept").click();
  await expect(top).toContainText(side(2));
  expect(sent).toEqual([]);
  await button("Pass").click();
  await expect(page.getByText("A compared card")).toHaveCount(0);
  await button("More").click();
  await page.getByRole("menuitem", { name: "Undo", exact: true }).click();
  await expect(top).toContainText(side(2));
  await button("Accept").click();
  const members = (last: string) => ({
    action: "members",
    members: { [media[0].id]: "like", [media[1].id]: "keep", [media[2].id]: last },
  });
  await expect
    .poll(() => sent)
    .toEqual([
      { method: "PUT", body: members("dislike") },
      { method: "DELETE", body: undefined },
      { method: "PUT", body: members("keep") },
    ]);
});
