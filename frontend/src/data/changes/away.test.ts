import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { StudioEvent } from "../../api/types.gen.ts";
import { media } from "../items/fixtures.ts";
import { watchAway } from "./away.ts";
import type { Lifecycle } from "./stream.ts";

function setup(recent = vi.fn(async () => [media(9)])) {
  const page = { visible: true };
  const listeners: (() => void)[] = [];
  const lifecycle: Lifecycle = {
    online: () => true,
    subscribe: (change) => (listeners.push(change), () => {}),
    visible: () => page.visible,
  };
  const report = vi.fn();
  const receive = watchAway({
    lifecycle,
    recent,
    report,
  });
  const show = (visible: boolean) => {
    page.visible = visible;
    listeners.forEach((l) => l());
  };
  const open = () => receive({ type: "heartbeat", payload: {} });
  return { open, receive, recent, report, show };
}

const created = (id: number): StudioEvent => ({ type: "media.created", payload: media(id) });

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

test("tells what the stream replays on return, not what arrives while shown", async () => {
  const { open, receive, report, show } = setup();
  receive(created(1));
  show(false);
  show(true);
  receive(created(2));
  receive(created(3));
  receive({ type: "media.deleted", payload: { id: 2 } });
  receive({
    type: "chat.turn",
    payload: { conversationId: "c", error: "", status: "idle", title: "", turn: "t" },
  });
  open();
  await vi.advanceTimersByTimeAsync(0);
  expect(report).toHaveBeenCalledOnce();
  expect(report.mock.calls[0]![0]).toMatchObject({ media: [{ id: 3 }], replies: ["c"] });
});

test("reads the newest media since leaving when the stream could not replay", async () => {
  const { open, receive, recent, report, show } = setup();
  vi.setSystemTime(5000);
  show(false);
  show(true);
  receive({ type: "reset", payload: {} });
  open();
  await vi.advanceTimersByTimeAsync(0);
  expect(recent).toHaveBeenCalledWith(5000);
  expect(report.mock.calls[0]![0]).toMatchObject({ media: [{ id: 9 }], replies: [] });
});
