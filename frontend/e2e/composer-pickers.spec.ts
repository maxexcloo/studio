import type { Page } from "@playwright/test";

import { expect, isPhone, open, type Seeded, test } from "./fixtures";

const names = ["Ink Wash", "Film Grain", "Soft Light", "Hidden Helper", "Turbo Steps"];

/** A catalogue of LoRAs for this page alone, so the shared one stays as other specs expect. */
async function withLoras(page: Page, seeded: Seeded) {
  const id = (title: string) => title.toLowerCase().replaceAll(" ", "-");
  await page.route(/\/api\/plugins\/library\/loras\?/, (route) =>
    route.fulfill({ json: { data: names.map((t) => ({ id: id(t), rank: 8 })) } }),
  );
  await page.route(/\/api\/plugins\/library\/loras\/usage/, (route) =>
    route.fulfill({ json: { items: [{ name: id(names[0]!), uses: 3, latest: seeded.media[0] }] } }),
  );
  await page.route(/\/api\/plugins\/library\/items\/loras/, (route) =>
    route.fulfill({
      json: {
        items: names.map((name, i) => ({
          id: id(name),
          kind: "loras",
          name,
          description: i === 0 ? "Loose brush lines on rough paper." : "",
          installed: true,
          uncensored: false,
          version: 1,
          data: {
            family: i % 2 ? "Flux" : "SDXL",
            triggers: i === 0 ? ["inkwash", "wet brush"] : [],
            strength: 0.7,
            ...(i === 0 && { strengthRange: [0.4, 1.1], source: "https://example.com/ink" }),
            ...(name === "Hidden Helper" && { hidden: true }),
            ...(name === "Turbo Steps" && { role: "speed" }),
          },
        })),
      },
    }),
  );
}

const chip = (page: Page, name: string | RegExp) =>
  page
    .getByRole("group", { name: "Generation Inputs", exact: true })
    .getByRole("button", { name, exact: true });

test("The LoRA picker finds by trigger word and keeps a pick in place, stacked", async ({
  page,
  seeded,
}) => {
  await withLoras(page, seeded);
  await open(page, "/create");
  await chip(page, "LoRAs").click();
  const picker = page.getByRole("dialog", { name: "LoRAs", exact: true });
  const choices = picker.getByRole("list", { name: "LoRA Choices", exact: true });
  await expect(choices.getByRole("listitem")).toHaveCount(3);
  await picker.getByRole("textbox", { name: "Search LoRAs", exact: true }).fill("wet brush");
  const ink = choices.getByRole("button", { name: /^Ink Wash/ });
  await expect(choices.getByRole("listitem")).toHaveCount(1);
  await expect(ink).toContainText("SDXL · inkwash, wet brush");
  await ink.click();
  await expect(ink).toHaveAttribute("aria-pressed", "true");
  if (isPhone(page)) await picker.getByRole("button", { name: "Stack · 1", exact: true }).click();
  const stack = picker.getByRole("list", { name: "LoRA Stack", exact: true });
  await expect(stack).toContainText("Suggested 0.4 to 1.1, default 0.7 · Loose brush lines");
  await expect(stack.getByRole("slider")).toHaveAttribute("aria-valuemax", "1.1");
  if (isPhone(page)) await picker.getByRole("button", { name: "Add LoRAs", exact: true }).click();
  await ink.click();
  await expect(ink).toHaveAttribute("aria-pressed", "false");
});

test("A size applies from its tier's list, and Use Default shows only while one is set", async ({
  page,
}) => {
  await open(page, "/create");
  const size = chip(page, "Size & Aspect");
  await size.click();
  const picker = page.getByRole("dialog", { name: "Size & Aspect", exact: true });
  const reset = picker.getByRole("button", { name: "Use Default", exact: true });
  await expect(picker.getByRole("button", { name: /^1:1/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(reset).toBeHidden();
  await picker.getByRole("button", { name: /^16:9/ }).click();
  await expect(picker).toBeHidden();
  await size.click();
  await expect(picker.getByRole("button", { name: /^16:9/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await picker.getByRole("radio", { name: "Custom", exact: true }).check({ force: true });
  await picker.getByRole("textbox", { name: "Width", exact: true }).fill("640");
  await picker.getByRole("textbox", { name: "Height", exact: true }).fill("640");
  await expect(reset).toBeVisible();
  await reset.click();
  await expect(reset).toBeHidden();
});

test("A phone sheet's body scrolls rather than dragging the sheet", async ({ page }) => {
  test.skip(!isPhone(page), "Bottom sheets are a phone layout");
  await open(page, "/create");
  await chip(page, "AI Tools").click();
  const sheet = page.getByRole("dialog", { name: "AI Tools", exact: true });
  const body = sheet.getByRole("button", { name: "Review Prompt", exact: true });
  await expect(body).toBeVisible();
  // Nothing cancels the browser's own scroll, even pulling down from the top.
  const cancelled = await body.evaluate((el) => {
    const move = (type: string, y: number) => {
      const e = new Event(type, { bubbles: true, cancelable: true });
      Object.assign(e, { touches: [{ clientX: 100, clientY: y }] });
      el.dispatchEvent(e);
      return e.defaultPrevented;
    };
    move("touchstart", 200);
    return [220, 260, 320].some((y) => move("touchmove", y));
  });
  expect(cancelled).toBe(false);
});
