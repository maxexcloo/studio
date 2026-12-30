import { expect, test } from "vitest";

import type { ChatMessage } from "../../../api/types.gen.ts";
import {
  atVersion,
  deletedWith,
  inTurn,
  keepRow,
  putBack,
  rowOf,
  sent,
  withMessage,
} from "./sending.ts";

const said = (id: number, content: string, more: Partial<ChatMessage> = {}): ChatMessage => ({
  content,
  id,
  role: "user",
  turn: `t${id}`,
  ...more,
});
const reply = (id: number, more: Partial<ChatMessage> = {}) =>
  said(id, `Reply ${id}`, { role: "assistant", ...more });
const ids = (messages: ChatMessage[]) => messages.map((m) => m.id);

test("a saved message takes the place and row of the one it was sent as", () => {
  const sending = said(-101, "Hello", { files: [], images: [4] });
  const saved = said(7, "Hello", { images: [4] });
  const now = withMessage([said(5, "Hello"), sending], saved);
  expect(now).toEqual([said(5, "Hello"), saved]);
  expect(rowOf(saved)).toBe(-101);
  // Coming again, it stays one message.
  expect(ids(withMessage(now, saved))).toEqual([5, 7]);
  // Other words, or a reply, are not what was sent.
  expect(ids(withMessage([sending], said(8, "Hello")))).toEqual([-101, 8]);
  expect(ids(withMessage([said(-102, "Hi")], reply(9, { content: "Hi" })))).toEqual([-102, 9]);
});

test("an edit's saved message keeps the row of the message it edits", () => {
  keepRow(-110, 40);
  const [saved] = withMessage([said(-110, "Again")], said(44, "Again"));
  expect(rowOf(saved!)).toBe(40);
});

test("a delete takes what Studio's does", () => {
  const thread = [
    said(1, "a"),
    reply(2),
    reply(3),
    said(4, "b"),
    reply(5),
    said(6, "c", { queue: "next" }),
  ];
  expect(ids(deletedWith(thread, 1))).toEqual([1, 2, 3]);
  expect(ids(deletedWith(thread, 3))).toEqual([2, 3]);
  expect(ids(deletedWith(thread, 5))).toEqual([5]);
  expect(ids(deletedWith(thread, 6))).toEqual([6]);
  expect(deletedWith(thread, 9)).toEqual([]);
  // Another version takes the place of all that followed this one.
  const versions = { count: 2, ids: [1, 9], index: 1 };
  expect(ids(deletedWith([{ ...thread[0]!, versions }, ...thread.slice(1)], 1))).toEqual([
    1, 2, 3, 4, 5,
  ]);
});

test("what a refused change took away goes back in its place", () => {
  const now = [said(1, "a"), said(6, "c"), said(-120, "x"), said(-121, "y")];
  expect(ids(putBack(now, [reply(2), said(6, "c")]))).toEqual([1, 2, 6, -120, -121]);
});

test("a stepper moves to the version asked for", () => {
  const versions = { count: 2, ids: [1, 9], index: 2 };
  const [moved, other] = atVersion([said(9, "b", { versions }), reply(10)], 1);
  expect(moved!.versions!.index).toBe(1);
  expect(other!.versions).toBeUndefined();
});

test("messages to a chat go one after another, whatever becomes of each", async () => {
  const order: string[] = [];
  let refuse = (_: Error) => {};
  const first = inTurn("c", () => new Promise((_, reject) => (refuse = reject)));
  const second = inTurn("c", async () => order.push("second"));
  const after = sent("c").then(() => order.push("settled"));
  await Promise.resolve();
  expect(order).toEqual([]);
  refuse(new Error("no"));
  await expect(first).rejects.toThrow("no");
  await second;
  await after;
  expect(order).toEqual(["second", "settled"]);
});
