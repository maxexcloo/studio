import { expect, test, vi } from "vitest";

import { type PlaybackFailure, playVideo, videoLifecycle } from "./videoPlayback.ts";

test("opened video reports a media failure, then pauses and releases on close", async () => {
  const page = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal("document", page);
  let failure: PlaybackFailure | undefined;
  let pauses = 0;
  let loads = 0;
  const media = {
    muted: false,
    src: "sample.webm",
    play: () => Promise.reject(new DOMException("Invalid file", "NotSupportedError")),
    pause: () => pauses++,
    removeAttribute: () => {
      media.src = "";
    },
    load: () => loads++,
  };
  const close = videoLifecycle(media as unknown as HTMLVideoElement);
  playVideo(
    media as unknown as HTMLVideoElement,
    (reason) => {
      failure = reason;
    },
    () => expect.unreachable("an unrelated playback error cannot change mute"),
  );
  await Promise.resolve();
  expect(failure).toBe("media");
  expect(media.muted).toBe(false);
  page.hidden = true;
  page.dispatchEvent(new Event("visibilitychange"));
  expect(pauses).toBe(1);
  close();
  expect(media.src).toBe("");
  expect(loads).toBe(1);
  expect(pauses).toBe(2);
  page.dispatchEvent(new Event("visibilitychange"));
  expect(pauses).toBe(2);
});

test("an explicitly muted video stays muted and late autoplay failure cannot reopen controls", async () => {
  vi.stubGlobal("document", new EventTarget());
  let fail: (reason: Error) => void;
  let refused = false;
  const media = {
    muted: true,
    play: () =>
      new Promise<void>((_resolve, reject) => {
        fail = reject;
      }),
    pause() {},
    removeAttribute() {},
    load() {},
  };
  const close = playVideo(
    media as unknown as HTMLVideoElement,
    () => {
      refused = true;
    },
    () => expect.unreachable("a closed video cannot change mute"),
  );
  close();
  fail!(new Error("Closed"));
  await Promise.resolve();
  expect(media.muted).toBe(true);
  expect(refused).toBe(false);
});

test("an audible autoplay policy failure retries muted", async () => {
  vi.stubGlobal("document", new EventTarget());
  const attempts: boolean[] = [];
  const silent: boolean[] = [];
  const media = {
    muted: false,
    play() {
      attempts.push(this.muted);
      return this.muted
        ? Promise.resolve()
        : Promise.reject(new DOMException("Audio needs a tap", "NotAllowedError"));
    },
    pause() {},
    removeAttribute() {},
    load() {},
  };
  const close = playVideo(
    media as unknown as HTMLVideoElement,
    () => expect.unreachable("muted playback succeeded"),
    (value) => silent.push(value),
  );
  await Promise.resolve();
  expect(attempts).toStrictEqual([false, true]);
  expect(silent).toStrictEqual([true]);
  close();
});
