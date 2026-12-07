import { expect, generate, test, unique, viewer } from "./fixtures";

test("Dislike › Other Issue… sends the picked chips and what Inspect Image found", async ({
  page,
  request,
}) => {
  const [media] = (await generate(request, { prompt: unique("A disliked gum tree") })).results;
  await page.goto(`/images/${media}`);
  await viewer(page).getByRole("button", { name: "Dislike", exact: true }).click();
  await page.getByRole("menuitem", { name: "Other Issue…", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Other Issue", exact: true });
  await dialog.getByText("Hands", { exact: true }).click();
  // The fake vision model always finds the same issue.
  await dialog.getByRole("button", { name: "Inspect Image", exact: true }).click();
  await expect(dialog.getByRole("textbox", { name: "Details", exact: true })).toHaveValue(
    "The upper branches are cropped.",
  );
  const disliked = page.waitForRequest(
    (sent) => sent.url().endsWith(`/api/media/${media}/verdict`) && sent.method() === "PUT",
  );
  await dialog.getByRole("button", { name: "Dislike", exact: true }).click();
  expect((await disliked).postDataJSON()).toEqual({
    verdict: "dislike",
    issue: "Hands: The upper branches are cropped.",
  });
  await expect(dialog).toBeHidden();
});
