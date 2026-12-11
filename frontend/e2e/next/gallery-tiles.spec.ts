import { expect, generate, isPhone, open, test, unique } from "../fixtures";
import { tile } from "./helpers";

test("A hovered tile stars and hides from its own buttons", async ({ page, request }) => {
  test.skip(isPhone(page), "Tile buttons show for a hovering pointer");
  const [starred] = (await generate(request, { prompt: unique("A starred pier") })).results;
  const [hidden] = (await generate(request, { prompt: unique("A hidden pier") })).results;
  await open(page, "/images");
  await tile(page, starred!).hover();
  await tile(page, starred!).getByRole("button", { name: "Star", exact: true }).click();
  await expect(
    tile(page, starred!).getByRole("button", { name: "Unstar", exact: true }),
  ).toBeAttached();
  await tile(page, hidden!).hover();
  await tile(page, hidden!).getByRole("button", { name: "Hide", exact: true }).click();
  await expect(tile(page, hidden!)).toBeHidden();
});
