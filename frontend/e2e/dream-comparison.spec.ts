import { expect, open, test, unique, upload } from "./fixtures";

// Dream's cards come from a route: the fake Radiance makes none, and a verdict would change the account.
test.use({ serviceWorkers: "block" });

const LABELS = ["With ink", "Without ink", "With grain"];

for (const kind of ["image", "video"]) {
  test(`A ${kind} comparison names its sides and steps between them in place @shared`, async ({
    page,
    request,
  }) => {
    const ids = await Promise.all(
      LABELS.map((_, i) => upload(request, `${unique("Side")}.png`, [40 + i * 60, 90, 200])),
    );
    const media = await Promise.all(
      ids.map(async (id) => ({
        ...(await (await request.get(`/api/media/${id}`)).json()),
        kind,
        title: "A compared lighthouse",
      })),
    );
    await page.route("**/api/plugins/dream/cards?*", (route) =>
      route.fulfill({
        json: {
          cards: [
            {
              axis: "lora",
              choices: null,
              createdAt: 1,
              format: "pair",
              id: 9101,
              inputs: {},
              jobs: media.map((m, i) => ({
                id: i + 1,
                label: LABELS[i],
                model: "fixture-image",
                media: [m],
              })),
              kind,
              members: 3,
              prompt: "A compared lighthouse",
              provider: "radiance",
              question: "Which LoRA?",
              reason: "",
              source: "comparison",
              status: "ready",
            },
          ],
        },
      }),
    );
    await page.route("**/api/plugins/dream/cards/*/verdict", (route) =>
      route.fulfill({ json: {} }),
    );
    await open(page, "/dream");
    if (kind === "video") {
      await page.getByRole("button", { name: /^Images\b/ }).click();
      await page.getByRole("menuitemradio", { name: /^Videos\b/ }).click();
    }
    const sides = page.getByRole("button", { name: /^LoRA With ink 1 of 3/ });
    await expect(sides).toBeVisible();
    await expect(page.getByRole("button", { name: "Current", exact: true })).toHaveCount(0);

    await expect(page.getByRole("button", { name: "Details" }).first()).toContainText("With ink");
    await sides.click();
    await expect(page.getByRole("menu").getByText("Which LoRA?")).toBeVisible();
    await page.getByRole("menuitemradio", { name: "Without ink" }).click();
    const without = page.getByRole("button", { name: /^LoRA Without ink 2 of 3/ });
    await expect(without).toBeVisible();

    // A verdict judges the side shown; the switch then offers the rest, the judged one off.
    await page.getByRole("button", { name: "Accept", exact: true }).click();
    const next = page.getByRole("button", { name: /^LoRA With ink 1 of 3/ });
    await expect(next).toBeVisible();
    await next.click();
    await expect(page.getByRole("menuitemradio", { name: /Without ink/ })).toBeDisabled();
  });
}
