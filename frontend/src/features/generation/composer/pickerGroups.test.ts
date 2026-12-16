import { type Profile } from "studio-web";
import { expect, test } from "vitest";

import { pickerGroups } from "./pickerGroups";

const model = (name: string, more: Partial<Profile> = {}) => ({ name, ...more }) as Profile;

test("pickers group models by family, Library models before builds, then Other and Cloud", () => {
  const groups = pickerGroups([
    model("Grok Imagine", { cloud: true }),
    model("Fixture Model V6 BF16", { build: true }),
    model("Kroma Turbo", { familyName: "Krea 2" }),
    model("FLUX.3 [klein]", { familyName: "FLUX.3" }),
    model("Krea 2 Build", { build: true, familyName: "Krea 2" }),
    model("Fixture Model v6.1", { familyName: "Krea 2" }),
  ]);
  expect(groups.map(({ group, items }) => [group, items.map((each) => each.name)])).toEqual([
    ["FLUX.3", ["FLUX.3 [klein]"]],
    ["Krea 2", ["Fixture Model v6.1", "Kroma Turbo", "Krea 2 Build"]],
    ["Other", ["Fixture Model V6 BF16"]],
    ["Cloud", ["Grok Imagine"]],
  ]);
});
