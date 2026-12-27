import { expect, isPhone, open, test } from "./fixtures";
import { browser, placeAction } from "./helpers-browse";

// A user's own page on the Redlib stand-in (redlib.ts): who they are, and their comments.

test("A user's page says who they are: their description in About, and their karma beside their name", async ({
  page,
}) => {
  await open(page, "/browse/reddit/user/robin/submitted");
  await expect(browser(page).getByText("I photograph herons at dawn.")).toHaveCount(0);
  if (!isPhone(page)) await expect(browser(page).getByText(/^48(\.2)?K karma$/i)).toBeVisible();
  await browser(page).getByRole("button", { name: "About", exact: true }).click();
  await expect(page.getByText("I photograph herons at dawn.")).toBeVisible();
});

test("A user's comments open from their page, and each opens the post it answers", async ({
  page,
}) => {
  await open(page, "/browse/reddit/user/robin/submitted");
  await (await placeAction(page, "Comments")).click();
  const sheet = page.getByRole("dialog", { name: "u/robin · Comments" });
  await expect(sheet.getByText("The light on its wings!")).toBeVisible();
  await sheet.getByRole("button", { name: "A heron at dawn", exact: true }).click();
  await expect(page).toHaveURL(/\/comments\/heron1/);
});
