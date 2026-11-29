import type { DatabaseSync } from "node:sqlite";

import type { Router } from "express";

import {
  type UsageEvent,
  type UsageTotal,
  isUsageEvent,
  usageDays,
} from "../shared/usage-statistics.ts";
import { ownerIdForRequest } from "./account-ownership.js";
import { accountPreferences } from "./account-preferences.js";
import { requireAdmin } from "./route-access.js";

const dayMs = 86_400_000;

export function createUsageStatistics(db: DatabaseSync, now = Date.now) {
  db.exec(`CREATE TABLE IF NOT EXISTS studio_usage_statistics (
    day INTEGER NOT NULL,
    action TEXT NOT NULL,
    surface TEXT NOT NULL,
    outcome TEXT NOT NULL,
    wait TEXT NOT NULL,
    count INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (day, action, surface, outcome, wait)
  )`);
  const increment = db.prepare(`
    INSERT INTO studio_usage_statistics (day, action, surface, outcome, wait)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (day, action, surface, outcome, wait) DO UPDATE SET count = count + 1`);
  const read = db.prepare(`
    SELECT action, surface, outcome, wait, SUM(count) AS count
    FROM studio_usage_statistics WHERE day >= ?
    GROUP BY action, surface, outcome, wait
    ORDER BY action, surface, outcome, wait`);
  const removeOld = db.prepare("DELETE FROM studio_usage_statistics WHERE day < ?");
  const removeAll = db.prepare("DELETE FROM studio_usage_statistics");
  const today = () => Math.floor(now() / dayMs);
  const start = () => today() - usageDays + 1;
  return {
    record({ action, surface, outcome, wait }: UsageEvent) {
      increment.run(today(), action, surface, outcome, wait);
    },
    totals: () => read.all(start()) as UsageTotal[],
    prune: () => removeOld.run(start()),
    clear: () => removeAll.run(),
  };
}

export function registerUsageStatisticsRoutes(
  app: Router,
  statistics: ReturnType<typeof createUsageStatistics>,
) {
  app.post("/api/usage-statistics", (req, res) => {
    if (!accountPreferences(ownerIdForRequest(req)).usageStatistics) return res.sendStatus(204);
    if (!isUsageEvent(req.body)) return res.status(400).json({ error: "Invalid usage event." });
    statistics.record(req.body);
    return res.sendStatus(204);
  });
  app.get("/api/usage-statistics", (req, res) => {
    if (!requireAdmin(req, res)) return;
    res.setHeader("Cache-Control", "private, no-store");
    return res.json({ totals: statistics.totals() });
  });
  app.delete("/api/usage-statistics", (req, res) => {
    if (!requireAdmin(req, res)) return;
    statistics.clear();
    return res.json({ totals: [] });
  });
}
