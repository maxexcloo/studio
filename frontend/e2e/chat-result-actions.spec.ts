import { chatRuns, expect, isPhone, test, unique } from "./fixtures";

test("A chat result takes the viewer's actions, to tweak in the composer, run again and rate", async ({
  page,
  request,
}) => {
  const prompt = unique("A green kite");
  const id = await chatRuns(request, unique("Kite Tweaks"), [prompt]);
  await page.goto(`/chat/${id}`);
  const results = page.getByRole("button", { name: `Open Image: ${prompt}`, exact: true });
  await expect(results).toHaveCount(1);
  const actions = page.getByRole("group", { name: `Actions for ${prompt}`, exact: true });

  await actions.getByRole("button", { name: "Recreate in Composer", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(prompt);
  await expect(page.getByRole("combobox", { name: "Model", exact: true })).toContainText(
    "Fixture Image",
  );
  // Phones close the full-screen composer; wider screens go Back to Source.
  await page
    .getByRole("button", { name: isPhone(page) ? "Close Generate" : "Back to Source", exact: true })
    .click();
  await expect(page).toHaveURL(new RegExp(`/chat/${id}$`));

  await actions.first().getByRole("button", { name: "Recreate", exact: true }).click();
  await page.getByRole("menuitem", { name: "Run Again", exact: true }).click();
  await expect(results).toHaveCount(2);

  const like = actions.first().getByRole("button", { name: "Like", exact: true });
  await like.click();
  await expect(like).toHaveAttribute("aria-pressed", "true");
});
