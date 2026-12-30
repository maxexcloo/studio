import { expect, test } from "vitest";

import type { ChatMessage } from "../../../api/types.gen.ts";
import { replyViews, sameView } from "./replies.ts";

const call = (id: string, name: string) => ({
  function: { arguments: "{}", name },
  id,
  type: "function",
});
const thread: ChatMessage[] = [
  { content: "Two kites", id: 1, role: "user", turn: "t1" },
  { content: "On it.", id: 2, role: "assistant", tool_calls: [call("c", "generate")], turn: "t1" },
  {
    content: JSON.stringify({ jobs: [{ id: 31, status: "queued" }] }),
    id: 3,
    role: "tool",
    tool_call_id: "c",
    turn: "t1",
    writers: ["m"],
  },
  { content: "Done.", id: 4, role: "assistant", turn: "t1" },
] as ChatMessage[];

test("a turn's words and jobs show on the reply that ends it", () => {
  const { views } = replyViews(thread);
  expect(views.get(2)).toMatchObject({ ends: false, jobs: [], text: "" });
  expect(views.get(2)!.writers.get("c")).toEqual(["m"]);
  expect(views.get(4)).toMatchObject({ ends: true, jobs: [31], text: "On it.\n\nDone." });
});

test("a later turn leaves earlier replies as they were, and a result changes only its own", () => {
  const before = replyViews(thread).views;
  const after = replyViews([
    ...thread,
    { content: "More", id: 5, role: "user", turn: "t2" },
    { content: "Sure.", id: 6, role: "assistant", turn: "t2" },
  ]).views;
  for (const id of [2, 4]) expect(sameView(before.get(id), after.get(id))).toBe(true);
  const changed = replyViews(
    thread.map((m) => (m.id === 3 ? { ...m, content: '{"error":"Stopped"}' } : m)),
  ).views;
  expect(sameView(before.get(2), changed.get(2))).toBe(false);
  // The same call number in another message is another call.
  expect(before.get(4)!.results.size).toBe(0);
});
