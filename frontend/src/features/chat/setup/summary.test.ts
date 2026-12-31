import { expect, test, vi } from "vitest";

import type { Thread } from "../conversation/cache";

vi.mock("../../../queries/client/client", () => ({}));
vi.mock("../../../ui/dialogs/dialogs", () => ({}));
vi.mock("../conversation/queries", () => ({}));

const { summaryOf } = await import("./summary");

const thread = (ids: number[], nextBefore = 0) =>
  ({
    conversation: { id: "c", summary: "Red herons.", summaryTo: 5 },
    messages: ids.map((id) => ({ id, role: "user" })),
    nextBefore,
  }) as Thread;

test("a summary shows only on the version of the chat it was written for", () => {
  expect(summaryOf(thread([1, 5, 9]))).toBe("Red herons.");
  // The message it ends at is yet to be read.
  expect(summaryOf(thread([7, 9], 7))).toBe("Red herons.");
  expect(summaryOf(thread([1, 12]))).toBeUndefined();
  expect(summaryOf(undefined)).toBeUndefined();
});
