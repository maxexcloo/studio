import { expect, test } from "vitest";

import { job, media } from "../../data/items/fixtures";
import type { Pending } from "../composer/prompt/trail";
import { holdJobs, joinSteps } from "./join";

const trail = "trail:t1";
const sent = (extra: Partial<Pending> = {}): Pending => ({
  key: 1,
  trail,
  after: 5,
  writing: false,
  prompt: "a lighthouse",
  count: 1,
  aspect: "1",
  jobs: [],
  ...extra,
});
const queued = (id: number, extra = {}) =>
  job(id, { originRef: trail, prompt: "a lighthouse", ...extra });
const saved = (id: number, jobId: number, extra = {}) =>
  media(id, { originRef: trail, jobId, setId: 40, prompt: "a lighthouse", ...extra });

const join = (
  pending: Pending[],
  { listed = [], jobs = [], waiting = [] }: Partial<Record<string, never[]>> = {},
) =>
  joinSteps({
    trail,
    sent: holdJobs(pending, waiting, listed),
    listed,
    jobs,
    queued: waiting,
  }).map((s) => ({
    key: s.key,
    prompt: s.prompt,
    items: s.items.map((m) => m.id),
    waiting: s.waiting.length,
  }));
const given = (o: object) => o as Partial<Record<string, never[]>>;

test("a step's result saved before its job says so takes its waiting copy's place", () => {
  const running = queued(6, { status: "running" });
  const once = [{ key: "sent:1", prompt: "a lighthouse", items: [9], waiting: 0 }];
  const listed = [saved(9, 6)];
  // The job has no set yet, or hasn't been read at all.
  expect(join([sent({ jobs: [6] })], given({ listed, jobs: [running] }))).toEqual(once);
  expect(join([sent({ jobs: [6] })], given({ listed }))).toEqual(once);
  // Sent from another page, it's still one step.
  expect(join([], given({ listed, waiting: [running] }))).toEqual([
    { key: "set:40", prompt: "a lighthouse", items: [9], waiting: 0 },
  ]);
});

test("a job queued before the answer that names it shows in the step that sent it", () => {
  const one = [{ key: "sent:1", prompt: "a lighthouse", items: [], waiting: 1 }];
  expect(join([sent()], given({ waiting: [queued(6)] }))).toEqual(one);
  // One already under way when the step was sent is a step of its own.
  expect(join([sent()], given({ waiting: [queued(4)] }))).toHaveLength(2);
  // Two alike each take their own.
  const both = [sent({ key: 2 }), sent()];
  expect(holdJobs(both, [queued(7), queued(6)], []).map((p) => p.jobs)).toEqual([[7], [6]]);
});

test("a written step takes only the jobs of its own change, under the prompt written", () => {
  const change = sent({ writing: true, prompt: "in fog" });
  const written = queued(6, { prompt: "a lighthouse in fog", setId: 40, setTitle: "in fog" });
  expect(join([change], given({ waiting: [written] }))).toEqual([
    { key: "sent:1", prompt: "a lighthouse in fog", items: [], waiting: 1 },
  ]);
  const other = queued(6, { setId: 41, setTitle: "at dusk" });
  expect(join([change], given({ waiting: [other] }))).toHaveLength(2);
});

test("a varied step gathers its jobs, holding a place for each result to come", () => {
  const vary = sent({ writing: true, varied: true, change: "Vary the sky", count: 4 });
  const jobs = [6, 7].map((id) =>
    queued(id, { prompt: `sky ${id}`, setId: 40, setTitle: "Vary the sky" }),
  );
  expect(join([vary], given({ waiting: jobs }))).toEqual([
    { key: "sent:1", prompt: "a lighthouse", items: [], waiting: 4 },
  ]);
  const listed = [saved(9, 6, { prompt: "sky 6", setTitle: "Vary the sky" })];
  expect(join([vary], given({ listed, waiting: [jobs[1]] }))[0]).toMatchObject({
    items: [9],
    waiting: 3,
  });
});
