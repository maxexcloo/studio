import { describe, expect, it } from "vitest";

import type { StoreJob } from "../../api/types.gen";
import { newest } from "./lineage";

const job = (id: number, status: string, retryOf?: number) => ({ id, status, retryOf }) as StoreJob;

describe("newest", () => {
  it("shows a job's latest retry under the ID it first ran as", () => {
    const now = newest([job(1, "failed"), job(5, "failed", 1), job(9, "done", 1), job(2, "done")]);
    expect(now.get(1)).toMatchObject({ id: 9, status: "done" });
    expect(now.get(2)).toMatchObject({ id: 2 });
    expect(now.has(5)).toBe(false);
  });
});
