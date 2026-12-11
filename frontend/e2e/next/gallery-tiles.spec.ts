import { expect, generate, isPhone, open, test, unique } from "../fixtures";
import { tile } from "./helpers";

test("A hovered tile likes and dislikes from its own buttons", async ({ page, request }) => {
  test.skip(isPhone(page), "Tile buttons show for a hovering pointer");
  const [starred] = (await generate(request, { prompt: unique("A starred pier") })).results;
  const [hidden] = (await generate(request, { prompt: unique("A hidden pier") })).results;
  await open(page, "/images");
  await tile(page, starred!).hover();
  await tile(page, starred!).getByRole("button", { name: "Like", exact: true }).click();
  await expect(
    tile(page, starred!).getByRole("button", { name: "Unlike", exact: true }),
  ).toBeAttached();
  await tile(page, hidden!).hover();
  await tile(page, hidden!).getByRole("button", { name: "Dislike", exact: true }).click();
  await expect(tile(page, hidden!)).toBeHidden();
});
