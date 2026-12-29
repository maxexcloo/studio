import { expect, test, vi } from "vitest";

import type { MediaModel } from "../../../queries/models";

vi.stubGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
const { modelGroups } = await import("./model-groups");

const model = (name: string, kind: string, speed?: string, cloud = false): MediaModel => ({
  id: name,
  name,
  state: "resident",
  cloud,
  family: cloud ? "Cloud" : "Flux",
  caps: { kind, speed },
});
const titles = (list: MediaModel[], noQuota = false) =>
  modelGroups(list, noQuota).map(([title, models]) => [title, models.map((m) => m.name)]);

test("A list of images and videos groups each kind by class and family, then the cloud's", () => {
  expect(
    titles(
      [
        model("Paid", "image", undefined, true),
        model("Clip", "video", "fast"),
        model("B", "image", "quality"),
        model("A", "image", "quality"),
        model("Quick", "image", "fast"),
        model("Words", "chat"),
      ],
      true,
    ),
  ).toEqual([
    ["Fast Images · Flux", ["Quick"]],
    ["Quality Images · Flux", ["A", "B"]],
    ["Cloud Images · No Quota Reported", ["Paid"]],
    ["Fast Videos · Flux", ["Clip"]],
    ["Text", ["Words"]],
  ]);
});

test("A list of one kind goes by class and family, and one with no classes by family", () => {
  expect(titles([model("B", "image", "quality"), model("A", "image", "fast")])).toEqual([
    ["Fast · Flux", ["A"]],
    ["Quality · Flux", ["B"]],
  ]);
  expect(titles([model("Words", "chat")])).toEqual([["Flux", ["Words"]]]);
});
