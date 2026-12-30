import { expect, test } from "vitest";

import { StudioError, unreachable, uploadStopped } from "../../api/client";

test("A failed upload is named and the rest still go, until Studio can't be reached", async () => {
  const { sendEach } = await import("./send-each");
  const files = ["a.png", "b.mp4", "c.png", "d.png"].map((name) => new File(["x"], name));
  const lost = (message = unreachable) => new StudioError("POST /api/media/import", 0, message);
  const run = async (fail: Record<string, string | Error>, reachable = true) => {
    const tried: string[] = [];
    const result = await sendEach(
      files,
      async ({ name }) => {
        tried.push(name);
        if (fail[name] instanceof Error) throw fail[name];
        return fail[name];
      },
      async () => reachable,
    );
    return { ...result, tried: tried.length };
  };
  expect(await run({ "b.mp4": "File is too large" })).toEqual({
    sent: 3,
    problem: "b.mp4: File is too large",
    tried: 4,
  });
  // Studio closing the connection on one file still answers for the others.
  expect(await run({ "b.mp4": lost() })).toMatchObject({ sent: 3, tried: 4 });
  expect(await run({ "b.mp4": lost() }, false)).toEqual({
    sent: 1,
    problem: `3 files weren't sent: ${unreachable}`,
    tried: 2,
  });
  expect(await run({ "b.mp4": lost(uploadStopped) })).toMatchObject({ sent: 1, tried: 2 });
});
