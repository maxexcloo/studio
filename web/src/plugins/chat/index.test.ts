import { QueryClient } from "@tanstack/react-query";
import { expect, test } from "vitest";

import { createRegistry } from "../registry.ts";
import chat from "./index.ts";
import { chatKeys, type Drafts, type Thread } from "./queries.ts";

const conversation = { id: "c1", model: "m", status: "running", title: "T", updatedAt: 1 };

test("a reply streams into a draft that its saved message replaces once", () => {
  const client = new QueryClient();
  const registry = createRegistry([chat]);
  const emit = (type: string, payload: unknown) =>
    registry.handle(client, { payload, type } as Parameters<typeof registry.handle>[1]);
  client.setQueryData<Thread>(chatKeys.conversation("c1"), {
    conversation,
    messages: [],
    nextAfter: 0,
  });

  emit("chat.delta", { conversationId: "c1", text: "Hel", turn: "t1" });
  emit("chat.delta", { conversationId: "c1", text: "lo", turn: "t1" });
  expect(client.getQueryData<Drafts>(chatKeys.drafts)?.c1?.text).toBe("Hello");

  const message = { content: "Hello", id: 7, role: "assistant", turn: "t1" };
  emit("chat.message", { conversationId: "c1", message });
  emit("chat.message", { conversationId: "c1", message });
  expect(client.getQueryData<Drafts>(chatKeys.drafts)?.c1).toBeUndefined();
  expect(client.getQueryData<Thread>(chatKeys.conversation("c1"))?.messages).toEqual([message]);
});
