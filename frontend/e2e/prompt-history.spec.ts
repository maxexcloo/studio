import { expect, generate, isPhone, open, test } from "./fixtures";

test("Details show the path a prompt took, and none for one sent as typed @shared", async ({
  page,
  request,
}) => {
  const plain = { enhance: "off", enhanceAddOns: [] };
  const typed = await generate(request, { ...plain, prompt: "a lighthouse" });
  const changed = await generate(request, {
    ...plain,
    prompt: "a red lighthouse at dusk",
    history: [
      { step: "typed", prompt: "a lighthouse" },
      { step: "enhanced", model: "fixture-chat", prompt: "a red lighthouse at dusk" },
    ],
  });
  const details = async (id: number) => {
    await open(page, `/images/${id}`);
    if (isPhone(page)) await page.getByRole("button", { exact: true, name: "Details" }).click();
    await expect(page.getByRole("heading", { exact: true, name: "Generation" })).toBeVisible();
  };
  const section = page.getByRole("button", { name: /^Prompt History/ });
  await details(typed.results[0]!);
  await expect(section).toHaveCount(0);
  await details(changed.results[0]!);
  await section.click();
  await expect(page.getByText("Enhanced · Fixture Chat")).toBeVisible();
  await expect(page.getByText("Sent · Fixture Image")).toBeVisible();
  await expect(page.getByRole("button", { name: "Copy Typed Prompt" })).toBeVisible();
});
