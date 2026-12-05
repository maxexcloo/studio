import { expect, test } from "vitest";

import type { MediaItem as DreamItem } from "../../../shared/media";
import { mediaOriginBadge } from "./mediaOriginBadge.ts";

const item: DreamItem = { id: "item", type: "image", status: "done", url: "/item.png" };
const dream = { state: "kept", prompt: "", why: "", at: "" } as const;

test("gallery badges use saved provenance and favour comparisons over their source", () => {
  const badge = (fields: Partial<DreamItem>, inComparison = false) =>
    mediaOriginBadge({ ...item, ...fields }, inComparison)?.label;

  expect(badge({})).toBeUndefined();
  expect(badge({ parentItemId: "source" })).toBe("From Edit or Recreate");
  expect(badge({ uploaded: true })).toBe("From Upload");
  expect(badge({ uploaded: true, source: { url: "/original", title: "Original" } })).toBe(
    "From Import",
  );
  expect(badge({ chat: { conversationId: "conversation" } })).toBe("From Chat");
  expect(badge({ resultSet: { id: "set", index: 0, source: "MCP", title: "A Set" } })).toBe(
    "From MCP",
  );
  expect(badge({ dream })).toBe("From Dream");
  expect(badge({ dream: { ...dream, projectId: "project" } })).toBe("From Project");
  expect(badge({ dream: { ...dream, arm: "extend" }, type: "video" })).toBe("From Video Extension");
  expect(badge({ dream: { ...dream, arm: "recreate" } })).toBe("From Recreate");
  expect(badge({ dream: { ...dream, arm: "remaster" }, type: "video" })).toBe(
    "From Video Remaster",
  );
  expect(badge({ dream }, true)).toBe("In Comparison");
  expect(
    badge({
      dream: {
        ...dream,
        pair: { id: "pair", side: 0, question: "", axis: "profile", value: 0, label: "" },
      },
    }),
  ).toBe("In Comparison");
});
