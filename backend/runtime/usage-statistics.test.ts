import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import { type UsageEvent, usageDays, usageWait } from "../../shared/usage-statistics.ts";
import { temporaryFolder } from "../fixtures/temporary.ts";

process.env.STUDIO_DATA_DIR = temporaryFolder("studio-usage-statistics-runtime-");
const { createUsageStatistics } = await import("./usage-statistics.ts");

test("usage counts combine across days, retain only the rolling window and persist no event rows", () => {
  using db = new DatabaseSync(":memory:");
  let day = Date.UTC(2026, 10, 1);
  const statistics = createUsageStatistics(db, () => day);
  const totals = () => statistics.totals().map((row) => ({ ...row }));
  const ready: UsageEvent = {
    action: "suggestions-opened",
    surface: "viewer",
    outcome: "ready",
    wait: usageWait(999),
  };
  const failed: UsageEvent = {
    action: "composer-submitted",
    surface: "iteration",
    outcome: "failed",
    wait: usageWait(15_000),
  };

  statistics.record(ready);
  statistics.record(ready);
  day += 86_400_000;
  statistics.record(ready);
  statistics.record(failed);
  assert.deepEqual(totals(), [
    { ...failed, count: 1 },
    { ...ready, count: 3 },
  ]);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM studio_usage_statistics").get()?.n, 3);

  day += (usageDays - 1) * 86_400_000;
  assert.deepEqual(totals(), [
    { ...failed, count: 1 },
    { ...ready, count: 1 },
  ]);
  assert.equal(statistics.prune().changes, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM studio_usage_statistics").get()?.n, 2);
});
