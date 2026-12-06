import { chatRuns, expect, isPhone, test, unique } from "./fixtures";

test("Runs fold a chat's runs under its heading, which links to the chat", async ({
  page,
  request,
}) => {
  const word = unique("lantern").split(" ")[1]!;
  const title = `Lantern Ideas ${word}`;
  const prompts = [`A paper lantern ${word}`, `A glass lantern ${word}`];
  const id = await chatRuns(request, title, prompts);
  await page.goto("/images/runs");
  if (isPhone(page)) await page.getByRole("button", { name: "Search Runs", exact: true }).click();
  await page.getByRole("textbox", { name: "Search Runs", exact: true }).fill(word);
  const heading = page.getByRole("heading", { level: 2, name: `Chat · ${title}`, exact: true });
  await expect(heading).toBeVisible();
  for (const prompt of prompts)
    await expect(page.getByRole("button", { name: prompt, exact: true })).toBeVisible();
  // The heading's row holds its link.
  const row = heading.locator("xpath=..");
  await expect(row.getByRole("link", { name: "Open Chat", exact: true })).toHaveAttribute(
    "href",
    `/chat/${id}`,
  );
});
