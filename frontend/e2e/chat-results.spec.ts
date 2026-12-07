import {
  chatRuns,
  expect,
  openDetails,
  test,
  tile,
  unique,
  viewer,
  withActiveFilters,
} from "./fixtures";

test("A chat turn's Show in Gallery and the chat's results lead to what it made", async ({
  page,
  request,
}) => {
  const title = unique("Kite Ideas");
  const [first, second] = [unique("A red kite"), unique("A blue kite")];
  const id = await chatRuns(request, title, [first, second]);
  await page.goto(`/chat/${id}`);
  const shows = page.getByRole("link", { name: "Show in Gallery (1)", exact: true });
  await expect(shows).toHaveCount(2);
  await shows.first().click();
  await withActiveFilters(page, (chips) =>
    expect(chips.getByText("This Run", { exact: true })).toBeVisible(),
  );
  await expect(tile(page, first)).toBeVisible();
  await expect(tile(page, second)).toBeHidden();

  await page.goto(`/chat/${id}`);
  await page
    .getByRole("button", { name: `Actions for ${title}`, exact: true })
    .first()
    .click();
  await page.getByRole("menuitem", { name: "Results From This Chat", exact: true }).click();
  await withActiveFilters(page, (chips) =>
    expect(chips.getByText(`Chat · ${title}`, { exact: true })).toBeVisible(),
  );
  await expect(tile(page, first)).toBeVisible();
  await expect(tile(page, second)).toBeVisible();

  await tile(page, second).click();
  await expect(viewer(page)).toBeVisible();
  const details = await openDetails(page, second);
  await expect(
    details.getByRole("link", { name: "Continue in Chat", exact: true }),
  ).toHaveAttribute("href", `/chat/${id}`);
  await expect(
    details.getByRole("link", { name: "Results From This Turn", exact: true }),
  ).toBeVisible();
  await expect(
    details.getByRole("link", { name: "Results From This Chat", exact: true }),
  ).toBeVisible();
});
