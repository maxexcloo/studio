import { expect, test } from "vitest";

import { changeSummary } from "./changeSummary.ts";

test("a proposal's summary names the words it replaced, added and removed", () => {
  const before = "A becak ride at midday: a woman with straight hair, harsh light, phone photo";
  expect(
    changeSummary(
      before,
      "A becak ride at golden hour: a woman with straight hair and a slight smile, harsh light",
    ),
  ).toBe("midday → golden hour · + and a slight smile · − phone photo");
  expect(changeSummary(before, before)).toBe("");
  // An edit instruction shares too little with the prompt to compare.
  expect(
    changeSummary(before, "Change her hair so it is straight, keeping the becak ride as it is"),
  ).toBe("");
  const long = "one two three four five six seven eight nine ten";
  expect(
    changeSummary(long, `${long} with a much longer added phrase`, 20).endsWith("…"),
  ).toBeTruthy();
});
