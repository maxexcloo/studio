import { expect, test } from "vitest";

import { runOf, takes } from "./runs.ts";

const model = (id: string, kind: string) => ({ id, capabilities: { kind } });

test("a benchmark takes Radiance's models of the kind it tests", () => {
  const suites = ["betterbench", "media", "mediabench", "qualitybench"] as const;
  const taken = (id: string, kind: string) => suites.filter((s) => takes(model(id, kind), s));
  expect(taken("gum", "chat")).toEqual(["betterbench", "qualitybench"]);
  expect(taken("wattle", "image")).toEqual(["media", "mediabench"]);
  expect(taken("banksia", "video")).toEqual(["media", "mediabench"]);
  expect(taken("magpie", "audio")).toEqual([]);
  expect(taken("cloud/gum", "chat")).toEqual([]);
});

test("a model's run under way is the one running, else one waiting, and never one that ended", () => {
  const runs = [
    { model: "gum", status: "queued", suite: "qualitybench" },
    { model: "gum", status: "running", suite: "betterbench" },
    { model: "wattle", status: "queued", suite: "media" },
    { model: "banksia", status: "done", suite: "media" },
  ] as const;
  expect(runOf(runs, "gum")?.status).toBe("running");
  expect(runOf(runs, "gum", "qualitybench")?.status).toBe("queued");
  expect(runOf(runs, "gum", "media")).toBeUndefined();
  expect(runOf(runs, "wattle")?.status).toBe("queued");
  expect(runOf(runs, "banksia")).toBeUndefined();
});
